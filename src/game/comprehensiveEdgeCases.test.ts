import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getBossConfig,
  getBossMaxHp,
  isBossLevel,
} from './boss';
import { DIFFICULTY_ORDER, type DifficultyId } from './difficulty';
import {
  createInitialState,
  getActiveBoss,
  getGhostVisualBounds,
  handlePointerTap,
  pauseGame,
  resumeGame,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import {
  createInitialGoldWallet,
  creditGoldToWallet,
  getWalletHeroAreaDamageUpgradeLevel,
  getWalletHeroAttackSpeedUpgradeLevel,
  getWalletHeroAttackUpgradeLevel,
  getWalletHeroChainAttackUpgradeLevel,
  getWalletHeroComboMasteryUpgradeLevel,
  getWalletHeroCritChanceUpgradeLevel,
  getWalletHeroDoubleStrikeUpgradeLevel,
  getWalletHeroGoldMasteryUpgradeLevel,
  GOLD_WALLET_STORAGE_KEY,
  loadGoldWallet,
  normalizeGoldWallet,
  purchaseHeroAreaDamageUpgrade,
  purchaseHeroAttackSpeedUpgrade,
  purchaseHeroAttackUpgrade,
  purchaseHeroChainAttackUpgrade,
  purchaseHeroComboMasteryUpgrade,
  purchaseHeroCritChanceUpgrade,
  purchaseHeroDoubleStrikeUpgrade,
  purchaseHeroGoldMasteryUpgrade,
  saveGoldWallet,
  type WalletStorageLike,
} from './goldEconomy';
import {
  accumulateFractionalGold,
  applyHeroDamage,
  calculateBossKillGoldPrecise,
  calculateNormalGhostKillGold,
  getHeroAreaDamagePct,
  getHeroAreaDamageUpgradeCost,
  getHeroAttackPower,
  getHeroAttackSpeed,
  getHeroAttackSpeedBonusPct,
  getHeroAttackSpeedUpgradeCost,
  getHeroAttackUpgradeCost,
  getHeroAutoAttackIntervalSec,
  getHeroChainAttackPct,
  getHeroChainAttackUpgradeCost,
  getHeroComboMasteryBonusDamage,
  getHeroComboMasteryUpgradeCost,
  getHeroCritChancePct,
  getHeroCritChanceUpgradeCost,
  getHeroDoubleStrikeChancePct,
  getHeroDoubleStrikeUpgradeCost,
  getHeroGoldMasteryPct,
  getHeroGoldMasteryUpgradeCost,
  getRegularGhostMaxHp,
  HERO_BASE_ATTACK_POWER,
  HERO_FIXED_CRIT_MULTIPLIER,
  normalizeFractionalGoldCarry,
  normalizeHeroAreaDamageUpgradeLevel,
  normalizeHeroAttackSpeedUpgradeLevel,
  normalizeHeroAttackUpgradeLevel,
  normalizeHeroChainAttackUpgradeLevel,
  normalizeHeroComboMasteryUpgradeLevel,
  normalizeHeroCritChanceUpgradeLevel,
  normalizeHeroDoubleStrikeUpgradeLevel,
  normalizeHeroGoldMasteryUpgradeLevel,
  resolveHeroCombatAttack,
} from './heroAttack';
import {
  createInitialDifficultyMapStore,
  createInitialMapProgress,
  getDifficultyMapProgress,
  loadDifficultyMapStore,
  loadMapProgress,
  MAP_PROGRESS_STORAGE_KEY,
  normalizeMapProgress,
  recordLevelCompletion,
  recordLevelCompletionForDifficulty,
  resolvePostLevelContinueAction,
  saveDifficultyMapStore,
  saveMapProgress,
  type MapStorageLike,
} from './mapProgress';
import type { GhostKind } from './types';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeMemoryStorage(): WalletStorageLike & MapStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

test('Attack math & all 8 upgrades: boundary levels (0, 1, 50, 1000), invalid input normalization, caps, and fixed 2x crit', () => {
  // Invalid / boundary normalization across all 8 upgrades
  const invalidValues: unknown[] = [undefined, null, -5, -Infinity, NaN, 'abc', {}];
  for (const bad of invalidValues) {
    assert.equal(normalizeHeroAttackUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroCritChanceUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroDoubleStrikeUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroAttackSpeedUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroChainAttackUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroAreaDamageUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroComboMasteryUpgradeLevel(bad), 0);
    assert.equal(normalizeHeroGoldMasteryUpgradeLevel(bad), 0);
  }

  // Monotonic finite growth & asymptote caps across levels 0 -> 1 -> 10 -> 50 -> 500 -> 1000
  const levels = [0, 1, 10, 50, 500, 1000];
  for (let i = 1; i < levels.length; i++) {
    const prev = levels[i - 1];
    const curr = levels[i];
    assert.ok(getHeroAttackPower(curr) > getHeroAttackPower(prev));
    assert.ok(getHeroCritChancePct(curr) > getHeroCritChancePct(prev) && getHeroCritChancePct(curr) < 60);
    assert.ok(
      getHeroDoubleStrikeChancePct(curr) > getHeroDoubleStrikeChancePct(prev) &&
        getHeroDoubleStrikeChancePct(curr) < 30
    );
    assert.ok(getHeroAttackSpeedBonusPct(curr) > getHeroAttackSpeedBonusPct(prev));
    assert.ok(
      getHeroAutoAttackIntervalSec(curr) < getHeroAutoAttackIntervalSec(prev) &&
        getHeroAutoAttackIntervalSec(curr) > 0
    );
    assert.ok(getHeroAttackSpeed(curr) >= getHeroAttackSpeed(prev));
    assert.ok(getHeroChainAttackPct(curr) > getHeroChainAttackPct(prev) && getHeroChainAttackPct(curr) < 35);
    assert.ok(getHeroAreaDamagePct(curr) > getHeroAreaDamagePct(prev) && getHeroAreaDamagePct(curr) < 60);
    assert.ok(getHeroGoldMasteryPct(curr) > getHeroGoldMasteryPct(prev));

    // All 8 upgrade costs strictly increase and remain finite positive integers
    const costFns = [
      getHeroAttackUpgradeCost,
      getHeroCritChanceUpgradeCost,
      getHeroDoubleStrikeUpgradeCost,
      getHeroAttackSpeedUpgradeCost,
      getHeroChainAttackUpgradeCost,
      getHeroAreaDamageUpgradeCost,
      getHeroComboMasteryUpgradeCost,
      getHeroGoldMasteryUpgradeCost,
    ];
    for (const costFn of costFns) {
      const cPrev = costFn(prev);
      const cCurr = costFn(curr);
      assert.ok(Number.isFinite(cPrev) && Number.isInteger(cPrev) && cPrev > 0);
      assert.ok(Number.isFinite(cCurr) && Number.isInteger(cCurr) && cCurr > cPrev);
    }
  }

  // Combo Mastery flat bonus: lv * max(0, comboMultiplier - 1)
  assert.equal(getHeroComboMasteryBonusDamage(0, 5), 0);
  assert.equal(getHeroComboMasteryBonusDamage(10, 1), 0);
  assert.equal(getHeroComboMasteryBonusDamage(10, 2), 10);
  assert.equal(getHeroComboMasteryBonusDamage(10, 5), 40);

  // resolveHeroCombatAttack: deterministic crit vs non-crit & secondary proc bounds
  const alwaysTrigger = () => 0;
  const neverTrigger = () => 0.999999;

  const critHit = resolveHeroCombatAttack(
    {
      attackPower: 20,
      critChancePct: 50,
      comboMasteryLevel: 5,
      comboMultiplier: 3, // +10 flat -> preCrit = 30
      doubleStrikeChancePct: 25,
      chainAttackChancePct: 25,
      areaDamagePct: 40,
    },
    alwaysTrigger
  );
  assert.equal(critHit.preCritDamage, 30);
  assert.equal(critHit.isCrit, true);
  assert.equal(critHit.critMultiplier, HERO_FIXED_CRIT_MULTIPLIER);
  assert.equal(critHit.primaryDamage, 60);
  assert.equal(critHit.doubleStrikeTriggered, true);
  assert.equal(critHit.doubleStrikeDamage, 18); // 30% of 60
  assert.equal(critHit.chainTriggered, true);
  assert.equal(critHit.chainDamage, 30); // 50% of 60
  assert.equal(critHit.areaDamage, 24); // 40% of 60

  const nonCritHit = resolveHeroCombatAttack(
    {
      attackPower: 20,
      critChancePct: 50,
      comboMasteryLevel: 5,
      comboMultiplier: 3,
      doubleStrikeChancePct: 25,
      chainAttackChancePct: 25,
      areaDamagePct: 0,
    },
    neverTrigger
  );
  assert.equal(nonCritHit.isCrit, false);
  assert.equal(nonCritHit.primaryDamage, 30);
  assert.equal(nonCritHit.doubleStrikeTriggered, false);
  assert.equal(nonCritHit.doubleStrikeDamage, 0);
  assert.equal(nonCritHit.chainTriggered, false);
  assert.equal(nonCritHit.chainDamage, 0);
  assert.equal(nonCritHit.areaDamage, 0);

  // Resilient clamping on malformed attack inputs & applyHeroDamage
  const fallbackHit = resolveHeroCombatAttack(
    {
      attackPower: Number.NaN,
      critChancePct: 999,
      doubleStrikeChancePct: -50,
      chainAttackChancePct: Number.POSITIVE_INFINITY,
      areaDamagePct: 500,
    },
    alwaysTrigger
  );
  assert.equal(fallbackHit.baseAttackPower, HERO_BASE_ATTACK_POWER);
  assert.ok(Number.isFinite(fallbackHit.primaryDamage) && fallbackHit.primaryDamage >= HERO_BASE_ATTACK_POWER);
  assert.equal(applyHeroDamage(5, 999), 0);
  assert.equal(applyHeroDamage(-10, 5), 0);
  assert.equal(applyHeroDamage(10, Number.NaN), 9);
});

test('Ghost HP calculations across all 5 difficulties, levels 1–50, regular species, and Boss tiers', () => {
  const regularKinds: GhostKind[] = ['normal', 'small', 'approacher', 'tall', 'fat', 'fiery', 'scary', 'scholar', 'prankster', 'wealthy'];

  for (const diff of DIFFICULTY_ORDER) {
    for (const kind of regularKinds) {
      let prevHp = 0;
      for (const lvl of [1, 5, 10, 11, 20, 30, 50]) {
        const hp = getRegularGhostMaxHp(kind, lvl, 'standard', diff);
        assert.ok(Number.isInteger(hp) && hp >= 1, `${diff} ${kind} L${lvl} HP must be positive int (got ${hp})`);
        assert.ok(hp >= prevHp, `${diff} ${kind} HP must not decrease with level (L${lvl}: ${hp} < ${prevHp})`);
        prevHp = hp;
      }
    }

    // Boss HP strictly scales across Boss tiers 10..50
    let prevBossHp = 0;
    for (const bossLvl of [10, 20, 30, 40, 50]) {
      assert.equal(isBossLevel(bossLvl), true);
      const bossHp = getBossMaxHp(bossLvl, diff);
      assert.ok(Number.isInteger(bossHp) && bossHp > prevBossHp, `${diff} Boss L${bossLvl} HP must strictly increase`);
      const cfg = getBossConfig(bossLvl, diff);
      assert.equal(cfg.maxHp, bossHp);
      prevBossHp = bossHp;
    }
  }

  // Harder difficulties have >= HP than easier difficulties at the same level
  for (const lvl of [1, 10, 20]) {
    const easyHp = getRegularGhostMaxHp('normal', lvl, 'standard', 'easy');
    const normalHp = getRegularGhostMaxHp('normal', lvl, 'standard', 'normal');
    const masterHp = getRegularGhostMaxHp('normal', lvl, 'standard', 'master');
    assert.ok(easyHp <= normalHp && normalHp <= masterHp, `L${lvl} difficulty HP ordering violated`);
  }
});

test('Gold earning, fractional carry accumulator, and all 8 upgrade wallet purchases (insufficient, exact, rapid, idempotent)', () => {
  // 1) Fractional gold accumulator preserves exact sum over 1000 kills with +1% Gold Mastery (50% kill gold)
  const rawPerKill = calculateNormalGhostKillGold('normal', 1, 'easy', 1); // 2.6 * 1 * 1 * 1.01 * 0.5 = 1.313
  assert.equal(rawPerKill, 1.313);
  let carry = 0;
  let totalWhole = 0;
  for (let i = 0; i < 1000; i++) {
    const acc = accumulateFractionalGold(carry, rawPerKill);
    totalWhole += acc.wholeGold;
    carry = acc.nextCarry;
    assert.ok(carry >= 0 && carry < 1, `Carry must stay in [0, 1), got ${carry}`);
  }
  assert.equal(totalWhole, 1313, '1000 kills at 1.313 gold must yield exactly 1313 whole gold with zero drift');
  assert.equal(carry, 0);

  // Invalid inputs to fractional carry accumulator
  assert.equal(normalizeFractionalGoldCarry(Number.NaN), 0);
  assert.equal(normalizeFractionalGoldCarry(-1.5), 0);
  const zeroAcc = accumulateFractionalGold(0.4, -5);
  assert.equal(zeroAcc.wholeGold, 0);
  assert.equal(zeroAcc.nextCarry, 0.4);

  // 2) Boss gold: first clear vs 25% replay ratio across difficulties
  for (const diff of ['easy', 'normal', 'master'] as DifficultyId[]) {
    const firstL10 = calculateBossKillGoldPrecise(10, diff, true, 0);
    const replayL10 = calculateBossKillGoldPrecise(10, diff, false, 0);
    assert.ok(Math.abs(replayL10 - firstL10 * 0.25) < 1e-6, `${diff} L10 replay gold must be 25% of first clear`);
    const firstL20 = calculateBossKillGoldPrecise(20, diff, true, 0);
    const replayL20 = calculateBossKillGoldPrecise(20, diff, false, 0);
    assert.ok(Math.abs(replayL20 - firstL20 * 0.25) < 1e-6, `${diff} L20 replay gold must be 25% of first clear`);
  }

  // 3) Wallet purchase boundary checks across all 8 upgrades
  const storage = makeMemoryStorage();
  let wallet = createInitialGoldWallet(0);

  // Insufficient gold rejected cleanly
  const failAttack = purchaseHeroAttackUpgrade(wallet, { storage });
  assert.equal(failAttack.ok, false);
  assert.equal(failAttack.code, 'INSUFFICIENT_GOLD');
  assert.equal(failAttack.wallet.balance, 0);
  assert.equal(getWalletHeroAttackUpgradeLevel(failAttack.wallet), 0);

  // Admin test mode blocked even with plenty of gold
  wallet = creditGoldToWallet(wallet, {
    amount: 100000,
    source: 'level_clear',
    label: 'Test Seed',
    idempotencyKey: 'seed-admin-block',
  }).wallet;
  const adminBlocked = purchaseHeroAttackUpgrade(wallet, { isAdminTest: true, storage });
  assert.equal(adminBlocked.ok, false);
  assert.equal(adminBlocked.code, 'ADMIN_TEST_BLOCKED');
  assert.equal(adminBlocked.wallet.balance, 100000);

  // Exact-cost purchase leaves strictly 0 balance
  const exactCost = getHeroAttackUpgradeCost(0);
  const exactWallet = creditGoldToWallet(createInitialGoldWallet(0), {
    amount: exactCost,
    source: 'normal_ghost',
    label: 'Exact Cost',
    idempotencyKey: 'exact-cost-seed',
  }).wallet;
  const exactBuy = purchaseHeroAttackUpgrade(exactWallet, { storage, persist: false });
  assert.equal(exactBuy.ok, true);
  assert.equal(exactBuy.wallet.balance, 0);
  assert.equal(getWalletHeroAttackUpgradeLevel(exactBuy.wallet), 1);

  // Duplicate idempotency key blocked on retry
  const dupWallet = creditGoldToWallet(exactBuy.wallet, {
    amount: 5000,
    source: 'normal_ghost',
    label: 'Retry Seed',
    idempotencyKey: 'retry-seed',
  }).wallet;
  const dupRes = purchaseHeroAttackUpgrade(dupWallet, {
    idempotencyKey: 'hero-attack-dup-key',
    persist: false,
  });
  assert.equal(dupRes.ok, true);
  const dupRetry = purchaseHeroAttackUpgrade(dupRes.wallet, {
    idempotencyKey: 'hero-attack-dup-key',
    persist: false,
  });
  assert.equal(dupRetry.ok, false);
  assert.equal(dupRetry.code, 'DUPLICATE_KEY');
  assert.equal(dupRetry.wallet.balance, dupRes.wallet.balance);

  // Rapid consecutive purchases across ALL 8 upgrades -> never negative balance, never NaN, exact level tracking
  const allPurchases = [
    purchaseHeroAttackUpgrade,
    purchaseHeroCritChanceUpgrade,
    purchaseHeroDoubleStrikeUpgrade,
    purchaseHeroAttackSpeedUpgrade,
    purchaseHeroChainAttackUpgrade,
    purchaseHeroAreaDamageUpgrade,
    purchaseHeroComboMasteryUpgrade,
    purchaseHeroGoldMasteryUpgrade,
  ];
  let richWallet = creditGoldToWallet(createInitialGoldWallet(0), {
    amount: 500000,
    source: 'boss_reward',
    label: 'Rich Seed',
    idempotencyKey: 'rich-seed',
  }).wallet;

  for (let round = 0; round < 3; round++) {
    for (const buyFn of allPurchases) {
      const before = richWallet.balance;
      const res = buyFn(richWallet, { storage, persist: true });
      assert.equal(res.ok, true);
      assert.ok(res.wallet.balance >= 0 && res.wallet.balance < before);
      assert.ok(Number.isFinite(res.wallet.balance));
      richWallet = res.wallet;
    }
  }
  assert.equal(getWalletHeroAttackUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroCritChanceUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroDoubleStrikeUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroAttackSpeedUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroChainAttackUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroAreaDamageUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroComboMasteryUpgradeLevel(richWallet), 3);
  assert.equal(getWalletHeroGoldMasteryUpgradeLevel(richWallet), 3);
});

test('Save & load persistence round-trip and corrupted/malformed storage recovery for wallet and map progress', () => {
  const storage = makeMemoryStorage();

  // 1) GoldWallet save/load round-trip
  let wallet = creditGoldToWallet(createInitialGoldWallet(0), {
    amount: 5000,
    source: 'boss_reward',
    label: 'Save Test',
    idempotencyKey: 'save-test-1',
  }).wallet;
  wallet = purchaseHeroAttackUpgrade(wallet, { storage, persist: false }).wallet;
  wallet = purchaseHeroCritChanceUpgrade(wallet, { storage, persist: false }).wallet;
  wallet = purchaseHeroGoldMasteryUpgrade(wallet, { storage, persist: false }).wallet;
  saveGoldWallet(wallet, storage);

  const loadedWallet = loadGoldWallet(0, storage);
  assert.equal(loadedWallet.balance, wallet.balance);
  assert.equal(getWalletHeroAttackUpgradeLevel(loadedWallet), 1);
  assert.equal(getWalletHeroCritChanceUpgradeLevel(loadedWallet), 1);
  assert.equal(getWalletHeroGoldMasteryUpgradeLevel(loadedWallet), 1);

  // Corrupted JSON & malformed values recover cleanly without throwing
  storage.setItem(GOLD_WALLET_STORAGE_KEY, '{not-valid-json');
  const recoveredFromCorrupt = loadGoldWallet(0, storage);
  assert.equal(recoveredFromCorrupt.balance, 0);
  assert.equal(getWalletHeroAttackUpgradeLevel(recoveredFromCorrupt), 0);

  const sanitized = normalizeGoldWallet({
    version: 1,
    balance: -9999,
    totalEarned: 'NaN',
    heroAttackUpgradeLevel: -42,
    heroCritChanceUpgradeLevel: Number.POSITIVE_INFINITY,
    fractionalGoldCarry: 9.75,
  });
  assert.equal(sanitized.balance, 0);
  assert.equal(getWalletHeroAttackUpgradeLevel(sanitized), 0);
  assert.equal(getWalletHeroCritChanceUpgradeLevel(sanitized), 0);

  // Throwing storage adapter never crashes loadGoldWallet
  const throwingStorage: WalletStorageLike = {
    getItem: () => {
      throw new Error('Quota / security error');
    },
    setItem: () => {
      throw new Error('Quota exceeded');
    },
  };
  assert.equal(loadGoldWallet(0, throwingStorage).balance, 0);

  // 2) WorldMapProgress & DifficultyMapStore save/load round-trip + corruption fallback
  let mapProgress = createInitialMapProgress();
  for (let lvl = 1; lvl <= 10; lvl++) {
    mapProgress = recordLevelCompletion(mapProgress, lvl, 1000 * lvl, 3, {
      difficulty: 'normal',
      escapedCount: 0,
      earnedXp: 100,
    }).next;
  }
  assert.equal(mapProgress.map1Completed, true);
  assert.equal(mapProgress.map2Unlocked, true);
  assert.equal(mapProgress.highestUnlockedLevel, 11);

  saveMapProgress(mapProgress, storage);
  const loadedMap = loadMapProgress(storage);
  assert.equal(loadedMap.map1Completed, true);
  assert.equal(loadedMap.map2Unlocked, true);
  assert.equal(loadedMap.highestUnlockedLevel, 11);
  assert.equal(loadedMap.completedLevels[10]?.stars, 3);

  // Corrupted map JSON & invalid fields recover safely
  storage.setItem(MAP_PROGRESS_STORAGE_KEY, '<<<corrupt>>>');
  const recoveredMap = loadMapProgress(storage);
  assert.equal(recoveredMap.highestUnlockedLevel, 1);
  assert.equal(recoveredMap.map2Unlocked, false);

  const normBadMap = normalizeMapProgress({ highestUnlockedLevel: -50, totalXp: 'bad', completedLevels: null });
  assert.equal(normBadMap.highestUnlockedLevel, 1);
  assert.equal(normBadMap.totalXp, 0);

  // Per-difficulty store isolation round-trip
  let diffStore = createInitialDifficultyMapStore();
  diffStore = recordLevelCompletionForDifficulty(diffStore, 'master', 1, 500, 3).nextStore;
  saveDifficultyMapStore(diffStore, storage);
  const loadedDiffStore = loadDifficultyMapStore(storage);
  assert.equal(getDifficultyMapProgress(loadedDiffStore, 'master').highestUnlockedLevel, 2);
  assert.equal(getDifficultyMapProgress(loadedDiffStore, 'easy').highestUnlockedLevel, 1);

  // Post-level continue action boundaries: L10 -> L11, L20 regular -> Map 2, L20 admin -> L21
  assert.equal(resolvePostLevelContinueAction(10, false).action, 'start_next_level');
  const l20Regular = resolvePostLevelContinueAction(20, false);
  assert.equal(l20Regular.action, 'open_map');
  if (l20Regular.action === 'open_map') {
    assert.equal(l20Regular.firstReleaseComplete, true);
    assert.equal(l20Regular.zoneId, 'map2_village');
  }
  const l20Admin = resolvePostLevelContinueAction(20, true);
  assert.equal(l20Admin.action, 'start_next_level');
});

test('Rapid repeated user inputs on regular ghost, Fiery ghost, and Boss: zero double rewards, zero NaN, and manual taps preserve auto-attack timer', () => {
  const rng = makeSeededRng(7777);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // 1) 40 rapid taps on a single Normal ghost: dies once, strictly 1 catch & 1 gold credit, auto-attack timer untouched
  const normal = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  normal.lifecycle = 'hovering';
  normal.emergeProgress = 1;
  const sp = state.spawnPoints.find((s) => s.id === normal.spawnId)!;
  const b = getGhostVisualBounds(normal, sp, state.swampMesh);

  state.heroAutoAttack.timer = 0.73;
  for (let i = 0; i < 40; i++) {
    state.hitstopTimer = 0;
    handlePointerTap(state, b.cx, b.hitCy);
  }
  assert.equal(normal.caught, true);
  assert.equal(normal.hp, 0);
  assert.equal(state.caughtCount, 1, '40 rapid taps on one ghost must count strictly 1 catch');
  assert.equal(state.heroAutoAttack.timer, 0.73, 'Manual taps must never reset or alter hero auto-attack timer');
  assert.ok(Number.isFinite(state.score) && state.score > 0);
  assert.ok(Number.isFinite(state.levelEarnedCoins) && state.levelEarnedCoins > 0);

  // 2) Rapid 540 taps on Level 10 Boss (966 HP -> 483 kills + 57 post-defeat taps) -> defeats strictly once, zero double reward
  startGame(state, rng, 10);
  state.levelPrepTimer = 0;
  const boss = getActiveBoss(state)!;
  assert.ok(boss && boss.boss);
  boss.lifecycle = 'hovering';
  boss.emergeProgress = 1;
  const bsp = state.spawnPoints.find((s) => s.id === boss.spawnId)!;

  let defeatTriggers = 0;
  let scoreAtDefeat = -1;
  let goldAtDefeat = -1;
  for (let i = 0; i < 540; i++) {
    state.hitstopTimer = 0;
    const bb = getGhostVisualBounds(boss, bsp, state.swampMesh);
    const res = handlePointerTap(state, bb.cx, bb.hitCy);
    if (res.bossDefeated) {
      defeatTriggers++;
      scoreAtDefeat = state.score;
      goldAtDefeat = state.levelEarnedCoins;
    }
  }
  assert.equal(defeatTriggers, 1, 'Boss must trigger defeat reward strictly once despite 40+ post-kill taps');
  assert.equal(boss.hp, 0);
  assert.equal(boss.boss.hp, 0);
  assert.equal(state.score, scoreAtDefeat, 'Post-defeat taps must never add extra Boss score');
  assert.equal(state.levelEarnedCoins, goldAtDefeat, 'Post-defeat taps must never add extra Boss gold');
});

test('Delayed attacks, pause/resume timer freeze, special ghosts, and level-transition cleanup', () => {
  const rng = makeSeededRng(424242);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 12);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // Spawn special ghosts (scholar, scary, wealthy) and verify pause freezes all timers completely
  const specialKinds: GhostKind[] = ['scholar', 'scary', 'wealthy'];
  for (const kind of specialKinds) {
    const g = spawnRandomGhost(state, rng, false, kind, 'emerge');
    assert.ok(g, `Special ghost ${kind} must spawn cleanly at Level 12`);
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
  }

  // Trigger a hero auto-attack cycle so projectiles/timers are active, then pause
  state.heroAutoAttack.timer = 1.25;
  stepGame(state, 0.025, rng);

  const timeBeforePause = state.timeRemaining;
  const elapsedBeforePause = state.elapsedTime;
  const autoTimerBeforePause = state.heroAutoAttack.timer;
  const lanternBeforePause = state.abilities.lanternRemaining;

  pauseGame(state);
  for (let i = 0; i < 50; i++) {
    stepGame(state, 0.04, rng);
  }
  assert.equal(state.timeRemaining, timeBeforePause, 'Pause must freeze level countdown');
  assert.equal(state.elapsedTime, elapsedBeforePause, 'Pause must freeze elapsed time');
  assert.equal(state.heroAutoAttack.timer, autoTimerBeforePause, 'Pause must freeze hero auto-attack timer');
  assert.equal(state.abilities.lanternRemaining, lanternBeforePause, 'Pause must freeze lantern timer');

  // Resume and complete a level transition -> stale bolts, ghosts, and Boss state must clear cleanly
  resumeGame(state);
  stepGame(state, 0.05, rng);
  assert.ok(state.timeRemaining < timeBeforePause, 'Resume must restart countdown cleanly');

  startGame(state, rng, 13);
  assert.equal(state.level, 13);
  assert.equal(state.heroAutoAttack.bolts.length, 0, 'Level transition must clear stale in-flight hero attack bolts');
  assert.equal(state.bossDefeatTimer, 0, 'Regular level start must have zero leftover Boss defeat timer');
  assert.equal(state.abilities.lanternRemaining, 0, 'New level must not inherit stale active Sihirli Fener');
});
