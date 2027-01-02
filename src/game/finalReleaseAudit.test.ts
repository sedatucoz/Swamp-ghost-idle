import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getBossMaxHp, isBossLevel } from './boss';
import {
  appendCrystalClaimedRewardKeys,
  createInitialSwampCrystalWallet,
  creditCrystalsToWallet,
  isPermanentCrystalRewardKey,
  MAX_CRYSTAL_REWARD_KEYS,
  normalizeSwampCrystalWallet,
  spendCrystalsFromWallet,
} from './crystalAndShopSystem';
import {
  appendClaimedRewardKeys,
  createInitialGoldWallet,
  DRAGON_STARTER_PACK_CLAIM_KEY,
  grantVerifiedDragonStarterPack,
  grantVerifiedPhoenixHelper,
  isPermanentRewardKey,
  MAX_CLAIMED_REWARD_KEYS,
  normalizeGoldWallet,
  PHOENIX_BONUS_GOLD_CLAIM_KEY,
  upgradeOwnedHelper,
} from './goldEconomy';
import {
  BOSS_KILL_GOLD_BALANCE_MULTIPLIER,
  calculateBossKillGoldPrecise,
  calculateNormalGhostKillGold,
  GHOST_KILL_GOLD_BALANCE_MULTIPLIER,
} from './heroAttack';
import {
  BOSS_HP_BALANCE_MULTIPLIER,
  BOSS_LEVEL_KILL_TARGET,
  computeNormalGhostHp,
  getLevelKillTarget,
  GHOST_HP_BALANCE_MULTIPLIER,
  NORMAL_LEVEL_KILL_TARGET,
} from './levelContentRegistry';
import { ScoreSessionRegistry } from '../server/scoreValidator';

test('Final Release Audit: 1-1000 level targets, 2x HP multipliers, and 50% kill gold multipliers', () => {
  assert.equal(NORMAL_LEVEL_KILL_TARGET, 10);
  assert.equal(BOSS_LEVEL_KILL_TARGET, 1);
  assert.equal(GHOST_HP_BALANCE_MULTIPLIER, 2);
  assert.equal(BOSS_HP_BALANCE_MULTIPLIER, 2);
  assert.equal(GHOST_KILL_GOLD_BALANCE_MULTIPLIER, 0.5);
  assert.equal(BOSS_KILL_GOLD_BALANCE_MULTIPLIER, 0.5);

  for (let lv = 1; lv <= 1000; lv++) {
    if (lv % 10 === 0) {
      assert.equal(isBossLevel(lv), true, `Level ${lv} must be a Boss level`);
      assert.equal(getLevelKillTarget(lv), 1, `Boss level ${lv} must require 1 Boss`);
      const bossEasy = getBossMaxHp(lv, 'easy');
      const bossNormal = getBossMaxHp(lv, 'normal');
      const bossMaster = getBossMaxHp(lv, 'master');
      assert.ok(bossEasy >= 1 && bossNormal >= 1 && bossMaster >= 1);
      assert.ok(bossNormal >= bossEasy && bossMaster >= bossNormal);
    } else {
      assert.equal(isBossLevel(lv), false, `Level ${lv} must be a normal level`);
      assert.equal(getLevelKillTarget(lv), 10, `Normal level ${lv} must require 10 ghosts`);
      const hpEasy = computeNormalGhostHp('normal', lv, 'easy');
      const hpNormal = computeNormalGhostHp('normal', lv, 'normal');
      const hpMaster = computeNormalGhostHp('normal', lv, 'master');
      assert.ok(hpEasy >= 1 && hpNormal >= 1 && hpMaster >= 1);
      assert.ok(hpNormal >= hpEasy && hpMaster >= hpNormal);
    }
  }

  // Exact 2x HP anchors: L1 normal (12 HP) & L10 boss (966 HP) on Normal difficulty
  assert.equal(computeNormalGhostHp('normal', 1, 'normal'), 12);
  assert.equal(getBossMaxHp(10, 'normal'), 966);

  // Exact 50% kill gold + Gold Mastery affects ghost & boss kill rewards accurately
  // Normal difficulty clicker gold multiplier = 1.12
  const l1KillBase = calculateNormalGhostKillGold('normal', 1, 'normal', 0);
  const l1KillMastery100 = calculateNormalGhostKillGold('normal', 1, 'normal', 100);
  assert.equal(l1KillBase, 1.456); // 2.6 * 1.0 * 1.12 * 1.0 * 0.5 = 1.456
  assert.equal(l1KillMastery100, 2.912); // 1.456 * 2 = 2.912

  const l10BossFirstBase = calculateBossKillGoldPrecise(10, 'normal', true, 0);
  const l10BossFirstMastery50 = calculateBossKillGoldPrecise(10, 'normal', true, 50);
  assert.equal(l10BossFirstBase, 24.64); // 44 * 1.0 * 1.12 * 1.0 * 0.5 = 24.64
  assert.equal(l10BossFirstMastery50, 36.96); // 24.64 * 1.5 = 36.96
});

test('Final Release Audit: goldEconomy permanent one-time reward keys survive 500+ rolling transactions & helper upgrades', () => {
  assert.equal(isPermanentRewardKey(PHOENIX_BONUS_GOLD_CLAIM_KEY), true);
  assert.equal(isPermanentRewardKey(DRAGON_STARTER_PACK_CLAIM_KEY), true);
  assert.equal(isPermanentRewardKey('dragon_evo_stage_2_gold_once'), true);
  assert.equal(isPermanentRewardKey('boss_first:normal:10'), true);

  let wallet = createInitialGoldWallet();
  wallet = {
    ...wallet,
    balance: 100_000,
    ownedItemIds: ['helper_basic'],
    helperLevels: { helper_basic: 1 },
    claimedRewardKeys: appendClaimedRewardKeys(wallet.claimedRewardKeys, [
      'boss_first:normal:10',
      'milestone:normal:20',
    ]),
  };

  // Apply Phoenix & Dragon starter packs (permanent one-time bonus keys)
  const phoenixRes = grantVerifiedPhoenixHelper(
    wallet,
    { transactionKey: 'play_tx_phx_1', timestampMs: 1_000, persist: false }
  );
  assert.equal(phoenixRes.ok, true);
  assert.ok(phoenixRes.bonusGoldAdded > 0);
  wallet = phoenixRes.wallet;

  const dragonRes = grantVerifiedDragonStarterPack(
    wallet,
    { transactionKey: 'play_tx_drg_1', timestampMs: 2_000, persist: false }
  );
  assert.equal(dragonRes.ok, true);
  assert.ok(dragonRes.bonusGoldAdded > 0);
  wallet = dragonRes.wallet;

  // Pump > MAX_CLAIMED_REWARD_KEYS rolling ephemeral keys before upgrading a helper
  const ephemeralFlood: string[] = [];
  for (let i = 0; i < MAX_CLAIMED_REWARD_KEYS + 120; i++) {
    ephemeralFlood.push(`level_run_ephemeral_${i}`);
  }
  wallet = {
    ...wallet,
    claimedRewardKeys: appendClaimedRewardKeys(wallet.claimedRewardKeys, ephemeralFlood),
  };

  const upgradeRes = upgradeOwnedHelper(wallet, 'helper_basic', {
    persist: false,
    timestampMs: 3_000,
  });
  assert.equal(upgradeRes.ok, true);
  const keys = upgradeRes.wallet.claimedRewardKeys;

  assert.equal(keys.includes('boss_first:normal:10'), true);
  assert.equal(keys.includes('milestone:normal:20'), true);
  assert.equal(keys.includes(PHOENIX_BONUS_GOLD_CLAIM_KEY), true);
  assert.equal(keys.includes(DRAGON_STARTER_PACK_CLAIM_KEY), true);

  // Re-applying Phoenix or Dragon starter pack must NOT re-grant bonus gold
  const replayPhoenix = grantVerifiedPhoenixHelper(
    upgradeRes.wallet,
    { transactionKey: 'play_tx_phx_replay', timestampMs: 4_000, persist: false }
  );
  assert.equal(replayPhoenix.bonusGoldAdded, 0);

  const replayDragon = grantVerifiedDragonStarterPack(
    upgradeRes.wallet,
    { transactionKey: 'play_tx_drg_replay', timestampMs: 5_000, persist: false }
  );
  assert.equal(replayDragon.bonusGoldAdded, 0);
});

test('Final Release Audit: crystalAndShopSystem permanent one-time reward keys survive 300+ rolling transactions & reload', () => {
  assert.equal(isPermanentCrystalRewardKey('crystal_boss_first:normal:10'), true);
  assert.equal(isPermanentCrystalRewardKey('special_offer_once:starter_pack'), true);
  assert.equal(isPermanentCrystalRewardKey('collector_seal_bonus:emerald_seal'), true);
  assert.equal(isPermanentCrystalRewardKey('daily_shop_free:2026-01-01'), false);

  let wallet = createInitialSwampCrystalWallet(1_000);
  const firstBoss = creditCrystalsToWallet(wallet, {
    amount: 5,
    source: 'boss_victory',
    label: 'Boss 10 İlk Zafer',
    idempotencyKey: 'crystal_boss_first:normal:10',
    timestampMs: 1_000,
  });
  assert.equal(firstBoss.ok, true);
  wallet = firstBoss.wallet;

  // Pump MAX_CRYSTAL_REWARD_KEYS + 80 ephemeral earn transactions
  for (let i = 0; i < MAX_CRYSTAL_REWARD_KEYS + 80; i++) {
    const g = creditCrystalsToWallet(wallet, {
      amount: 2,
      source: 'event_reward',
      label: `Ephemeral earn ${i}`,
      idempotencyKey: `daily_shop_free:2026-${i}`,
      timestampMs: 2_000 + i,
    });
    assert.equal(g.ok, true);
    wallet = g.wallet;
  }

  const spend = spendCrystalsFromWallet(wallet, {
    amount: 1,
    label: 'Spend test',
    idempotencyKey: 'ephemeral_spend_final',
    timestampMs: 99_000,
  });
  assert.equal(spend.ok, true);
  wallet = spend.wallet;

  // Permanent key must STILL be present and block duplicate reward
  assert.equal(wallet.claimedRewardKeys.includes('crystal_boss_first:normal:10'), true);
  const dupAttempt = creditCrystalsToWallet(wallet, {
    amount: 5,
    source: 'boss_victory',
    label: 'Duplicate Boss 10',
    idempotencyKey: 'crystal_boss_first:normal:10',
    timestampMs: 100_000,
  });
  assert.equal(dupAttempt.ok, false);
  assert.equal(dupAttempt.duplicate, true);

  // Hydrating from serialized legacy/current storage preserves permanent key too
  const hydrated = normalizeSwampCrystalWallet(JSON.parse(JSON.stringify(wallet)), 100_000);
  assert.equal(hydrated.claimedRewardKeys.includes('crystal_boss_first:normal:10'), true);
  assert.equal(
    appendCrystalClaimedRewardKeys([], ['crystal_boss_first:normal:10']).includes(
      'crystal_boss_first:normal:10'
    ),
    true
  );
});

test('Final Release Audit: legacy gold wallet payload hydrates cleanly with backward compatibility', () => {
  const legacyPayload = {
    balance: 420,
    totalEarned: 1000,
    totalSpent: 580,
    heroAttackUpgradeLevel: 12,
    heroCritDamageUpgradeLevel: 5,
    heroDoubleStrikeUpgradeLevel: 3,
    heroGoldMasteryUpgradeLevel: 7,
    heroAttackSpeedUpgradeLevel: 9,
    heroChainAttackUpgradeLevel: 2,
    heroAreaDamageUpgradeLevel: 4,
    heroComboMasteryUpgradeLevel: 6,
    ownedItemIds: ['helper_basic'],
    claimedRewardKeys: ['boss_first:normal:10'],
  };
  const hydrated = normalizeGoldWallet(legacyPayload);
  assert.equal(hydrated.balance, 420);
  assert.equal(hydrated.heroAttackUpgradeLevel, 12);
  assert.equal(hydrated.heroGoldMasteryUpgradeLevel, 7);
  assert.equal(hydrated.heroAttackSpeedUpgradeLevel, 9);
  assert.equal(hydrated.heroComboMasteryUpgradeLevel, 6);
  assert.equal(hydrated.claimedRewardKeys.includes('boss_first:normal:10'), true);
});

test('Final Release Audit: firestore.rules and server ScoreSessionRegistry both support Levels 1-1000', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(
    rulesText.includes('isNonNegInt(data.bestLevel, 1000)'),
    'firestore.rules bestLevel cap must be 1000'
  );
  assert.ok(
    rulesText.includes('data.levelReached <= 1000'),
    'firestore.rules levelReached cap must be 1000'
  );

  const registry = new ScoreSessionRegistry('audit_test_secret_1234567890');
  const start = registry.startSession('normal', 1_000);
  assert.equal(start.ok, true);
  if (!start.ok) return;

  const validAt1000 = registry.validateSubmission(
    {
      sessionId: start.session.sessionId,
      sessionToken: start.session.sessionToken,
      difficulty: 'normal',
      score: 250_000,
      levelReached: 1000,
      maxCombo: 25,
      caughtCount: 5_000,
      durationSec: 6_000,
      newGhostCounts: {
        giant: 0,
        scary: 0,
        scholar: 0,
        fiery: 0,
        prankster: 0,
        wealthy: 0,
      },
    },
    6_001_000
  );
  assert.equal(validAt1000.ok, true, `Level 1000 must pass score validator: ${validAt1000.error}`);

  const startOver = registry.startSession('normal', 2_000);
  assert.equal(startOver.ok, true);
  if (!startOver.ok) return;

  const invalidAt1001 = registry.validateSubmission(
    {
      sessionId: startOver.session.sessionId,
      sessionToken: startOver.session.sessionToken,
      difficulty: 'normal',
      score: 250_000,
      levelReached: 1001,
      maxCombo: 25,
      caughtCount: 5_000,
      durationSec: 6_000,
      newGhostCounts: {
        giant: 0,
        scary: 0,
        scholar: 0,
        fiery: 0,
        prankster: 0,
        wealthy: 0,
      },
    },
    6_002_000
  );
  assert.equal(invalidAt1001.ok, false, 'Level 1001 must be rejected by score validator');
});
