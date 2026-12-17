import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import {
  adjustStoredUserGems,
  advanceDuelRoomServer,
  applyTradeStatusChange,
  cancelCoinflipServer,
  consumeStoredPendingProofClaim,
  createCoinflipServer,
  createDuelRoomServer,
  createPromoCodeServer,
  ensureStoreHydrated,
  findStoredUserByUid,
  flushStoreToRemote,
  getArenaSnapshot,
  getDiscordProfile,
  getRobloxProfile,
  getStorageMode,
  getStoredRainState,
  getTaxTreasuryServer,
  joinCoinflipServer,
  joinDuelRoomServer,
  joinJackpotServer,
  finalizeJackpotRoundServer,
  linkDiscordAndRobloxAccount,
  listDiscordTransactions,
  listRobloxTransactions,
  listTradesForDiscord,
  modifyStoredUserInventory,
  redeemPromoCodeServer,
  saveStoredPendingProofClaim,
  saveStoredRainState,
  saveTradeTicket,
  upsertDiscordProfile,
  upsertRobloxProfile,
} from './discordStore.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps99flip-store-test-'));

function resetStoreMemoryOnly() {
  (globalThis as Record<string, unknown>).__ps99DiscordStore = undefined;
}

function resetStoreDiskAndMemory() {
  resetStoreMemoryOnly();
  if (fs.existsSync(tmpDir)) {
    for (const entry of fs.readdirSync(tmpDir)) {
      fs.rmSync(path.join(tmpDir, entry), { recursive: true, force: true });
    }
  }
}

describe('server/discordStore unified identity, progress persistence, and arena economy', () => {
  beforeEach(() => {
    process.env['PS99_DATA_DIR'] = tmpDir;
    resetStoreDiskAndMemory();
  });

  after(() => {
    resetStoreMemoryOnly();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('restores linked Roblox account, Owner rank, Gems, Pets, and trades when re-logging in with Discord after logout/restart', () => {
    // 1. User logs in with Discord
    upsertDiscordProfile('990011223344556677', {
      discordUsername: 'chimp_disc',
      discordDisplayName: 'Chimp',
      discordAvatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png',
      guildJoined: true,
    });

    // 2. Links their Roblox account (littlechimp_og -> gets Owner rank)
    const linked = linkDiscordAndRobloxAccount('990011223344556677', {
      robloxId: 777001,
      robloxUsername: 'littlechimp_og',
      displayName: 'LittleChimp',
      avatarUrl: 'https://tr.rbxcdn.com/avatar1.png',
      isVerified: true,
      verificationMethod: 'Verified (Public Bio)',
    });

    assert.equal(linked.canonicalUid, 'discord_990011223344556677');
    assert.equal(linked.robloxId, 777001);
    assert.equal(linked.robloxUsername, 'littlechimp_og');
    assert.equal(linked.rank, 'Owner');

    // 3. Earns Gems, receives a Pet, and completes a deposit trade
    adjustStoredUserGems(linked.canonicalUid!, 250_000);
    modifyStoredUserInventory(linked.canonicalUid!, 'add', {
      id: 'pet-huge-cat-1',
      name: 'Huge Hell Rock',
      rarity: 'Huge',
      value: 45_000_000,
      accentColor: '#f43f5e',
    });

    saveTradeTicket({
      id: 'tr-test-1',
      uid: linked.canonicalUid!,
      discordId: '990011223344556677',
      discordUsername: 'chimp_disc',
      robloxId: 777001,
      robloxUsername: 'littlechimp_og',
      type: 'deposit',
      items: [],
      gemAmount: 100_000,
      status: 'pending',
      settledInFirebase: false,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    });
    applyTradeStatusChange('tr-test-1', 'completed', 'Owner', 'discord');

    // 4. Simulate full logout + server reboot (clear in-memory cache & reload from JSON disk)
    resetStoreMemoryOnly();

    // 5. User logs back in with Discord ONLY
    const reLoggedIn = upsertDiscordProfile('990011223344556677', {
      discordUsername: 'chimp_disc',
      discordDisplayName: 'Chimp',
      discordAvatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png',
    });

    assert.equal(reLoggedIn.robloxId, 777001);
    assert.equal(reLoggedIn.robloxUsername, 'littlechimp_og');
    assert.equal(reLoggedIn.gems, 350_000);
    assert.equal(reLoggedIn.inventory.length, 1);
    assert.equal(reLoggedIn.inventory[0].id, 'pet-huge-cat-1');
    assert.equal(reLoggedIn.rank, 'Owner');
    assert.equal(listTradesForDiscord('990011223344556677').length, 1);
    assert.equal(listDiscordTransactions('990011223344556677').length >= 1, true);

    // 6. Logging in via Roblox Bio Verification resolves the exact same progress
    const viaRoblox = getRobloxProfile(777001);
    assert.ok(viaRoblox);
    assert.equal(viaRoblox!.canonicalUid, 'discord_990011223344556677');
    assert.equal(viaRoblox!.gems, 350_000);
    assert.equal(listRobloxTransactions(777001).length >= 1, true);
  });

  it('merges pre-existing unlinked Discord and Roblox accounts once without overwriting or double-counting', () => {
    const robloxFirst = upsertRobloxProfile(888002, {
      robloxUsername: 'GemGrinder',
      displayName: 'GemGrinder',
      gems: 50_000,
      inventory: [
        {
          id: 'pet-a',
          name: 'Huge Happy Rock',
          rarity: 'Huge',
          value: 40_000_000,
          accentColor: '#38bdf8',
        },
      ],
      played: 3,
      won: 2,
      lost: 1,
      totalWagered: 90_000,
    });
    assert.equal(robloxFirst.gems, 50_000);

    upsertDiscordProfile('112233445566778899', {
      discordUsername: 'grinder_dc',
      discordDisplayName: 'Grinder',
      gems: 20_000,
      inventory: [
        {
          id: 'pet-b',
          name: 'Titanic Cat',
          rarity: 'Titanic',
          value: 2_000_000_000,
          accentColor: '#f59e0b',
        },
      ],
      played: 1,
      won: 1,
      totalWagered: 15_000,
    });

    const unified = linkDiscordAndRobloxAccount('112233445566778899', {
      robloxId: 888002,
      robloxUsername: 'GemGrinder',
      isVerified: true,
    });

    assert.equal(unified.gems, 70_000);
    assert.equal(unified.inventory.length, 2);
    assert.equal(unified.played, 4);
    assert.equal(unified.won, 3);
    assert.equal(unified.totalWagered, 105_000);

    // Re-upserting either side after linking must NOT double-count balances
    const afterDiscordReauth = upsertDiscordProfile('112233445566778899', {
      discordUsername: 'grinder_dc',
    });
    const afterRobloxReauth = upsertRobloxProfile(888002, {
      robloxUsername: 'GemGrinder',
    });
    assert.equal(afterDiscordReauth.gems, 70_000);
    assert.equal(afterRobloxReauth.gems, 70_000);
    assert.equal(getDiscordProfile('112233445566778899')?.inventory.length, 2);
  });

  it('settles CoinFlip, Dice Duel, Jackpot, 5% Tax Vault, and Promo Codes atomically on disk', () => {
    const p1 = upsertDiscordProfile('100000000000000001', {
      discordUsername: 'p1',
      robloxId: 1001,
      robloxUsername: 'PlayerOne',
      gems: 1_000_000,
      isVerified: true,
    });
    const p2 = upsertRobloxProfile(1002, {
      robloxUsername: 'PlayerTwo',
      gems: 1_000_000,
      isVerified: true,
    });

    const uid1 = p1.canonicalUid!;
    const uid2 = p2.canonicalUid!;

    // Coinflip create + cancel refunds full gems
    const cfCancel = createCoinflipServer(uid1, { pets: [], gemAmount: 100_000, side: 'Ruby' });
    assert.equal(findStoredUserByUid(uid1)!.gems, 900_000);
    cancelCoinflipServer(uid1, cfCancel.id);
    assert.equal(findStoredUserByUid(uid1)!.gems, 1_000_000);

    // Live Coinflip completion takes 5% PvP tax into Tax Vault
    const cfLive = createCoinflipServer(uid1, { pets: [], gemAmount: 100_000, side: 'Ruby' });
    const cfDone = joinCoinflipServer(uid2, cfLive.id, false, { pets: [], gemAmount: 100_000 });
    assert.equal(cfDone.status, 'completed');
    const treasuryAfterCf = getTaxTreasuryServer();
    assert.equal(treasuryAfterCf.gems, 10_000); // 5% of 200,000 = 10,000

    // Winner received 190,000 -> total combined player gems = 2,000,000 - 10,000 = 1,990,000
    const sumAfterCf = findStoredUserByUid(uid1)!.gems + findStoredUserByUid(uid2)!.gems;
    assert.equal(sumAfterCf, 1_990_000);

    // Dice Duel create -> join -> advance to completion
    const room = createDuelRoomServer(uid1, {
      pets: [],
      gemAmount: 50_000,
      firstTo: 3,
      duelMode: 'classic',
      diceColors: ['Red', 'Green'],
    });
    joinDuelRoomServer(uid2, room.id, false, {
      pets: [],
      gemAmount: 50_000,
      diceColors: ['Purple', 'Blue'],
    });
    let currentRoom = advanceDuelRoomServer(room.id);
    for (let i = 0; i < 12 && currentRoom && currentRoom.status !== 'completed'; i++) {
      currentRoom = advanceDuelRoomServer(room.id);
    }
    assert.equal(currentRoom?.status, 'completed');
    assert.equal(getTaxTreasuryServer().gems, 15_000); // +5,000 from 100,000 duel pot

    // Jackpot join + finalize
    const jp1 = joinJackpotServer(uid1, { pets: [], gemAmount: 40_000 });
    joinJackpotServer(uid2, { pets: [], gemAmount: 60_000 });
    const jpDone = finalizeJackpotRoundServer(jp1.id);
    assert.equal(jpDone?.status, 'completed');
    assert.equal(getTaxTreasuryServer().gems, 20_000); // +5,000 from 100,000 jackpot pot

    // Promo code redemption grants once only
    createPromoCodeServer('LAUNCH50K', 50_000);
    const r1 = redeemPromoCodeServer(uid1, 'LAUNCH50K');
    const r2 = redeemPromoCodeServer(uid1, 'LAUNCH50K');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, false);

    // Reload from disk and verify arena leaderboard + treasury survived reboot
    resetStoreMemoryOnly();
    const snapshot = getArenaSnapshot(true);
    assert.equal(snapshot.leaderboard.length, 2);
    assert.equal(snapshot.taxTreasury?.gems, 20_000);
  });

  it('hydrates and flushes state to Vercel KV REST across serverless cold starts (including Rain & OAuth claims)', async () => {
    const remoteKvMap = new Map<string, string>();
    const origFetch = globalThis.fetch;
    process.env['KV_REST_API_URL'] = 'https://mock-kv.upstash.io';
    process.env['KV_REST_API_TOKEN'] = 'mock-kv-token';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://mock-kv.upstash.io/get/')) {
        const key = decodeURIComponent(url.split('/get/')[1] || '');
        return new Response(JSON.stringify({ result: remoteKvMap.get(key) ?? null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://mock-kv.upstash.io' && init?.method === 'POST') {
        const cmd = JSON.parse(String(init.body || '[]')) as string[];
        if (cmd[0] === 'SET') {
          remoteKvMap.set(cmd[1], cmd[2]);
          return new Response(JSON.stringify({ result: 'OK' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    try {
      assert.equal(getStorageMode(), 'kv');

      // Lambda 1 writes user profile, rain pool, and OAuth claim
      const user = upsertDiscordProfile('880011223344556677', {
        discordUsername: 'vercel_tester',
        robloxId: 999111,
        robloxUsername: 'VercelPlayer',
        gems: 2_500_000,
        isVerified: true,
      });
      saveStoredRainState({
        active: true,
        potGems: 500_000,
        endsAtMs: Date.now() + 60_000,
        startedBy: 'littlechimp_og',
        participants: [{ uid: user.canonicalUid!, username: 'VercelPlayer' }],
      });
      saveStoredPendingProofClaim({
        claimCode: 'dclm.test',
        proofHash: 'abcd1234',
        sessionId: 'dsess.test',
        sessionPayload: {
          accessToken: 'at',
          discordUser: {
            id: '880011223344556677',
            username: 'vercel_tester',
            globalName: 'Vercel',
            avatarUrl: '',
          },
          guildJoinStatus: 'joined',
        },
        expiresAt: Date.now() + 60_000,
      });
      await flushStoreToRemote();
      assert.equal(remoteKvMap.has('ps99flip:store:v1'), true);

      // Simulate Lambda 2 cold start (wiped memory + wiped disk)
      resetStoreDiskAndMemory();
      (globalThis as Record<string, unknown>).__ps99RemoteHydratedAt = 0;

      await ensureStoreHydrated(true);

      const restored = getDiscordProfile('880011223344556677');
      assert.equal(restored?.gems, 2_500_000);
      assert.equal(restored?.robloxUsername, 'VercelPlayer');

      const restoredRain = getStoredRainState();
      assert.equal(restoredRain.active, true);
      assert.equal(restoredRain.potGems, 500_000);
      assert.equal(restoredRain.participants.length, 1);

      const restoredClaim = consumeStoredPendingProofClaim('abcd1234');
      assert.equal(restoredClaim?.sessionId, 'dsess.test');
    } finally {
      globalThis.fetch = origFetch;
      delete process.env['KV_REST_API_URL'];
      delete process.env['KV_REST_API_TOKEN'];
      (globalThis as Record<string, unknown>).__ps99RemoteHydratedAt = 0;
      (globalThis as Record<string, unknown>).__ps99RemoteDirty = false;
    }
  });
});
