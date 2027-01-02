import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendClaimedRewardKeys,
  applyLevelCompletionGold,
  calculateBossDefeatGoldPrecise,
  calculateLevelClearGold,
  calculateLevelMilestoneGold,
  claimDailyLoginReward,
  computeUnbankedLevelCompletionCoins,
  createInitialGoldWallet,
  creditGoldToWallet,
  isPermanentRewardKey,
  loadGoldWallet,
  MAX_CLAIMED_REWARD_KEYS,
  purchaseHeroAreaDamageUpgrade,
  purchaseHeroAttackSpeedUpgrade,
  purchaseHeroAttackUpgrade,
  purchaseHeroChainAttackUpgrade,
  purchaseHeroComboMasteryUpgrade,
  purchaseHeroCritDamageUpgrade,
  purchaseHeroDoubleStrikeUpgrade,
  purchaseHeroGoldMasteryUpgrade,
  saveGoldWallet,
  spendGoldFromWallet,
  type WalletStorageLike,
} from './goldEconomy';
import {
  accumulateFractionalGold,
  calculateBossKillGoldPrecise,
  calculateNormalGhostKillGold,
  getHeroAreaDamagePct,
  getHeroAreaDamageUpgradeCost,
  getHeroAttackPower,
  getHeroAutoAttackIntervalSec,
  getHeroAttackSpeedUpgradeCost,
  getHeroAttackUpgradeCost,
  getHeroChainAttackPct,
  getHeroChainAttackUpgradeCost,
  getHeroComboMasteryUpgradeCost,
  getHeroCritCardChancePct,
  getHeroCritDamageUpgradeCost,
  getHeroDoubleStrikeChancePct,
  getHeroDoubleStrikeUpgradeCost,
  getHeroGoldMasteryPct,
  getHeroGoldMasteryUpgradeCost,
  resolveHeroCombatAttack,
} from './heroAttack';
import {
  computeBossMaxHpForLevel,
  getBaseGhostGoldForLevel,
  getBaseNormalGhostHp,
} from './levelContentRegistry';
import {
  claimAchievementReward,
  claimDailyQuestReward,
  createInitialProgressionState,
  openTreasureChest,
} from './progressionSystem';

function createMemoryStorage(): WalletStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

test('Gold Mastery applies STRICTLY to normal ghost & Boss kills and NEVER to level clear, milestone, daily login, quests, achievements, or chests', () => {
  // 1. Normal ghost & Boss kills MUST scale with Gold Mastery (+5%/lv -> lv 20 = +100% = 2x)
  const normal0 = calculateNormalGhostKillGold('normal', 10, 'normal', 0);
  const normal100 = calculateNormalGhostKillGold('normal', 10, 'normal', 100);
  assert.equal(normal100, Number((normal0 * 2).toFixed(6)));

  const boss0 = calculateBossKillGoldPrecise(10, 'normal', true, 0);
  const boss100 = calculateBossKillGoldPrecise(10, 'normal', true, 100);
  assert.equal(boss100, Number((boss0 * 2).toFixed(6)));

  // 2. Level clear & milestone rewards MUST be identical at Gold Mastery 0 vs 200
  const wallet0 = createInitialGoldWallet(0, 'normal');
  const wallet200 = { ...wallet0, heroGoldMasteryUpgradeLevel: 200 };

  const clear0 = applyLevelCompletionGold(wallet0, {
    completionId: 'gm_scope_L5_0',
    difficulty: 'normal',
    level: 5,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: false,
  });
  const clear200 = applyLevelCompletionGold(wallet200, {
    completionId: 'gm_scope_L5_200',
    difficulty: 'normal',
    level: 5,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: false,
  });
  assert.equal(clear0.levelClearBonus, calculateLevelClearGold(5, 3, 'normal', 0));
  assert.equal(clear200.levelClearBonus, clear0.levelClearBonus);
  assert.equal(clear0.milestoneBonus, calculateLevelMilestoneGold(5, 'normal'));
  assert.equal(clear200.milestoneBonus, clear0.milestoneBonus);

  // 3. Boss completion: Boss bonus DOES scale with Gold Mastery, milestone bonus does NOT
  const bossDone0 = applyLevelCompletionGold(wallet0, {
    completionId: 'gm_scope_B10_0',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: true,
  });
  const bossDone200 = applyLevelCompletionGold(wallet200, {
    completionId: 'gm_scope_B10_200',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: true,
  });
  assert.ok(bossDone200.bossBonus > bossDone0.bossBonus * 2.5);
  assert.equal(bossDone200.milestoneBonus, bossDone0.milestoneBonus);

  // 4. Daily login gold MUST NOT scale with Gold Mastery
  const dl0 = claimDailyLoginReward(wallet0, '2026-06-01', false);
  const dl200 = claimDailyLoginReward(wallet200, '2026-06-01', false);
  assert.equal(dl0.ok, true);
  assert.equal(dl200.ok, true);
  assert.equal(dl0.rewardGold, 5);
  assert.equal(dl200.rewardGold, 5);

  // 5. Treasure chest gold MUST NOT scale with Gold Mastery
  const baseProg = createInitialProgressionState(new Date('2026-06-01T12:00:00Z'));
  const prog = {
    ...baseProg,
    chests: { normal: 2, gold: 2, special: 2 },
  };
  const fixedRng = () => 0.01; // First dropTable row is gold
  const chest0 = openTreasureChest(prog, wallet0, 'normal', {
    rng: fixedRng,
    timestampMs: 1_700_000_000_001,
  });
  const chest200 = openTreasureChest(prog, wallet200, 'normal', {
    rng: fixedRng,
    timestampMs: 1_700_000_000_002,
  });
  assert.equal(chest0.ok, true);
  assert.equal(chest200.ok, true);
  assert.ok(chest0.goldAwarded > 0, 'Expected gold reward from chest');
  assert.equal(chest200.goldAwarded, chest0.goldAwarded);

  // 6. Daily quest & Achievement gold MUST NOT scale with Gold Mastery
  const maxedDailyProgress = Object.fromEntries(
    Object.keys(baseProg.dailyProgress).map((k) => [k, 5000])
  ) as unknown as typeof baseProg.dailyProgress;
  const progWithProgress = {
    ...prog,
    dailyProgress: maxedDailyProgress,
    stats: {
      ...baseProg.stats,
      totalCatches: 5000,
      totalValidTaps: 5000,
      totalBossDefeats: 10,
      level20BossDefeats: 5,
      totalLevelsCompleted: 50,
      totalThreeStarClears: 20,
      totalComboX5Hits: 20,
    },
  };
  const firstQuestId = progWithProgress.activeDailyQuestSlots?.[0]?.instanceId;
  assert.ok(firstQuestId, 'Expected active daily quest slot');
  const q0 = claimDailyQuestReward(progWithProgress, wallet0, firstQuestId, 'normal');
  const q200 = claimDailyQuestReward(progWithProgress, wallet200, firstQuestId, 'normal');
  assert.equal(q0.ok, true);
  assert.equal(q200.ok, true);
  assert.ok(q0.goldAwarded > 0);
  assert.equal(q200.goldAwarded, q0.goldAwarded);

  const a0 = claimAchievementReward(progWithProgress, wallet0, 'ach_catch_100');
  const a200 = claimAchievementReward(progWithProgress, wallet200, 'ach_catch_100');
  assert.equal(a0.ok, true);
  assert.equal(a200.ok, true);
  assert.ok(a0.goldAwarded > 0);
  assert.equal(a200.goldAwarded, a0.goldAwarded);
});

test('Mid-level upgrade coin banking NEVER double-credits gameplay coins on level completion', () => {
  // Player earns 20 coins in Level 1; after 10 coins they buy Saldırı Gücü Lv 1 (cost 10)
  const r1 = computeUnbankedLevelCompletionCoins(20, 10);
  assert.equal(r1.unbankedCoins, 10);
  assert.equal(r1.bankedConsumed, 10);

  // Simulate full wallet accounting: start with 0 gold
  let wallet = createInitialGoldWallet(0, 'normal');
  // Mid-level bank of 10 coins
  const bank = creditGoldToWallet(wallet, {
    amount: 10,
    source: 'normal_ghost',
    idempotencyKey: 'midrun_test_1',
  });
  wallet = bank.wallet;
  assert.equal(wallet.balance, 10);

  // Spend 10 coins on Saldırı Gücü Lv 1
  const buy = purchaseHeroAttackUpgrade(wallet, { persist: false });
  assert.equal(buy.ok, true);
  wallet = buy.wallet;
  assert.equal(wallet.balance, 0);

  // Level 1 completes with total levelEarnedCoins = 20; only 10 unbanked coins should be credited
  const completion = applyLevelCompletionGold(wallet, {
    completionId: 'no_double_credit_L1',
    difficulty: 'normal',
    level: 1,
    starsEarned: 3,
    gameplayCoins: r1.unbankedCoins,
    isBoss: false,
  });
  assert.equal(completion.gameplayCoins, 10);
  // Total gameplay gold earned = 10 (mid-level) + 10 (completion) = 20, NOT 30
  assert.equal(
    completion.wallet.totalEarned,
    20 + completion.levelClearBonus + completion.milestoneBonus
  );

  // Edge case: banked exceeds levelEarnedCoins (safe clamp to 0 unbanked)
  const rClamp = computeUnbankedLevelCompletionCoins(8, 12);
  assert.equal(rClamp.unbankedCoins, 0);
  assert.equal(rClamp.bankedConsumed, 8);
});

test('Permanent one-time reward keys survive 450+ interleaved credit/spend transactions without eviction', () => {
  assert.equal(isPermanentRewardKey('boss_first:normal:L10'), true);
  assert.equal(isPermanentRewardKey('milestone:normal:L5'), true);
  assert.equal(isPermanentRewardKey('owned_buy:effect_sparkles'), true);
  assert.equal(isPermanentRewardKey('lvl_done:R1:L1:1'), false);

  let wallet = createInitialGoldWallet(100_000, 'normal');

  // Claim L10 Boss first-victory & L10 milestone
  const firstBoss = applyLevelCompletionGold(wallet, {
    completionId: 'first_boss_L10',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: true,
  });
  wallet = firstBoss.wallet;
  assert.ok(firstBoss.bossBonus >= 4);
  assert.ok(firstBoss.milestoneBonus > 0);
  assert.ok(wallet.claimedRewardKeys.includes('boss_first:normal:L10'));
  assert.ok(wallet.claimedRewardKeys.includes('milestone:normal:L10'));

  // Flood with 460 interleaved ephemeral credits and spends (> MAX_CLAIMED_REWARD_KEYS = 400)
  for (let i = 0; i < MAX_CLAIMED_REWARD_KEYS + 60; i++) {
    const c = creditGoldToWallet(wallet, {
      amount: 10,
      source: 'normal_ghost',
      idempotencyKey: `ephemeral_credit_${i}`,
    });
    wallet = c.wallet;
    const s = spendGoldFromWallet(wallet, {
      amount: 5,
      label: `Ephemeral spend ${i}`,
      idempotencyKey: `ephemeral_spend_${i}`,
    });
    wallet = s.wallet;
  }

  // Permanent keys MUST STILL BE PRESENT
  assert.ok(wallet.claimedRewardKeys.includes('boss_first:normal:L10'));
  assert.ok(wallet.claimedRewardKeys.includes('milestone:normal:L10'));

  // Immediately verify a fresh credit key is NOT evicted by subsequent spendGoldFromWallet
  const freshCredit = creditGoldToWallet(wallet, {
    amount: 25,
    source: 'normal_ghost',
    idempotencyKey: 'fresh_lvl_done_key',
  });
  wallet = freshCredit.wallet;
  const freshSpend = spendGoldFromWallet(wallet, {
    amount: 10,
    label: 'Post-level upgrade',
    idempotencyKey: 'post_level_upgrade_key',
  });
  wallet = freshSpend.wallet;
  assert.ok(
    wallet.claimedRewardKeys.includes('fresh_lvl_done_key'),
    'spendGoldFromWallet must never evict freshly added credit keys'
  );

  // Replaying L10 Boss after 460+ transactions MUST pay 25% replay gold and 0 milestone gold
  const replayBoss = applyLevelCompletionGold(wallet, {
    completionId: 'replay_boss_L10_after_460',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: true,
  });
  assert.equal(replayBoss.milestoneBonus, 0);
  assert.ok(replayBoss.bossBonus < firstBoss.bossBonus);

  // Persistence round-trip preserves permanent keys
  const mem = createMemoryStorage();
  saveGoldWallet(replayBoss.wallet, mem);
  const reloaded = loadGoldWallet(0, mem, 'normal');
  assert.ok(reloaded.claimedRewardKeys.includes('boss_first:normal:L10'));
  assert.ok(reloaded.claimedRewardKeys.includes('milestone:normal:L10'));

  // Direct appendClaimedRewardKeys unit check
  const merged = appendClaimedRewardKeys(
    ['boss_first:easy:L20', ...Array.from({ length: 420 }, (_, i) => `e_${i}`)],
    ['new_ephemeral']
  );
  assert.ok(merged.includes('boss_first:easy:L20'));
  assert.ok(merged.includes('new_ephemeral'));
});

test('Boss kill gold preserves 50% balance (L10=22 & L20=38 on easy) and scales monotonically for L30..L1000', () => {
  // Exact L10 & L20 50% kill-gold balance (base 44/76 * 0.5 = 22/38 at 1.00x easy)
  assert.equal(calculateBossKillGoldPrecise(10, 'easy', true, 0), 22);
  assert.equal(calculateBossKillGoldPrecise(10, 'easy', false, 0), 5.5);
  assert.equal(calculateBossKillGoldPrecise(20, 'easy', true, 0), 38);
  assert.equal(calculateBossKillGoldPrecise(20, 'easy', false, 0), 9.5);

  // Difficulty ordering: easy (1.00) < normal (1.12) < master (1.30)
  for (const lv of [10, 20, 30, 50, 100, 500, 1000]) {
    const e = calculateBossDefeatGoldPrecise(lv, 'easy', true, 0);
    const n = calculateBossDefeatGoldPrecise(lv, 'normal', true, 0);
    const m = calculateBossDefeatGoldPrecise(lv, 'master', true, 0);
    assert.ok(n > e && m > n, `Difficulty gold order must hold at Boss L${lv}`);
  }

  // Strictly increasing across L10 -> L1000 and always >= 3.5x single normal ghost effective kill gold
  let prev = 0;
  for (const lv of [10, 20, 30, 40, 50, 100, 250, 500, 1000]) {
    const first = calculateBossKillGoldPrecise(lv, 'easy', true, 0);
    const replay = calculateBossKillGoldPrecise(lv, 'easy', false, 0);
    const unitEffective = getBaseGhostGoldForLevel(lv) * 0.5;
    assert.ok(first > prev, `Boss L${lv} gold (${first}) must exceed previous tier (${prev})`);
    assert.ok(
      first >= unitEffective * 3.5,
      `Boss L${lv} gold (${first}) must stay >= 3.5x effective base ghost (${unitEffective})`
    );
    assert.ok(Math.abs(replay - first * 0.25) < 1e-5, `Boss L${lv} replay must be exact 25%`);
    prev = first;
  }

  // Fractional carry conservation across repeated Boss replays (L20 normal replay = 9.5 * 1.12 = 10.64 -> * 25 = 266 exact)
  let carry = 0;
  let totalWhole = 0;
  const replayGold = calculateBossKillGoldPrecise(20, 'normal', false, 0); // 9.5 * 1.12 = 10.64
  for (let i = 0; i < 25; i++) {
    const acc = accumulateFractionalGold(carry, replayGold);
    carry = acc.nextCarry;
    totalWhole += acc.wholeGold;
  }
  assert.equal(totalWhole, 266); // 25 * 10.64 = 266.000 exact!
  assert.ok(carry < 1e-5);
});

test('All 8 unlimited upgrades have monotonic cost curves, accurate effects, negative-balance guard, and persistence', () => {
  const costFns = [
    getHeroAttackUpgradeCost,
    getHeroCritDamageUpgradeCost,
    getHeroDoubleStrikeUpgradeCost,
    getHeroGoldMasteryUpgradeCost,
    getHeroAttackSpeedUpgradeCost,
    getHeroChainAttackUpgradeCost,
    getHeroAreaDamageUpgradeCost,
    getHeroComboMasteryUpgradeCost,
  ];

  for (const fn of costFns) {
    let prev = 0;
    for (const lv of [0, 1, 5, 10, 50, 100, 250, 500]) {
      const c = fn(lv);
      assert.ok(Number.isFinite(c) && c > prev, `Upgrade cost must strictly increase at Lv ${lv}`);
      prev = c;
    }
  }

  // Effect formula spot checks (rebalanced L1–20 responsive asymptotic curves)
  assert.equal(getHeroAttackPower(0), 2);
  assert.equal(getHeroAttackPower(100), 102);
  assert.ok(Math.abs(getHeroCritCardChancePct(24) - 30) < 1e-6);
  assert.ok(Math.abs(getHeroDoubleStrikeChancePct(18) - 15) < 1e-6);
  assert.equal(getHeroGoldMasteryPct(50), 250);
  assert.ok(getHeroAutoAttackIntervalSec(0) === 1.2);
  assert.ok(getHeroAutoAttackIntervalSec(100_000) >= 0.6);
  assert.ok(Math.abs(getHeroChainAttackPct(16) - 17.5) < 1e-6);
  assert.ok(Math.abs(getHeroAreaDamagePct(20) - 30) < 1e-6);

  // Purchase all 8 upgrades, verify persistence round-trip and negative-balance refusal
  const mem = createMemoryStorage();
  let wallet = createInitialGoldWallet(1000, 'normal');
  const buyers = [
    purchaseHeroAttackUpgrade,
    purchaseHeroCritDamageUpgrade,
    purchaseHeroDoubleStrikeUpgrade,
    purchaseHeroGoldMasteryUpgrade,
    purchaseHeroAttackSpeedUpgrade,
    purchaseHeroChainAttackUpgrade,
    purchaseHeroAreaDamageUpgrade,
    purchaseHeroComboMasteryUpgrade,
  ];
  for (const buy of buyers) {
    const res = buy(wallet, { storage: mem, persist: true });
    assert.equal(res.ok, true);
    assert.ok(res.wallet.balance >= 0);
    wallet = res.wallet;
  }
  const reloaded = loadGoldWallet(0, mem, 'normal');
  assert.equal(reloaded.heroAttackUpgradeLevel, 1);
  assert.equal(reloaded.heroCritDamageUpgradeLevel, 1);
  assert.equal(reloaded.heroDoubleStrikeUpgradeLevel, 1);
  assert.equal(reloaded.heroGoldMasteryUpgradeLevel, 1);
  assert.equal(reloaded.heroAttackSpeedUpgradeLevel, 1);
  assert.equal(reloaded.heroChainAttackUpgradeLevel, 1);
  assert.equal(reloaded.heroAreaDamageUpgradeLevel, 1);
  assert.equal(reloaded.heroComboMasteryUpgradeLevel, 1);
  assert.equal(reloaded.balance, wallet.balance);
  assert.ok(reloaded.totalEarned >= reloaded.balance + reloaded.totalSpent);

  // Insufficient balance refusal
  const brokeWallet = createInitialGoldWallet(0, 'normal');
  for (const buy of buyers) {
    const res = buy(brokeWallet, { persist: false });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INSUFFICIENT_GOLD');
    assert.equal(res.wallet.balance, 0);
  }
});

test('Normal HP (L1..1000 smooth monotonic, sawtooth eliminated) and Boss HP (L10..1000 strictly monotonic) curves', () => {
  let prevNormal = 0;
  for (let lv = 1; lv <= 1000; lv++) {
    const hp = getBaseNormalGhostHp(lv);
    assert.ok(hp >= prevNormal && hp >= 6, `Normal base HP must not drop at L${lv}`);
    prevNormal = hp;
  }
  assert.ok(getBaseNormalGhostHp(111) >= getBaseNormalGhostHp(110), 'Smooth curve eliminates legacy L111 sawtooth drop');
  assert.ok(getBaseNormalGhostHp(1000) > getBaseNormalGhostHp(500));

  let prevBoss = 0;
  for (let lv = 10; lv <= 1000; lv += 10) {
    const e = computeBossMaxHpForLevel(lv, 'easy');
    const n = computeBossMaxHpForLevel(lv, 'normal');
    const m = computeBossMaxHpForLevel(lv, 'master');
    assert.ok(e < n && n < m, `Boss HP difficulty ordering must hold at L${lv}`);
    assert.ok(n > prevBoss, `Boss HP must strictly increase at L${lv}`);
    prevBoss = n;
  }
});

test('Area Damage comparative analysis: live minimum-1 behavior vs continuous expected damage (L1-100 vs L100-1000)', () => {
  // Confirm live code preserves minimum-1 splash damage when areaDamagePct > 0
  const lv1AreaPct = getHeroAreaDamagePct(1); // 60 * 1 / 21 = 2.857%
  const lowHit = resolveHeroCombatAttack(
    {
      attackPower: 8,
      critChancePct: 0,
      doubleStrikeChancePct: 0,
      chainAttackChancePct: 0,
      areaDamagePct: lv1AreaPct,
      comboMultiplier: 1,
      comboMasteryLevel: 0,
    },
    () => 0.99
  );
  // Continuous expected splash = 8 * 0.02857 = 0.2286, while live Option A rounds up to 1
  const continuousEarly = 8 * (lv1AreaPct / 100);
  assert.equal(lowHit.areaDamage, 1);
  assert.ok(continuousEarly > 0.2 && continuousEarly < 0.3);
  const earlyInflationRatio = lowHit.areaDamage / continuousEarly;
  assert.ok(earlyInflationRatio > 4, 'Early Lv1 Area Damage rounds up to min-1 over fractional continuous expectation');

  // At high level (L500+ scale: primaryDamage=300, areaLv=80 -> 48%), Option A vs continuous converges (<1% delta)
  const lv80AreaPct = getHeroAreaDamagePct(80);
  const highHit = resolveHeroCombatAttack(
    {
      attackPower: 300,
      critChancePct: 0,
      doubleStrikeChancePct: 0,
      chainAttackChancePct: 0,
      areaDamagePct: lv80AreaPct,
      comboMultiplier: 1,
      comboMasteryLevel: 0,
    },
    () => 0.99
  );
  const continuousLate = 300 * (lv80AreaPct / 100);
  const lateRelDelta = Math.abs(highHit.areaDamage - continuousLate) / continuousLate;
  assert.ok(lateRelDelta < 0.01, 'Late-game Option A vs continuous divergence converges below 1%');
});
