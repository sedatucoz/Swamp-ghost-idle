import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import {
  adminSandboxGrantFreePurchase,
  createAdminSandboxBundle,
} from './adminSandbox';
import {
  BOSS_BASE_HP_OFFSET,
  BOSS_HP_PER_TIER,
  getBossConfig,
  getBossMaxHp,
  isBossLevel,
} from './boss';
import { CHARACTER_REGISTRY } from './characters';
import {
  computeHudHeartsDisplay,
  computeMaxLifeCapacity,
  createInitialActiveLivesState,
  createInitialPermanentExtraLifeState,
  createInitialSwampCrystalWallet,
  recordCurrentLivesForDifficulty,
  resolveStartingLivesForLevel,
} from './crystalAndShopSystem';
import { calculateFinalGhostScore, DIFFICULTY_ORDER } from './difficulty';
import {
  createInitialState,
  getGhostVisualBounds,
  getHudSnapshot,
  grantCurrentLives,
  handlePointerTap,
  HERO_AUTO_ATTACK_BOLT_DURATION_SEC,
  HERO_AUTO_ATTACK_INTERVAL_SEC,
  setHeroAttackPower,
  setHeroCombatStats,
  setPermanentMaxLives,
  spawnAdminRegularGhost,
  spawnBossForLevel,
  startGame,
  stepGame,
} from './engine';
import {
  applyLevelCompletionGold,
  createInitialGoldWallet,
  creditGoldToWallet,
  GOLD_WALLET_STORAGE_KEY,
  type GoldWalletState,
  getWalletHeroAreaDamageUpgradeLevel,
  getWalletHeroAttackPower,
  getWalletHeroAttackSpeedUpgradeLevel,
  getWalletHeroAttackUpgradeLevel,
  getWalletHeroBossMasteryPct,
  getWalletHeroBossMasteryUpgradeLevel,
  getWalletHeroChainAttackUpgradeLevel,
  getWalletHeroComboMasteryUpgradeLevel,
  getWalletHeroCritChancePct,
  getWalletHeroCritChanceUpgradeLevel,
  getWalletHeroCritDamageMultiplier,
  getWalletHeroCritDamageUpgradeLevel,
  getWalletHeroDoubleStrikeChancePct,
  getWalletHeroDoubleStrikeUpgradeLevel,
  getWalletHeroExecuteDamageUpgradeLevel,
  getWalletHeroGoldMasteryPct,
  getWalletHeroGoldMasteryUpgradeLevel,
  getWalletHeroLifeMasteryExtraLives,
  getWalletHeroLifeMasteryUpgradeLevel,
  loadGoldWallet,
  normalizeGoldWallet,
  purchaseHeroAreaDamageUpgrade,
  purchaseHeroAttackSpeedUpgrade,
  purchaseHeroAttackUpgrade,
  purchaseHeroBossMasteryUpgrade,
  purchaseHeroChainAttackUpgrade,
  purchaseHeroComboMasteryUpgrade,
  purchaseHeroCritChanceUpgrade,
  purchaseHeroCritDamageUpgrade,
  purchaseHeroDoubleStrikeUpgrade,
  purchaseHeroExecuteDamageUpgrade,
  purchaseHeroGoldMasteryUpgrade,
  purchaseHeroLifeMasteryUpgrade,
  saveGoldWallet,
  switchGoldWalletDifficulty,
  type WalletStorageLike,
} from './goldEconomy';
import {
  applyHeroDamage,
  applyHeroGoldMasteryBonus,
  buildHeroAreaDamageUpgradeKey,
  buildHeroAttackSpeedUpgradeKey,
  buildHeroAttackUpgradeKey,
  buildHeroBossMasteryUpgradeKey,
  buildHeroChainAttackUpgradeKey,
  buildHeroComboMasteryUpgradeKey,
  buildHeroDoubleStrikeUpgradeKey,
  buildHeroExecuteDamageUpgradeKey,
  buildHeroGoldMasteryUpgradeKey,
  buildHeroLifeMasteryUpgradeKey,
  calculateBossKillGoldPrecise,
  formatAttackSpeedVal,
  formatCritMultiplierTr,
  getHeroAreaDamagePct,
  getHeroAreaDamageUpgradeCost,
  getHeroAttackPower,
  getHeroAttackSnapshot,
  getHeroAttackSpeed,
  getHeroAttackSpeedUpgradeCost,
  getHeroAttackUpgradeCost,
  getHeroAutoAttackIntervalSec,
  getHeroBossMasteryPct,
  getHeroBossMasteryUpgradeCost,
  getHeroChainAttackPct,
  getHeroChainAttackUpgradeCost,
  getHeroCombatStatsSnapshot,
  getHeroComboMasteryBonusDamage,
  getHeroComboMasteryUpgradeCost,
  getHeroCritCardChancePct,
  getHeroCritChancePct,
  getHeroCritChanceUpgradeCost,
  getHeroCritDamageMultiplier,
  getHeroCritDamageUpgradeCost,
  getHeroDoubleStrikeChancePct,
  getHeroDoubleStrikeUpgradeCost,
  getHeroExecuteDamagePct,
  getHeroExecuteDamageUpgradeCost,
  getHeroGoldMasteryPct,
  getHeroGoldMasteryUpgradeCost,
  getHeroLifeMasteryExtraLives,
  getHeroLifeMasteryUpgradeCost,
  getRegularGhostMaxHp,
  HERO_AREA_DAMAGE_BASE_UPGRADE_COST,
  HERO_AREA_DAMAGE_STEP_PCT,
  HERO_ATTACK_SPEED_BASE_UPGRADE_COST,
  HERO_ATTACK_SPEED_STEP,
  HERO_AUTO_ATTACK_BASE_INTERVAL_SEC,
  HERO_BASE_AREA_DAMAGE_PCT,
  HERO_BASE_ATTACK_POWER,
  HERO_BASE_ATTACK_SPEED,
  HERO_BASE_BOSS_MASTERY_PCT,
  HERO_BASE_CHAIN_ATTACK_PCT,
  HERO_BASE_CRIT_CHANCE_PCT,
  HERO_BASE_CRIT_DAMAGE_MULT,
  HERO_BASE_DOUBLE_STRIKE_CHANCE_PCT,
  HERO_BASE_EXECUTE_DAMAGE_PCT,
  HERO_BASE_GOLD_MASTERY_PCT,
  HERO_BASE_LIFE_MASTERY_EXTRA_LIVES,
  HERO_BOSS_MASTERY_BASE_UPGRADE_COST,
  HERO_BOSS_MASTERY_STEP_PCT,
  HERO_CHAIN_ATTACK_BASE_UPGRADE_COST,
  HERO_CHAIN_ATTACK_STEP_PCT,
  HERO_COMBO_MASTERY_BASE_UPGRADE_COST,
  HERO_CRIT_CHANCE_BASE_UPGRADE_COST,
  HERO_CRIT_DAMAGE_BASE_UPGRADE_COST,
  HERO_DOUBLE_STRIKE_BASE_UPGRADE_COST,
  HERO_DOUBLE_STRIKE_STEP_PCT,
  HERO_EXECUTE_DAMAGE_BASE_UPGRADE_COST,
  HERO_EXECUTE_DAMAGE_STEP_PCT,
  HERO_GOLD_MASTERY_BASE_UPGRADE_COST,
  HERO_GOLD_MASTERY_STEP_PCT,
  HERO_LIFE_MASTERY_BASE_UPGRADE_COST,
  HERO_LIFE_MASTERY_STEP_LIVES,
  HERO_MAX_AREA_DAMAGE_PCT,
  HERO_MAX_AREA_DAMAGE_UPGRADE_LEVEL,
  HERO_MAX_ATTACK_SPEED,
  HERO_MAX_ATTACK_SPEED_UPGRADE_LEVEL,
  HERO_MAX_BOSS_MASTERY_PCT,
  HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL,
  HERO_MAX_CHAIN_ATTACK_PCT,
  HERO_MAX_CHAIN_ATTACK_UPGRADE_LEVEL,
  HERO_MAX_CRIT_CHANCE_PCT,
  HERO_MAX_CRIT_CHANCE_UPGRADE_LEVEL,
  HERO_MAX_CRIT_DAMAGE_MULT,
  HERO_MAX_CRIT_DAMAGE_UPGRADE_LEVEL,
  HERO_MAX_DOUBLE_STRIKE_CHANCE_PCT,
  HERO_MAX_DOUBLE_STRIKE_UPGRADE_LEVEL,
  HERO_MAX_EXECUTE_DAMAGE_PCT,
  HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL,
  HERO_MAX_GOLD_MASTERY_PCT,
  HERO_MAX_GOLD_MASTERY_UPGRADE_LEVEL,
  HERO_MAX_LIFE_MASTERY_EXTRA_LIVES,
  HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL,
  HERO_UNLIMITED_UPGRADE_SAFETY_CAP,
  resolveHeroCombatAttack,
  rollHeroAttackDamage,
} from './heroAttack';
import { computePlayerAccountLevel } from './playerSystems';
import { createInitialProgressionState } from './progressionSystem';

function createMemoryStorage(initial?: Record<string, string>): WalletStorageLike & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

function makeGhostTappable(state: ReturnType<typeof createInitialState>, ghostIndex = 0) {
  const ghost = state.ghosts[ghostIndex];
  assert.ok(ghost, 'Expected spawned ghost');
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1;
  ghost.age = 0.6;
  const spawn = state.spawnPoints.find((s) => s.id === ghost.spawnId);
  assert.ok(spawn, 'Expected spawn point for ghost');
  const bounds = getGhostVisualBounds(ghost, spawn, state.swampMesh);
  return { ghost, spawn, bounds };
}

test('Scenario 1-2: Hero starts at Attack Power 2 (auto-attack & tap), Crit 0% / fixed 2x, and Level 1 normal ghost starts at 12 HP (2x balance)', () => {
  assert.equal(HERO_BASE_ATTACK_POWER, 2);
  assert.equal(HERO_BASE_CRIT_CHANCE_PCT, 0);
  assert.equal(HERO_BASE_CRIT_DAMAGE_MULT, 2);
  assert.equal(getRegularGhostMaxHp('normal', 1), 12);

  const initialSnap = getHeroAttackSnapshot(0);
  assert.equal(initialSnap.upgradeLevel, 0);
  assert.equal(initialSnap.attackPower, 2);
  assert.equal(initialSnap.nextAttackPower, 3);
  assert.equal(initialSnap.nextUpgradeCost, 10);

  const combatSnap = getHeroCombatStatsSnapshot({
    heroAttackUpgradeLevel: 0,
    heroCritChanceUpgradeLevel: 0,
    heroCritDamageUpgradeLevel: 0,
  });
  assert.equal(combatSnap.attackPower, 2);
  assert.equal(combatSnap.nextAttackPower, 3);
  assert.equal(combatSnap.nextAttackUpgradeCost, 10);
  assert.equal(combatSnap.critChancePct, 0);
  assert.equal(combatSnap.nextCritChancePct, getHeroCritCardChancePct(1));
  assert.equal(combatSnap.nextCritChanceUpgradeCost, 14);
  assert.equal(combatSnap.critDamageMultiplier, 2);
  assert.equal(combatSnap.nextCritDamageMultiplier, 2);
  assert.equal(combatSnap.nextCritDamageUpgradeCost, 14);

  // Separate from player account level
  const acctBefore = computePlayerAccountLevel(0, 0);
  const acctAfter = computePlayerAccountLevel(500, 3);
  assert.equal(acctBefore.level, 0);
  assert.ok(acctAfter.level > 0);
  assert.equal(getHeroAttackPower(0), 2);

  // Ghost species HP progresses smoothly without touching Boss HP or character ordering
  const normalLv1 = getRegularGhostMaxHp('normal', 1);
  const tallLv2 = getRegularGhostMaxHp('tall', 2);
  const fatLv4 = getRegularGhostMaxHp('fat', 4);
  const rareLv15 = getRegularGhostMaxHp('rare', 15, 'rare_special');
  assert.equal(normalLv1, 12);
  assert.ok(tallLv2 > normalLv1);
  assert.ok(fatLv4 > tallLv2);
  assert.ok(rareLv15 > fatLv4);
});

test('Scenario 3-5: Single player tap reduces normal ghost HP by 2 (10->8), partial hit gives 0 score/XP/gold/combo, death occurs strictly once at 0 HP', () => {
  assert.equal(applyHeroDamage(10, 2), 8);
  assert.equal(applyHeroDamage(2, 99), 0);

  const state = createInitialState(1000, 700, 0, 'normal');
  startGame(state, () => 0.9, 1, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  setHeroCombatStats(state, {
    attackPower: 2,
    critChancePct: 5,
    critDamageMultiplier: 2,
  });

  state.isAdminTest = true;
  assert.ok(spawnAdminRegularGhost(state, 'normal', () => 0.9));
  state.isAdminTest = false;

  const target = makeGhostTappable(state);
  assert.equal(target.ghost.maxHp, 12);
  assert.equal(target.ghost.hp, 12);

  // Non-crit roll (rng = 0.9 >= 0.05) -> 5 partial hits: 12->10->8->6->4->2
  for (const expectedHp of [10, 8, 6, 4, 2]) {
    const tap = handlePointerTap(state, target.bounds.cx, target.bounds.hitCy, () => 0.9);
    assert.equal(tap.hit, true);
    assert.equal(tap.partialHit, true);
    assert.equal(tap.damageDealt, 2);
    assert.equal(tap.isCrit, false);
    assert.equal(tap.ghostHp, expectedHp);
    assert.equal(target.ghost.hp, expectedHp);
    assert.equal(target.ghost.caught, false);
    assert.equal(tap.pointsAwarded, 0);
    assert.equal(tap.xpAwarded, 0);
    assert.equal(state.score, 0);
    assert.equal(state.runXp, 0);
    assert.equal(state.runCoins, 0);
    assert.equal(state.streak, 0);
  }

  // 10th tap: 2 -> 0 -> death & rewards awarded strictly once
  const expectedNormalPoints = calculateFinalGhostScore(CHARACTER_REGISTRY.normal.points, 'normal', 1);
  const killTap = handlePointerTap(state, target.bounds.cx, target.bounds.hitCy, () => 0.9);
  assert.equal(killTap.hit, true);
  assert.equal(killTap.partialHit, undefined);
  assert.equal(killTap.damageDealt, 2);
  assert.equal(killTap.ghostHp, 0);
  assert.equal(target.ghost.hp, 0);
  assert.equal(target.ghost.caught, true);
  assert.equal(killTap.pointsAwarded, expectedNormalPoints);
  assert.equal(state.score, expectedNormalPoints);
  assert.equal(state.runXp, expectedNormalPoints);
  assert.equal(state.streak, 1);

  // Tapping dead/caught ghost again deals zero damage & grants zero duplicate rewards
  const scoreAfterKill = state.score;
  const coinsAfterKill = state.runCoins;
  const streakAfterKill = state.streak;
  const extraTap = handlePointerTap(state, target.bounds.cx, target.bounds.hitCy, () => 0.9);
  assert.equal(extraTap.hit, false);
  assert.equal(state.score, scoreAfterKill);
  assert.equal(state.runCoins, coinsAfterKill);
  assert.equal(state.streak, streakAfterKill);
});

test('Scenario 6-8: Hero auto-attack independently damages living ghosts on cadence, never fires at dead ghosts, and player tap NEVER resets or interrupts auto-attack', () => {
  const state = createInitialState(1000, 700, 0, 'normal');
  startGame(state, () => 0.9, 1, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  setHeroCombatStats(state, {
    attackPower: 2,
    critChancePct: 5,
    critDamageMultiplier: 2,
  });

  state.isAdminTest = true;
  assert.ok(spawnAdminRegularGhost(state, 'normal', () => 0.9));
  state.isAdminTest = false;
  const target = makeGhostTappable(state);
  assert.equal(target.ghost.hp, 12);

  // Advance partway through hero auto-attack timer
  stepGame(state, 0.4, () => 0.9);
  const timerBeforePlayerTap = state.heroAutoAttack.timer;
  const boltsBeforePlayerTap = state.heroAutoAttack.bolts.length;

  // Player taps ghost directly: deals 2 damage (12 -> 10), focuses tapped target,
  // AND NEVER resets or interrupts Hero auto-attack timer/bolts
  const playerTap = handlePointerTap(state, target.bounds.cx, target.bounds.hitCy, () => 0.9);
  assert.equal(playerTap.hit, true);
  assert.equal(playerTap.damageDealt, 2);
  assert.equal(target.ghost.hp, 10);
  assert.equal(state.heroAutoAttack.timer, timerBeforePlayerTap);
  assert.equal(state.heroAutoAttack.targetGhostId, target.ghost.id);
  assert.equal(state.selectedTargetGhostId, target.ghost.id);
  assert.equal(state.heroAutoAttack.bolts.length, boltsBeforePlayerTap);

  // Wait for Hero auto-attack to fire and its bolt to land (no player taps!)
  let autoAttackLanded = false;
  let elapsed = 0;
  const maxWait = HERO_AUTO_ATTACK_INTERVAL_SEC + HERO_AUTO_ATTACK_BOLT_DURATION_SEC + 0.5;
  while (elapsed < maxWait && !autoAttackLanded) {
    // Keep target hovering so it doesn't retreat while testing cadence
    target.ghost.age = 0.6;
    target.ghost.lifecycle = 'hovering';
    const ev = stepGame(state, 0.05, () => 0.9);
    elapsed += 0.05;
    if (ev.heroAutoAttack && ev.heroAutoAttack.hit) {
      autoAttackLanded = true;
      assert.equal(ev.heroAutoAttack.damageDealt, 2);
      assert.equal(ev.heroAutoAttack.heroAutoAttack, true);
    }
  }
  assert.equal(autoAttackLanded, true, 'Hero auto-attack must fire and damage ghost independently');
  assert.equal(target.ghost.hp, 8, 'Ghost HP should drop from 10 to 8 via independent hero auto-attack');

  // When ghost is already dead / arena is empty, hero never fires at dead targets
  target.ghost.hp = 0;
  target.ghost.caught = true;
  target.ghost.lifecycle = 'dying';
  state.heroAutoAttack.bolts = [];
  state.heroAutoAttack.timer = HERO_AUTO_ATTACK_INTERVAL_SEC;
  const emptyEv = stepGame(state, 0.1, () => 0.9);
  assert.equal(emptyEv.heroAutoAttack, undefined);
  assert.equal(state.heroAutoAttack.bolts.length, 0);
});

test('Scenario 9-12: Unlimited Attack & Kritik Hasar (fixed 2x, 60*lv/(lv+24)%) cost curves, atomic upgrades, auto+tap parity, and single crit roll', () => {
  // 1) Unlimited Attack Power cost curve (prefix [10, 14, 19, 25] -> x1.12)
  const expectedAttackCosts: Array<[number, number]> = [
    [0, 10],
    [1, 14],
    [2, 19],
    [3, 25],
    [4, 28],
    [5, 31],
  ];
  for (const [lvl, expectedCost] of expectedAttackCosts) {
    assert.equal(getHeroAttackUpgradeCost(lvl), expectedCost);
    assert.equal(getHeroAttackPower(lvl), HERO_BASE_ATTACK_POWER + lvl);
  }
  assert.ok(getHeroAttackUpgradeCost(100) > getHeroAttackUpgradeCost(50));

  // 2) Unlimited Kritik Hasar / Crit Chance asymptotic formula: 60*lv/(lv+24)%, fixed 2x multiplier
  assert.equal(HERO_CRIT_CHANCE_BASE_UPGRADE_COST, 10);
  assert.equal(HERO_MAX_CRIT_CHANCE_PCT, 60);
  assert.equal(HERO_MAX_CRIT_CHANCE_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(getHeroCritChancePct(0), 0);
  assert.ok(Math.abs(getHeroCritChancePct(1) - 60 / 25) < 1e-9);
  assert.equal(getHeroCritChancePct(24), 30);
  assert.ok(getHeroCritChancePct(10000) < 60 && getHeroCritChancePct(10000) > 59);
  assert.equal(getHeroCritChanceUpgradeCost(0), 14);
  assert.equal(getHeroCritChanceUpgradeCost(1), 19);
  assert.equal(getHeroCritChanceUpgradeCost(2), 25);
  assert.equal(getHeroCritChanceUpgradeCost(3), 32);

  // 3) Fixed 2x Crit Damage multiplier (Kritik Hasar card scales crit chance, never capped)
  assert.equal(HERO_CRIT_DAMAGE_BASE_UPGRADE_COST, 14);
  assert.equal(HERO_MAX_CRIT_DAMAGE_MULT, 2);
  assert.equal(HERO_MAX_CRIT_DAMAGE_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(getHeroCritDamageMultiplier(0), 2);
  assert.equal(getHeroCritDamageMultiplier(1), 2);
  assert.equal(getHeroCritDamageMultiplier(20), 2);
  assert.equal(formatCritMultiplierTr(2), '2x');
  assert.equal(formatCritMultiplierTr(2.25), '2,25x');
  assert.equal(formatCritMultiplierTr(2.5), '2,5x');
  assert.equal(formatCritMultiplierTr(4), '4x');
  assert.equal(getHeroCritDamageUpgradeCost(0), 14);
  assert.equal(getHeroCritDamageUpgradeCost(1), 19);
  assert.equal(getHeroCritDamageUpgradeCost(2), 25);
  assert.equal(getHeroCritDamageUpgradeCost(3), 32);
  assert.ok(getHeroCritDamageUpgradeCost(50) > getHeroCritDamageUpgradeCost(20));

  // 4) Single-roll critical damage helper uses fixed 2x multiplier
  const normalRoll = rollHeroAttackDamage(
    { attackPower: 3, critChancePct: 20, critDamageMultiplier: 2 },
    () => 0.5
  );
  assert.equal(normalRoll.isCrit, false);
  assert.equal(normalRoll.damage, 3);
  const critRoll = rollHeroAttackDamage(
    { attackPower: 3, critChancePct: 20, critDamageMultiplier: 2 },
    () => 0.05
  );
  assert.equal(critRoll.isCrit, true);
  assert.equal(critRoll.damage, 6);

  // 5) Upgrading Attack Power boosts BOTH player tap AND hero auto-attack equally, and 2x crits apply to both
  const state = createInitialState(1000, 700, 0, 'normal');
  startGame(state, () => 0.5, 1, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  setHeroCombatStats(state, {
    attackPower: 3, // upgraded +1 from base 2
    critChancePct: 50,
    critDamageMultiplier: 2,
  });
  assert.equal(getHudSnapshot(state).heroAttackPower, 3);
  assert.equal(getHudSnapshot(state).heroCritChancePct, 50);
  assert.equal(getHudSnapshot(state).heroCritDamageMultiplier, 2);

  state.isAdminTest = true;
  assert.ok(spawnAdminRegularGhost(state, 'fat', () => 0.9));
  state.isAdminTest = false;
  const fat = makeGhostTappable(state);
  fat.ghost.maxHp = 40;
  fat.ghost.hp = 40;

  // Player tap non-crit -> 3 damage (40 -> 37)
  const tapNonCrit = handlePointerTap(state, fat.bounds.cx, fat.bounds.hitCy, () => 0.9);
  assert.equal(tapNonCrit.damageDealt, 3);
  assert.equal(tapNonCrit.isCrit, false);
  assert.equal(fat.ghost.hp, 37);

  // Hero auto-attack non-crit -> 3 damage (37 -> 34)
  const autoNonCrit = handlePointerTap(state, fat.bounds.cx, fat.bounds.hitCy, () => 0.9, {
    source: 'hero_auto',
    targetGhostId: fat.ghost.id,
  });
  assert.equal(autoNonCrit.damageDealt, 3);
  assert.equal(autoNonCrit.isCrit, false);
  assert.equal(fat.ghost.hp, 34);

  // Player tap crit (rng 0.1 < 0.5) -> fixed 2x = 6 damage (34 -> 28)
  const tapCrit = handlePointerTap(state, fat.bounds.cx, fat.bounds.hitCy, () => 0.1);
  assert.equal(tapCrit.damageDealt, 6);
  assert.equal(tapCrit.isCrit, true);
  assert.equal(fat.ghost.hp, 28);

  // Hero auto-attack crit (rng 0.1 < 0.5) -> fixed 2x = 6 damage (28 -> 22)
  const autoCrit = handlePointerTap(state, fat.bounds.cx, fat.bounds.hitCy, () => 0.1, {
    source: 'hero_auto',
    targetGhostId: fat.ghost.id,
  });
  assert.equal(autoCrit.damageDealt, 6);
  assert.equal(autoCrit.isCrit, true);
  assert.equal(fat.ghost.hp, 22);
});

test('Scenario 13-16: Shared gold wallet upgrades unlimited Hero stats atomically, enforces insufficient gold, persists across reload & difficulty switches, and preserves legacy saves', () => {
  const storage = createMemoryStorage();
  let wallet = createInitialGoldWallet(50, 'normal');
  saveGoldWallet(wallet, storage);

  // Admin Test Mode strictly blocks real-gold spending on all 3 upgrades
  assert.equal(purchaseHeroAttackUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');
  assert.equal(purchaseHeroCritChanceUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');
  assert.equal(purchaseHeroCritDamageUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');

  // Buy Attack (+1 -> 3, -10g -> 40)
  const atk1 = purchaseHeroAttackUpgrade(wallet, { storage, timestampMs: 1000 });
  assert.equal(atk1.ok, true);
  assert.equal(atk1.spentGold, 10);
  assert.equal(atk1.nextAttackPower, 3);
  assert.equal(atk1.wallet.balance, 40);
  wallet = atk1.wallet;

  // Duplicate attack upgrade key rejected
  const dupAtk = purchaseHeroAttackUpgrade(wallet, {
    idempotencyKey: buildHeroAttackUpgradeKey(1),
    storage,
    timestampMs: 1001,
  });
  assert.equal(dupAtk.ok, false);
  assert.equal(dupAtk.code, 'DUPLICATE_KEY');

  // Buy Crit Chance (0% -> 60/25%, -14g -> 26)
  const cc1 = purchaseHeroCritChanceUpgrade(wallet, { storage, timestampMs: 1002 });
  assert.equal(cc1.ok, true);
  assert.equal(cc1.spentGold, 14);
  assert.ok(Math.abs(cc1.nextCritChancePct - getHeroCritCardChancePct(1)) < 1e-9);
  assert.equal(cc1.wallet.balance, 26);
  wallet = cc1.wallet;

  // Buy Kritik Hasar card (lv 0 -> 1, fixed 2x mult, -14g -> 12)
  const cd1 = purchaseHeroCritDamageUpgrade(wallet, { storage, timestampMs: 1003 });
  assert.equal(cd1.ok, true);
  assert.equal(cd1.spentGold, 14);
  assert.equal(cd1.nextCritDamageMultiplier, 2);
  assert.equal(cd1.wallet.balance, 12);
  wallet = cd1.wallet;

  // Next Crit Chance costs 19 -> rejected (12 < 19)
  const ccLow = purchaseHeroCritChanceUpgrade(wallet, { storage, timestampMs: 1004 });
  assert.equal(ccLow.ok, false);
  assert.equal(ccLow.code, 'INSUFFICIENT_GOLD');
  assert.equal(ccLow.wallet.balance, 12);

  // Unlimited upgrades allow upgrading past legacy caps (e.g. lv 50 -> 51)
  const highWallet = {
    ...wallet,
    balance: 999_999_999,
    heroCritChanceUpgradeLevel: 50,
    heroCritDamageUpgradeLevel: 50,
  };
  assert.equal(purchaseHeroCritChanceUpgrade(highWallet, { storage }).ok, true);
  assert.equal(purchaseHeroCritDamageUpgrade(highWallet, { storage }).ok, true);

  // Persists across reload AND across all difficulty switches
  saveGoldWallet(wallet, storage);
  const reloaded = loadGoldWallet(0, storage, 'normal');
  assert.equal(reloaded.balance, 12);
  assert.equal(getWalletHeroAttackUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroAttackPower(reloaded), 3);
  assert.equal(getWalletHeroCritChanceUpgradeLevel(reloaded), 1);
  assert.ok(Math.abs(getWalletHeroCritChancePct(reloaded) - getHeroCritCardChancePct(1)) < 1e-9);
  assert.equal(getWalletHeroCritDamageUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroCritDamageMultiplier(reloaded), 2);

  let switched = reloaded;
  for (const diff of DIFFICULTY_ORDER) {
    switched = switchGoldWalletDifficulty(switched, diff, { storage });
    assert.equal(getWalletHeroAttackPower(switched), 3);
    assert.ok(Math.abs(getWalletHeroCritChancePct(switched) - getHeroCritCardChancePct(1)) < 1e-9);
    assert.equal(getWalletHeroCritDamageMultiplier(switched), 2);
    assert.equal(switched.balance, 12);
  }

  // Persistence failure rolls back atomically
  const failingStorage: WalletStorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  const failedPersist = purchaseHeroCritChanceUpgrade(createInitialGoldWallet(500, 'normal'), {
    storage: failingStorage,
  });
  assert.equal(failedPersist.ok, false);
  assert.equal(failedPersist.code, 'PERSISTENCE_FAILED');
  assert.equal(failedPersist.wallet.balance, 500);
  assert.equal(getWalletHeroCritChancePct(failedPersist.wallet), 0);

  // Legacy save without crit or attack fields loads safely with defaults and intact data
  const legacyRaw = {
    version: 1,
    balance: 275,
    totalEarned: 400,
    totalSpent: 125,
    ownedItemIds: ['effect_swamp_spark'],
    equippedEffectId: 'effect_swamp_spark',
    helperLevels: {},
    equippedHelperId: null,
    equippedAccessories: {},
    history: [],
    claimedRewardKeys: ['legacy_key_1'],
    rewardedLevelStars: { 'normal:1': 3 },
    dailyLogin: { lastClaimDate: '2026-01-01', streakDay: 2, totalClaims: 2 },
  };
  const legacyStorage = createMemoryStorage({
    [GOLD_WALLET_STORAGE_KEY]: JSON.stringify(legacyRaw),
  });
  const normalized = normalizeGoldWallet(legacyRaw, 'normal');
  assert.equal(normalized.heroAttackUpgradeLevel, 0);
  assert.equal(normalized.heroCritChanceUpgradeLevel, 0);
  assert.equal(normalized.heroCritDamageUpgradeLevel, 0);
  assert.equal(getWalletHeroAttackPower(normalized), 2);
  assert.equal(getWalletHeroCritChancePct(normalized), 0);
  assert.equal(getWalletHeroCritDamageMultiplier(normalized), 2);

  const loadedLegacy = loadGoldWallet(0, legacyStorage, 'normal');
  assert.equal(loadedLegacy.balance, 275);
  assert.equal(loadedLegacy.rewardedLevelStars['normal:1'], 3);
  assert.deepEqual(loadedLegacy.ownedItemIds, ['effect_swamp_spark']);
});

test('Admin Sandbox free Hero upgrades stay isolated from real wallet', () => {
  const realWallet = createInitialGoldWallet(150, 'normal');
  const bundle = createAdminSandboxBundle({
    goldWallet: realWallet,
    crystalWallet: createInitialSwampCrystalWallet(),
    permanentExtraLife: createInitialPermanentExtraLifeState(),
    progression: createInitialProgressionState(),
  });

  const r1 = adminSandboxGrantFreePurchase(bundle, { kind: 'hero_attack_upgrade' }, true);
  assert.equal(r1.ok, true);
  assert.equal(getWalletHeroAttackPower(r1.bundle.goldWallet), 3);

  const r2 = adminSandboxGrantFreePurchase(r1.bundle, { kind: 'hero_crit_chance_upgrade' }, true);
  assert.equal(r2.ok, true);
  assert.ok(
    Math.abs(getWalletHeroCritChancePct(r2.bundle.goldWallet) - getHeroCritCardChancePct(1)) < 1e-9
  );

  const r3 = adminSandboxGrantFreePurchase(r2.bundle, { kind: 'hero_crit_damage_upgrade' }, true);
  assert.equal(r3.ok, true);
  assert.equal(getWalletHeroCritDamageUpgradeLevel(r3.bundle.goldWallet), 1);
  assert.equal(getWalletHeroCritDamageMultiplier(r3.bundle.goldWallet), 2);

  // Real wallet remains untouched
  assert.equal(getWalletHeroAttackPower(realWallet), 2);
  assert.equal(getWalletHeroCritChancePct(realWallet), 0);
  assert.equal(getWalletHeroCritDamageMultiplier(realWallet), 2);
  assert.equal(realWallet.balance, 150);
});

test('Scenario 17-18: Boss HP follows Clicker RPG scaling, damaged by BOTH auto-attack and player tap, clamped at 0', () => {
  assert.equal(BOSS_BASE_HP_OFFSET, 40);
  assert.equal(BOSS_HP_PER_TIER, 10);

  const expectedBosses: Array<{ level: number; hp: number; kind?: string; reward: number }> = [
    { level: 10, hp: 966, kind: 'rare', reward: 150 },
    { level: 20, hp: 2538, kind: 'giant', reward: 300 },
    { level: 30, hp: getBossMaxHp(30, 'normal'), kind: 'angry_boss', reward: 450 },
    { level: 40, hp: getBossMaxHp(40, 'normal'), kind: 'poison_balloon', reward: 600 },
    { level: 50, hp: getBossMaxHp(50, 'normal'), kind: 'swamp_monster', reward: 750 },
    { level: 60, hp: getBossMaxHp(60, 'normal'), reward: 900 },
    { level: 70, hp: getBossMaxHp(70, 'normal'), reward: 1050 },
    { level: 80, hp: getBossMaxHp(80, 'normal'), reward: 1200 },
    { level: 90, hp: getBossMaxHp(90, 'normal'), reward: 1350 },
    { level: 100, hp: getBossMaxHp(100, 'normal'), reward: 1500 },
  ];
  for (const row of expectedBosses) {
    assert.equal(isBossLevel(row.level), true);
    assert.equal(getBossMaxHp(row.level, 'normal'), row.hp);
    const cfg = getBossConfig(row.level, 'normal');
    assert.equal(cfg.maxHp, row.hp);
    assert.equal(cfg.baseRewardPoints, row.reward);
    if (row.kind) assert.equal(cfg.kind, row.kind);
  }

  const state = createInitialState(1000, 700, 0, 'normal');
  startGame(state, () => 0.9, 10, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  spawnBossForLevel(state, () => 0.9);
  const bossEntry = makeGhostTappable(state);
  assert.equal(bossEntry.ghost.boss?.maxHp, 966);

  // Starting attack power 2: player tap 966 -> 964
  setHeroAttackPower(state, 2);
  const hit1 = handlePointerTap(state, bossEntry.bounds.cx, bossEntry.bounds.hitCy, () => 0.9);
  assert.equal(hit1.bossHit, true);
  assert.equal(hit1.bossHp, 964);

  // Hero auto-attack on Boss: 964 -> 962
  const hitAuto = handlePointerTap(state, bossEntry.bounds.cx, bossEntry.bounds.hitCy, () => 0.9, {
    source: 'hero_auto',
    targetGhostId: bossEntry.ghost.id,
  });
  assert.equal(hitAuto.bossHit, true);
  assert.equal(hitAuto.bossHp, 962);

  // Crit tap (attack 5, fixed crit 2x -> 10 damage): 962 -> 952
  setHeroCombatStats(state, { attackPower: 5, critChancePct: 50, critDamageMultiplier: 2 });
  const hitCrit = handlePointerTap(state, bossEntry.bounds.cx, bossEntry.bounds.hitCy, () => 0.1);
  assert.equal(hitCrit.bossHit, true);
  assert.equal(hitCrit.isCrit, true);
  assert.equal(hitCrit.damageDealt, 10);
  assert.equal(hitCrit.bossHp, 952);

  // Clamp to 0 & trigger defeat cleanly
  bossEntry.ghost.boss!.hp = 3;
  bossEntry.ghost.hp = 3;
  const killHit = handlePointerTap(state, bossEntry.bounds.cx, bossEntry.bounds.hitCy, () => 0.9);
  assert.equal(killHit.bossHit, true);
  assert.equal(killHit.bossDefeated, true);
  assert.equal(killHit.bossHp, 0);
  assert.equal(bossEntry.ghost.boss!.hp, 0);
  assert.ok(state.bossDefeatInfo);
});

test('Scenario 19-21: Permanent 4-column InGameHeroUpgradeBar, right-edge vertical 5-item InGameAbilityStrip & ProgressionHubModal share single source of truth, stop canvas propagation, and never pause gameplay', () => {
  const barSource = readFileSync(resolve('src/components/InGameHeroUpgradeBar.tsx'), 'utf8');
  const hudSource = readFileSync(resolve('src/components/GameHud.tsx'), 'utf8');
  const canvasSource = readFileSync(resolve('src/components/SwampCanvas.tsx'), 'utf8');
  const modalSource = readFileSync(resolve('src/components/ProgressionHubModal.tsx'), 'utf8');
  const appSource = readFileSync(resolve('src/App.tsx'), 'utf8');

  // Permanent 4x2 fixed grid structure (zero collapsible drawer/toggle) & upgrade cards
  assert.match(barSource, /aria-label="Kahraman Gelişimi"/);
  assert.match(barSource, /Saldırı Gücü/);
  assert.match(barSource, /Kritik Hasar/);
  assert.match(barSource, /data-testid="ingame-hero-upgrade-bar"/);
  assert.match(barSource, /grid-cols-4/);
  assert.doesNotMatch(barSource, /ingame-hero-upgrade-toggle/);
  assert.match(barSource, /stopPropagation/);
  assert.doesNotMatch(barSource, /onPause/);

  // 4-zone non-overlapping layout in App + right-edge vertical 5-item strip in GameHud + absolute SwampCanvas
  assert.match(appSource, /data-testid="swamp-playfield-zone"/);
  assert.match(appSource, /data-testid="ingame-bottom-dock"/);
  assert.match(appSource, /<InGameAbilityStrip/);
  assert.match(appSource, /<InGameHeroUpgradeBar/);
  assert.match(hudSource, /export const InGameAbilityStrip/);
  assert.match(hudSource, /data-testid="hud-ability-strip"/);
  assert.match(hudSource, /data-testid="hud-ability-bar"/);
  assert.match(hudSource, /data-testid="hud-crystals"/);
  assert.match(hudSource, /data-testid="hud-add-crystals-btn"/);
  assert.match(canvasSource, /data-testid="swamp-arena"\s+className="absolute inset-0/);

  // App wires combat stats to SwampCanvas and InGameHeroUpgradeBar
  assert.match(appSource, /getHeroCombatStatsSnapshot/);
  assert.match(appSource, /heroCritChancePct=\{heroCombatStats\.critChancePct\}/);
  assert.match(appSource, /heroCritDamageMultiplier=\{heroCombatStats\.critDamageMultiplier\}/);
  assert.match(appSource, /onUpgradeHeroCritDamage=\{handleUpgradeHeroCritDamage\}/);

  // Stage 2 Kahraman tab remains intact in ProgressionHubModal
  assert.match(
    modalSource,
    /export type ProgressionHubTab = 'collection' \| 'quests' \| 'achievements' \| 'chests' \| 'hero';/
  );
  assert.match(modalSource, /data-testid="progression-panel-hero"/);
  assert.match(modalSource, /getHeroAttackUpgradeCost/);
  assert.match(modalSource, /onUpgradeHeroAttackPower/);
});

test('Stage 4 Scenarios 1-9 & 10-16: Unlimited Double Strike (30*lv/(lv+18)%, prefix [18,24,32] x1.13) and legacy Boss Mastery (0% -> +5% -> max 50%, base 750 x1.6) schedules', () => {
  // Double Strike unlimited constants & asymptotic progression table
  assert.equal(HERO_BASE_DOUBLE_STRIKE_CHANCE_PCT, 0);
  assert.equal(HERO_DOUBLE_STRIKE_STEP_PCT, 2);
  assert.equal(HERO_MAX_DOUBLE_STRIKE_CHANCE_PCT, 30);
  assert.equal(HERO_MAX_DOUBLE_STRIKE_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(HERO_DOUBLE_STRIKE_BASE_UPGRADE_COST, 18);

  assert.equal(getHeroDoubleStrikeChancePct(0), 0);
  assert.ok(Math.abs(getHeroDoubleStrikeChancePct(1) - 30 / 19) < 1e-9);
  assert.equal(getHeroDoubleStrikeChancePct(18), 15);
  assert.ok(getHeroDoubleStrikeChancePct(10000) < 30 && getHeroDoubleStrikeChancePct(10000) > 29.9);

  assert.equal(getHeroDoubleStrikeUpgradeCost(0), 18);
  assert.equal(getHeroDoubleStrikeUpgradeCost(1), 24);
  assert.equal(getHeroDoubleStrikeUpgradeCost(2), 32);
  assert.equal(getHeroDoubleStrikeUpgradeCost(3), 36);
  assert.ok(getHeroDoubleStrikeUpgradeCost(50) > getHeroDoubleStrikeUpgradeCost(20));

  // Legacy Boss Mastery constants & progression table (retained for save compat)
  assert.equal(HERO_BASE_BOSS_MASTERY_PCT, 0);
  assert.equal(HERO_BOSS_MASTERY_STEP_PCT, 5);
  assert.equal(HERO_MAX_BOSS_MASTERY_PCT, 50);
  assert.equal(HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL, 10);
  assert.equal(HERO_BOSS_MASTERY_BASE_UPGRADE_COST, 750);

  const expectedBossMasteryValues: Array<[number, number]> = [
    [0, 0],
    [1, 5],
    [2, 10],
    [3, 15],
    [4, 20],
    [5, 25],
    [10, 50],
    [99, 50],
  ];
  for (const [lvl, pct] of expectedBossMasteryValues) {
    assert.equal(getHeroBossMasteryPct(lvl), pct);
  }

  const expectedBossMasteryCosts: Array<[number, number | null]> = [
    [0, 750],
    [1, 1200],
    [2, 1920],
    [3, 3072],
    [4, 4915],
    [10, null],
    [20, null],
  ];
  for (const [lvl, cost] of expectedBossMasteryCosts) {
    assert.equal(getHeroBossMasteryUpgradeCost(lvl), cost);
  }

  // Combat stats snapshot starts at 0% for both and exposes exact next values/costs
  const snap0 = getHeroCombatStatsSnapshot({
    heroAttackUpgradeLevel: 0,
    heroCritChanceUpgradeLevel: 0,
    heroCritDamageUpgradeLevel: 0,
    heroDoubleStrikeUpgradeLevel: 0,
    heroBossMasteryUpgradeLevel: 0,
  });
  assert.equal(snap0.doubleStrikeChancePct, 0);
  assert.ok(Math.abs(snap0.nextDoubleStrikeChancePct - getHeroDoubleStrikeChancePct(1)) < 1e-9);
  assert.equal(snap0.nextDoubleStrikeUpgradeCost, 18);
  assert.equal(snap0.isDoubleStrikeMaxed, false);
  assert.equal(snap0.bossMasteryPct, 0);
  assert.equal(snap0.nextBossMasteryPct, 5);
  assert.equal(snap0.nextBossMasteryUpgradeCost, 750);
  assert.equal(snap0.isBossMasteryMaxed, false);

  // Unlimited Double Strike never marks maxed; legacy Boss Mastery caps at level 10
  const snapHigh = getHeroCombatStatsSnapshot({
    heroDoubleStrikeUpgradeLevel: 15,
    heroBossMasteryUpgradeLevel: 10,
  });
  assert.equal(snapHigh.isDoubleStrikeMaxed, false);
  assert.ok(snapHigh.nextDoubleStrikeUpgradeCost > 40);
  assert.equal(snapHigh.bossMasteryPct, 50);
  assert.equal(snapHigh.nextBossMasteryPct, null);
  assert.equal(snapHigh.nextBossMasteryUpgradeCost, null);
  assert.equal(snapHigh.isBossMasteryMaxed, true);
});

test('Stage 4 Scenarios 5-9 & 14-19: Non-recursive Clicker RPG combat pipeline (fixed 2x Crit, secondary Double Strike 20%, solo whiff, auto-attack + tap parity)', () => {
  const scriptedRng = (values: number[]) => {
    let idx = 0;
    return () => {
      const val = values[Math.min(idx, values.length - 1)];
      idx += 1;
      return val;
    };
  };

  // Clicker RPG resolver: Attack 10 + Crit (fixed 2x -> 20 primary), Double Strike -> 20% primary (4) to 2nd ghost
  const resolved = resolveHeroCombatAttack(
    {
      attackPower: 10,
      critChancePct: 50,
      doubleStrikeChancePct: 30,
      chainAttackChancePct: 35,
      areaDamagePct: 50,
    },
    scriptedRng([0.05, 0.05, 0.05])
  );
  assert.equal(resolved.isCrit, true);
  assert.equal(resolved.primaryDamage, 20);
  assert.equal(resolved.doubleStrikeTriggered, true);
  assert.equal(resolved.doubleStrikeDamage, 6); // 30% of 20
  assert.equal(resolved.chainTriggered, true);
  assert.equal(resolved.chainDamage, 10);
  assert.equal(resolved.areaDamage, 10);

  // rollHeroAttackDamage delegates cleanly: primaryDamage uses fixed 2x crit, legacy bossMasteryMultiplier = 1
  const critAndDs = rollHeroAttackDamage(
    {
      attackPower: 10,
      critChancePct: 50,
      critDamageMultiplier: 2,
      doubleStrikeChancePct: 30,
      bossMasteryPct: 20,
      isBoss: true,
    },
    scriptedRng([0.05, 0.05])
  );
  assert.equal(critAndDs.isCrit, true);
  assert.equal(critAndDs.isDoubleStrike, true);
  assert.equal(critAndDs.damage, 20);
  assert.equal(critAndDs.bossMasteryMultiplier, 1);

  // Strict roll independence:
  // 1) Double Strike ONLY (crit rng=0.99 >= 0.50, ds rng=0.01 < 0.30) -> primary = 10, isDoubleStrike = true
  const dsOnly = rollHeroAttackDamage(
    {
      attackPower: 10,
      critChancePct: 50,
      critDamageMultiplier: 2,
      doubleStrikeChancePct: 30,
    },
    scriptedRng([0.99, 0.01])
  );
  assert.equal(dsOnly.isCrit, false);
  assert.equal(dsOnly.isDoubleStrike, true);
  assert.equal(dsOnly.damage, 10);

  // 2) Crit ONLY (crit rng=0.01 < 0.50, ds rng=0.99 >= 0.30) -> primary = 20, isDoubleStrike = false
  const critOnly = rollHeroAttackDamage(
    {
      attackPower: 10,
      critChancePct: 50,
      critDamageMultiplier: 2,
      doubleStrikeChancePct: 30,
    },
    scriptedRng([0.01, 0.99])
  );
  assert.equal(critOnly.isCrit, true);
  assert.equal(critOnly.isDoubleStrike, false);
  assert.equal(critOnly.damage, 20);

  // 3) Neither Crit nor Double Strike -> plain primary damage = 10
  const plain = rollHeroAttackDamage(
    {
      attackPower: 10,
      critChancePct: 50,
      critDamageMultiplier: 2,
      doubleStrikeChancePct: 30,
    },
    scriptedRng([0.99, 0.99])
  );
  assert.equal(plain.isCrit, false);
  assert.equal(plain.isDoubleStrike, false);
  assert.equal(plain.damage, 10);

  // Engine integration on REGULAR ghosts: Double Strike hits 2nd living ghost for 20% primary damage (and whiffs solo!)
  const regularState = createInitialState(1000, 700, 0, 'normal');
  startGame(regularState, () => 0.9, 1, 'normal');
  regularState.levelPrepTimer = 0;
  regularState.ghosts = [];
  regularState.spawnPoints = [];
  setHeroCombatStats(regularState, {
    attackPower: 10,
    critChancePct: 0,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 30,
  });
  assert.equal(getHudSnapshot(regularState).heroDoubleStrikeChancePct, 30);

  regularState.isAdminTest = true;
  assert.ok(spawnAdminRegularGhost(regularState, 'fat', () => 0.9, { nx: 0.3 }));
  assert.ok(spawnAdminRegularGhost(regularState, 'fat', () => 0.9, { nx: 0.7 }));
  regularState.isAdminTest = false;
  const targetA = makeGhostTappable(regularState, 0);
  const targetB = makeGhostTappable(regularState, 1);
  targetA.ghost.maxHp = 100;
  targetA.ghost.hp = 100;
  targetB.ghost.maxHp = 100;
  targetB.ghost.hp = 100;

  // Player tap on targetA with Double Strike proc -> targetA takes 10 (100->90), targetB takes 30% = 3 (100->97)
  const regTapDs = handlePointerTap(
    regularState,
    targetA.bounds.cx,
    targetA.bounds.hitCy,
    scriptedRng([0.05, 0.05])
  );
  assert.equal(regTapDs.hit, true);
  assert.equal(regTapDs.partialHit, true);
  assert.equal(regTapDs.isDoubleStrike, true);
  assert.equal(regTapDs.damageDealt, 10);
  assert.equal(targetA.ghost.hp, 90);
  assert.equal(targetB.ghost.hp, 97);
  assert.equal(regularState.score, 0);
  assert.equal(regularState.runCoins, 0);

  // Hero auto-attack on targetA with Double Strike proc -> exact parity: targetA 90->80, targetB 97->94
  const regAutoDs = handlePointerTap(
    regularState,
    targetA.bounds.cx,
    targetA.bounds.hitCy,
    scriptedRng([0.05, 0.05]),
    { source: 'hero_auto', targetGhostId: targetA.ghost.id }
  );
  assert.equal(regAutoDs.hit, true);
  assert.equal(regAutoDs.isDoubleStrike, true);
  assert.equal(regAutoDs.damageDealt, 10);
  assert.equal(targetA.ghost.hp, 80);
  assert.equal(targetB.ghost.hp, 94);

  // Engine integration on BOSS: player tap & hero auto-attack deal identical primary & 2x crit damage, clamped at 0
  const bossState = createInitialState(1000, 700, 0, 'normal');
  startGame(bossState, () => 0.9, 10, 'normal');
  bossState.levelPrepTimer = 0;
  bossState.ghosts = [];
  bossState.spawnPoints = [];
  spawnBossForLevel(bossState, () => 0.9);
  const bossTarget = makeGhostTappable(bossState);
  bossTarget.ghost.boss!.maxHp = 200;
  bossTarget.ghost.boss!.hp = 200;
  bossTarget.ghost.maxHp = 200;
  bossTarget.ghost.hp = 200;

  setHeroCombatStats(bossState, {
    attackPower: 10,
    critChancePct: 50,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 30,
  });

  // 1) Player tap plain hit on Boss -> 10 (200 -> 190); solo Double Strike whiffs cleanly
  const bossTapPlain = handlePointerTap(
    bossState,
    bossTarget.bounds.cx,
    bossTarget.bounds.hitCy,
    scriptedRng([0.95, 0.05])
  );
  assert.equal(bossTapPlain.bossHit, true);
  assert.equal(bossTapPlain.isCrit, false);
  assert.equal(bossTapPlain.damageDealt, 10);
  assert.equal(bossTapPlain.bossHp, 190);

  // 2) Hero auto-attack plain hit on Boss -> 10 (190 -> 180)
  const bossAutoPlain = handlePointerTap(
    bossState,
    bossTarget.bounds.cx,
    bossTarget.bounds.hitCy,
    scriptedRng([0.95, 0.95]),
    { source: 'hero_auto', targetGhostId: bossTarget.ghost.id }
  );
  assert.equal(bossAutoPlain.bossHit, true);
  assert.equal(bossAutoPlain.damageDealt, 10);
  assert.equal(bossAutoPlain.bossHp, 180);

  // 3) Player tap Crit on Boss -> 10 * 2 = 20 (180 -> 160)
  const bossTapCrit = handlePointerTap(
    bossState,
    bossTarget.bounds.cx,
    bossTarget.bounds.hitCy,
    scriptedRng([0.05, 0.95])
  );
  assert.equal(bossTapCrit.bossHit, true);
  assert.equal(bossTapCrit.isCrit, true);
  assert.equal(bossTapCrit.damageDealt, 20);
  assert.equal(bossTapCrit.bossHp, 160);

  // 4) Hero auto-attack Crit on Boss -> 20 (160 -> 140)
  const bossAutoCrit = handlePointerTap(
    bossState,
    bossTarget.bounds.cx,
    bossTarget.bounds.hitCy,
    scriptedRng([0.05, 0.95]),
    { source: 'hero_auto', targetGhostId: bossTarget.ghost.id }
  );
  assert.equal(bossAutoCrit.bossHit, true);
  assert.equal(bossAutoCrit.isCrit, true);
  assert.equal(bossAutoCrit.damageDealt, 20);
  assert.equal(bossAutoCrit.bossHp, 140);

  // 5) Overkill clamps cleanly at 0 (never negative) and triggers Boss defeat once
  bossTarget.ghost.boss!.hp = 10;
  bossTarget.ghost.hp = 10;
  const bossKill = handlePointerTap(
    bossState,
    bossTarget.bounds.cx,
    bossTarget.bounds.hitCy,
    scriptedRng([0.05, 0.05])
  );
  assert.equal(bossKill.bossHit, true);
  assert.equal(bossKill.bossDefeated, true);
  assert.equal(bossKill.bossHp, 0);
  assert.equal(bossTarget.ghost.boss!.hp, 0);
});

test('Stage 4 Scenarios 20-26: Atomic independent gold purchases, unlimited Double Strike + legacy Boss Mastery cap, reload & multi-difficulty persistence, legacy compatibility, and Admin Sandbox isolation', () => {
  const storage = createMemoryStorage();
  let wallet = createInitialGoldWallet(810, 'normal');
  saveGoldWallet(wallet, storage);

  // Admin Test Mode blocks real-gold spend on both upgrades
  assert.equal(
    purchaseHeroDoubleStrikeUpgrade(wallet, { isAdminTest: true, storage }).code,
    'ADMIN_TEST_BLOCKED'
  );
  assert.equal(
    purchaseHeroBossMasteryUpgrade(wallet, { isAdminTest: true, storage }).code,
    'ADMIN_TEST_BLOCKED'
  );

  // Buy Double Strike (lv 0 -> 1, -18g -> 792g) — Boss Mastery remains 0%
  const ds1 = purchaseHeroDoubleStrikeUpgrade(wallet, { storage, timestampMs: 2000 });
  assert.equal(ds1.ok, true);
  assert.equal(ds1.spentGold, 18);
  assert.equal(ds1.nextUpgradeLevel, 1);
  assert.ok(Math.abs(ds1.nextDoubleStrikeChancePct - getHeroDoubleStrikeChancePct(1)) < 1e-9);
  assert.equal(ds1.wallet.balance, 792);
  assert.equal(getWalletHeroBossMasteryUpgradeLevel(ds1.wallet), 0);
  assert.equal(getWalletHeroBossMasteryPct(ds1.wallet), 0);
  wallet = ds1.wallet;

  // Duplicate key rejected cleanly
  const dupDs = purchaseHeroDoubleStrikeUpgrade(wallet, {
    idempotencyKey: buildHeroDoubleStrikeUpgradeKey(1),
    storage,
    timestampMs: 2001,
  });
  assert.equal(dupDs.ok, false);
  assert.equal(dupDs.code, 'DUPLICATE_KEY');

  // Buy legacy Boss Mastery (0% -> 5%, -750g -> 42g) — Double Strike remains lv 1
  const bm1 = purchaseHeroBossMasteryUpgrade(wallet, { storage, timestampMs: 2002 });
  assert.equal(bm1.ok, true);
  assert.equal(bm1.spentGold, 750);
  assert.equal(bm1.nextUpgradeLevel, 1);
  assert.equal(bm1.nextBossMasteryPct, 5);
  assert.equal(bm1.wallet.balance, 42);
  assert.equal(getWalletHeroDoubleStrikeUpgradeLevel(bm1.wallet), 1);
  wallet = bm1.wallet;

  // Duplicate Boss Mastery key rejected
  const dupBm = purchaseHeroBossMasteryUpgrade(wallet, {
    idempotencyKey: buildHeroBossMasteryUpgradeKey(1),
    storage,
    timestampMs: 2003,
  });
  assert.equal(dupBm.ok, false);
  assert.equal(dupBm.code, 'DUPLICATE_KEY');

  // Next Double Strike costs 24 -> succeeds (42 -> 18)
  const ds2 = purchaseHeroDoubleStrikeUpgrade(wallet, { storage, timestampMs: 2004 });
  assert.equal(ds2.ok, true);
  assert.equal(ds2.spentGold, 24);
  assert.ok(Math.abs(ds2.nextDoubleStrikeChancePct - getHeroDoubleStrikeChancePct(2)) < 1e-9);
  assert.equal(ds2.wallet.balance, 18);
  wallet = ds2.wallet;

  // Insufficient gold for next Double Strike (32) and next Boss Mastery (1200) -> rejected cleanly
  const dsLow = purchaseHeroDoubleStrikeUpgrade(wallet, { storage, timestampMs: 2005 });
  assert.equal(dsLow.ok, false);
  assert.equal(dsLow.code, 'INSUFFICIENT_GOLD');
  assert.equal(dsLow.wallet.balance, 18);

  const bmLow = purchaseHeroBossMasteryUpgrade(wallet, { storage, timestampMs: 2006 });
  assert.equal(bmLow.ok, false);
  assert.equal(bmLow.code, 'INSUFFICIENT_GOLD');
  assert.equal(bmLow.wallet.balance, 18);

  // Double Strike is unlimited (lv 15 -> 16 succeeds), while legacy Boss Mastery stays capped at lv 10
  const highWallet = {
    ...wallet,
    balance: 999_999_999,
    heroDoubleStrikeUpgradeLevel: 15,
    heroBossMasteryUpgradeLevel: HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL,
  };
  assert.equal(purchaseHeroDoubleStrikeUpgrade(highWallet, { storage }).ok, true);
  assert.equal(
    purchaseHeroBossMasteryUpgrade(highWallet, { storage }).code,
    'MAX_LEVEL_REACHED'
  );

  // Reload persistence
  saveGoldWallet(wallet, storage);
  const reloaded = loadGoldWallet(0, storage, 'normal');
  assert.equal(reloaded.balance, 18);
  assert.equal(getWalletHeroDoubleStrikeUpgradeLevel(reloaded), 2);
  assert.ok(Math.abs(getWalletHeroDoubleStrikeChancePct(reloaded) - getHeroDoubleStrikeChancePct(2)) < 1e-9);
  assert.equal(getWalletHeroBossMasteryUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroBossMasteryPct(reloaded), 5);

  // Cross-difficulty persistence across all difficulties
  let switched = reloaded;
  for (const diff of DIFFICULTY_ORDER) {
    switched = switchGoldWalletDifficulty(switched, diff, { storage });
    assert.ok(
      Math.abs(getWalletHeroDoubleStrikeChancePct(switched) - getHeroDoubleStrikeChancePct(2)) < 1e-9
    );
    assert.equal(getWalletHeroBossMasteryPct(switched), 5);
    assert.equal(switched.balance, 18);
  }

  // Persistence failure rolls back both upgrades cleanly
  const failingStorage: WalletStorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  const failDs = purchaseHeroDoubleStrikeUpgrade(createInitialGoldWallet(1000, 'normal'), {
    storage: failingStorage,
  });
  assert.equal(failDs.ok, false);
  assert.equal(failDs.code, 'PERSISTENCE_FAILED');
  assert.equal(failDs.wallet.balance, 1000);
  assert.equal(getWalletHeroDoubleStrikeChancePct(failDs.wallet), 0);

  const failBm = purchaseHeroBossMasteryUpgrade(createInitialGoldWallet(1000, 'normal'), {
    storage: failingStorage,
  });
  assert.equal(failBm.ok, false);
  assert.equal(failBm.code, 'PERSISTENCE_FAILED');
  assert.equal(failBm.wallet.balance, 1000);
  assert.equal(getWalletHeroBossMasteryPct(failBm.wallet), 0);

  // Legacy save without Stage 4 fields loads cleanly with 0% defaults and intact prior upgrades
  const stage3Legacy = {
    version: 1,
    balance: 600,
    totalEarned: 1500,
    totalSpent: 900,
    ownedItemIds: ['effect_swamp_spark'],
    equippedEffectId: 'effect_swamp_spark',
    helperLevels: {},
    equippedHelperId: null,
    equippedAccessories: {},
    history: [],
    claimedRewardKeys: [],
    rewardedLevelStars: { 'normal:1': 3 },
    dailyLogin: { lastClaimDate: '2026-01-01', streakDay: 1, totalClaims: 1 },
    heroAttackUpgradeLevel: 3,
    heroCritChanceUpgradeLevel: 2,
    heroCritDamageUpgradeLevel: 1,
  };
  const normalized = normalizeGoldWallet(stage3Legacy, 'normal');
  assert.equal(normalized.heroAttackUpgradeLevel, 3);
  assert.equal(normalized.heroCritChanceUpgradeLevel, 2);
  assert.equal(normalized.heroCritDamageUpgradeLevel, 1);
  assert.equal(normalized.heroDoubleStrikeUpgradeLevel, 0);
  assert.equal(normalized.heroBossMasteryUpgradeLevel, 0);
  assert.equal(getWalletHeroDoubleStrikeChancePct(normalized), 0);
  assert.equal(getWalletHeroBossMasteryPct(normalized), 0);

  // Admin Sandbox free upgrades stay strictly isolated from real wallet
  const realWallet = createInitialGoldWallet(100, 'normal');
  const bundle = createAdminSandboxBundle({
    goldWallet: realWallet,
    crystalWallet: createInitialSwampCrystalWallet(),
    permanentExtraLife: createInitialPermanentExtraLifeState(),
    progression: createInitialProgressionState(),
  });
  const admDs = adminSandboxGrantFreePurchase(
    bundle,
    { kind: 'hero_double_strike_upgrade' },
    true
  );
  assert.equal(admDs.ok, true);
  assert.ok(
    Math.abs(getWalletHeroDoubleStrikeChancePct(admDs.bundle.goldWallet) - getHeroDoubleStrikeChancePct(1)) <
      1e-9
  );
  const admBm = adminSandboxGrantFreePurchase(
    admDs.bundle,
    { kind: 'hero_boss_mastery_upgrade' },
    true
  );
  assert.equal(admBm.ok, true);
  assert.equal(getWalletHeroBossMasteryPct(admBm.bundle.goldWallet), 5);
  assert.equal(getWalletHeroDoubleStrikeChancePct(realWallet), 0);
  assert.equal(getWalletHeroBossMasteryPct(realWallet), 0);
  assert.equal(realWallet.balance, 100);
});

test('Stage 4 Scenario 27: InGameHeroUpgradeBar displays unlimited Double Strike inside permanent 4x2 grid with zero gameplay pause while App wires combat stats', () => {
  const barSource = readFileSync(resolve('src/components/InGameHeroUpgradeBar.tsx'), 'utf8');
  const appSource = readFileSync(resolve('src/App.tsx'), 'utf8');

  const idxAttack = barSource.indexOf("testKey: 'attack'");
  const idxCritDamage = barSource.indexOf("testKey: 'crit-damage'");
  const idxDoubleStrike = barSource.indexOf("testKey: 'double-strike'");

  assert.ok(idxAttack > 0);
  assert.ok(idxCritDamage > idxAttack);
  assert.ok(idxDoubleStrike > idxCritDamage);

  assert.match(barSource, /Çift Vuruş/);
  assert.match(barSource, /data-maxed="false"/);
  assert.match(barSource, /grid-cols-4/);
  assert.match(barSource, /stopPropagation/);
  assert.doesNotMatch(barSource, /onPause/);

  assert.match(appSource, /heroDoubleStrikeChancePct=\{heroCombatStats\.doubleStrikeChancePct\}/);
  assert.match(appSource, /heroBossMasteryPct=\{heroCombatStats\.bossMasteryPct\}/);
  assert.match(appSource, /onUpgradeHeroDoubleStrike=\{handleUpgradeHeroDoubleStrike\}/);
});

// ============================================================================
// STAGE 5: GOLD MASTERY (ALTIN USTALIĞI) & LIFE MASTERY (YAŞAM USTALIĞI) TESTS
// ============================================================================

test('Stage 5 Scenarios 1-4 & 13-15: Unlimited Gold Mastery (+5%/lv, prefix [22,30,40] x1.14) & legacy Life Mastery tables, caps, and rounding', () => {
  // Constants
  assert.equal(HERO_BASE_GOLD_MASTERY_PCT, 0);
  assert.equal(HERO_GOLD_MASTERY_STEP_PCT, 5);
  assert.equal(HERO_MAX_GOLD_MASTERY_PCT, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(HERO_MAX_GOLD_MASTERY_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(HERO_GOLD_MASTERY_BASE_UPGRADE_COST, 22);

  assert.equal(HERO_BASE_LIFE_MASTERY_EXTRA_LIVES, 0);
  assert.equal(HERO_LIFE_MASTERY_STEP_LIVES, 1);
  assert.equal(HERO_MAX_LIFE_MASTERY_EXTRA_LIVES, 5);
  assert.equal(HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL, 5);
  assert.equal(HERO_LIFE_MASTERY_BASE_UPGRADE_COST, 1500);

  // Gold Mastery table: strictly +5% per level (unlimited)
  const expectedGoldTable: Array<[number, number]> = [
    [0, 0],
    [1, 5],
    [5, 25],
    [20, 100],
    [100, 500],
    [250, 1250],
  ];
  for (const [lvl, pct] of expectedGoldTable) {
    assert.equal(getHeroGoldMasteryPct(lvl), pct);
  }

  // Gold Mastery rebalanced cost curve (prefix [22, 30, 40] -> x1.14)
  assert.equal(getHeroGoldMasteryUpgradeCost(0), 22);
  assert.equal(getHeroGoldMasteryUpgradeCost(1), 30);
  assert.equal(getHeroGoldMasteryUpgradeCost(2), 40);
  assert.ok(getHeroGoldMasteryUpgradeCost(50) > getHeroGoldMasteryUpgradeCost(20));

  // Exact spec rounding examples: baseGold = 20
  assert.equal(applyHeroGoldMasteryBonus(20, 0), 20);
  assert.equal(applyHeroGoldMasteryBonus(20, 5), 21);
  assert.equal(applyHeroGoldMasteryBonus(20, 10), 22);
  assert.equal(applyHeroGoldMasteryBonus(20, 25), 25);
  assert.equal(applyHeroGoldMasteryBonus(20, 50), 30);
  assert.equal(applyHeroGoldMasteryBonus(20, 100), 40);
  assert.equal(applyHeroGoldMasteryBonus(0, 100), 0);

  // Legacy Life Mastery table: +0 -> +5 in +1 steps, capped at +5 (level 5)
  const expectedLifeTable: Array<[number, number]> = [
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 4],
    [5, 5],
    [9, 5],
  ];
  for (const [lvl, extra] of expectedLifeTable) {
    assert.equal(getHeroLifeMasteryExtraLives(lvl), extra);
  }

  // Legacy Life Mastery 1.6x cost curve (base 1500)
  const expectedLifeCosts: Array<[number, number | null]> = [
    [0, 1500],
    [1, 2400],
    [2, 3840],
    [3, 6144],
    [4, 9830],
    [5, null],
    [10, null],
  ];
  for (const [lvl, cost] of expectedLifeCosts) {
    assert.equal(getHeroLifeMasteryUpgradeCost(lvl), cost);
  }

  // Combat stats snapshot at base & high levels
  const snap0 = getHeroCombatStatsSnapshot({
    heroGoldMasteryUpgradeLevel: 0,
    heroLifeMasteryUpgradeLevel: 0,
  });
  assert.equal(snap0.goldMasteryPct, 0);
  assert.equal(snap0.nextGoldMasteryPct, 5);
  assert.equal(snap0.nextGoldMasteryUpgradeCost, 22);
  assert.equal(snap0.isGoldMasteryMaxed, false);
  assert.equal(snap0.lifeMasteryExtraLives, 0);
  assert.equal(snap0.nextLifeMasteryExtraLives, 1);
  assert.equal(snap0.nextLifeMasteryUpgradeCost, 1500);
  assert.equal(snap0.isLifeMasteryMaxed, false);

  const snapHigh = getHeroCombatStatsSnapshot({
    heroGoldMasteryUpgradeLevel: 100,
    heroLifeMasteryUpgradeLevel: 5,
  });
  assert.equal(snapHigh.goldMasteryPct, 500);
  assert.equal(snapHigh.nextGoldMasteryPct, 505);
  assert.equal(snapHigh.isGoldMasteryMaxed, false);
  assert.equal(snapHigh.lifeMasteryExtraLives, 5);
  assert.equal(snapHigh.nextLifeMasteryExtraLives, null);
  assert.equal(snapHigh.nextLifeMasteryUpgradeCost, null);
  assert.equal(snapHigh.isLifeMasteryMaxed, true);
});

test('Stage 5 Scenarios 5-12: Gold Mastery applies strictly ONCE to regular ghost gold and Boss defeat gold ONLY — never to level clear, milestones, daily/quest/achievement/chest/ad/shop, score, or XP', () => {
  // 1) Wealthy ghost guaranteed kill gold in engine.ts:
  // Compare 0% vs 100% Gold Mastery with identical deterministic RNG -> exact 2x coins, IDENTICAL points & XP!
  const runGhostCatch = (kind: 'wealthy' | 'normal', goldMasteryPct: number) => {
    const st = createInitialState(1000, 700, 0, 'normal');
    startGame(st, () => 0.9, 1, 'normal');
    st.levelPrepTimer = 0;
    st.ghosts = [];
    st.spawnPoints = [];
    setHeroCombatStats(st, {
      attackPower: 50,
      critChancePct: 0,
      critDamageMultiplier: 2,
      goldMasteryPct,
    });
    assert.equal(getHudSnapshot(st).heroGoldMasteryPct, goldMasteryPct);
    st.isAdminTest = true;
    assert.ok(spawnAdminRegularGhost(st, kind, () => 0.5));
    st.isAdminTest = false;
    const t = makeGhostTappable(st);
    const tap = handlePointerTap(st, t.bounds.cx, t.bounds.hitCy, () => 0.99);
    return {
      coinsAwarded: tap.coinsAwarded ?? 0,
      fractionalGoldCarry: st.fractionalGoldCarry,
      runCoins: st.runCoins,
      levelEarnedCoins: st.levelEarnedCoins,
      score: st.score,
      xp: st.runXp,
    };
  };

  const baseCatch = runGhostCatch('wealthy', 0);
  const boosted25 = runGhostCatch('wealthy', 25);
  const boosted100 = runGhostCatch('wealthy', 100);

  // Level 1 Normal (diffMult 1.12, 50% kill gold): wealthy base = 2.6 * 1.5 * 1.12 * 0.5 = 2.184; +25% = 2.73; +100% = 4.368
  assert.equal(baseCatch.coinsAwarded, 2);
  assert.ok(Math.abs(baseCatch.fractionalGoldCarry - 0.184) < 1e-5);
  assert.equal(boosted25.coinsAwarded, 2);
  assert.ok(Math.abs(boosted25.fractionalGoldCarry - 0.73) < 1e-5);
  assert.equal(boosted100.coinsAwarded, 4);
  assert.ok(Math.abs(boosted100.fractionalGoldCarry - 0.368) < 1e-5);
  assert.equal(boosted100.runCoins, boosted100.coinsAwarded);
  assert.equal(boosted100.levelEarnedCoins, boosted100.coinsAwarded);
  // Points and XP are strictly UNCHANGED by Gold Mastery
  assert.equal(boosted100.score, baseCatch.score);
  assert.equal(boosted100.xp, baseCatch.xp);

  // 2) Normal ghost guaranteed Clicker RPG kill gold (50% balance) scales strictly ONCE with Gold Mastery (0% -> 1.456, +100% -> 2.912)
  const baseNormal = runGhostCatch('normal', 0);
  const boostedNormal = runGhostCatch('normal', 100);
  assert.equal(baseNormal.coinsAwarded, 1);
  assert.ok(Math.abs(baseNormal.fractionalGoldCarry - 0.456) < 1e-5);
  assert.equal(boostedNormal.coinsAwarded, 2);
  assert.ok(Math.abs(boostedNormal.fractionalGoldCarry - 0.912) < 1e-5);
  assert.equal(boostedNormal.runCoins, boostedNormal.coinsAwarded);
  assert.equal(boostedNormal.score, baseNormal.score);
  assert.equal(boostedNormal.xp, baseNormal.xp);

  // 3) Boss defeat reward in applyLevelCompletionGold: boosted strictly ONCE (+100% at lv 20),
  //    while gameplayCoins, level_clear, and level_milestone are NEVER boosted (zero double-application!)
  const walletBase: GoldWalletState = {
    ...createInitialGoldWallet(0, 'normal'),
    heroGoldMasteryUpgradeLevel: 0,
  };
  const walletMax: GoldWalletState = {
    ...createInitialGoldWallet(0, 'normal'),
    heroGoldMasteryUpgradeLevel: 20, // +100% Gold Mastery (+5%/lv)
  };
  const bossBase = applyLevelCompletionGold(walletBase, {
    completionId: 'stage5-boss-10-base',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 30,
    isBoss: true,
    isAdminTest: false,
  });
  const bossCompletion = applyLevelCompletionGold(walletMax, {
    completionId: 'stage5-boss-10-max',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 30, // already boosted in engine.ts -> must stay 30 (NOT 60!)
    isBoss: true,
    isAdminTest: false,
  });
  const expectedBaseBossGold = Math.floor(calculateBossKillGoldPrecise(10, 'normal', true, 0) + 1e-9);
  const expectedMaxBossGold = Math.floor(calculateBossKillGoldPrecise(10, 'normal', true, 100) + 1e-9);
  assert.equal(bossBase.bossBonus, expectedBaseBossGold);
  assert.equal(bossCompletion.bossBonus, expectedMaxBossGold);
  assert.ok(bossCompletion.bossBonus > bossBase.bossBonus);
  assert.equal(bossCompletion.gameplayCoins, 30);
  assert.equal(bossCompletion.levelClearBonus, 0);
  assert.equal(bossCompletion.milestoneBonus, bossBase.milestoneBonus);
  assert.equal(
    bossCompletion.totalAdded,
    30 + expectedMaxBossGold + bossBase.milestoneBonus
  );

  // 4) Non-Boss level completion: level_clear bonus and level_milestone are STRICTLY untouched!
  const normalBase = applyLevelCompletionGold(walletBase, {
    completionId: 'stage5-level-5-base',
    difficulty: 'normal',
    level: 5,
    starsEarned: 3,
    gameplayCoins: 24,
    isBoss: false,
    isAdminTest: false,
  });
  const normalCompletion = applyLevelCompletionGold(walletMax, {
    completionId: 'stage5-level-5-max',
    difficulty: 'normal',
    level: 5,
    starsEarned: 3,
    gameplayCoins: 24,
    isBoss: false,
    isAdminTest: false,
  });
  assert.equal(normalCompletion.levelClearBonus, normalBase.levelClearBonus);
  assert.equal(normalCompletion.milestoneBonus, normalBase.milestoneBonus);
  assert.equal(normalCompletion.gameplayCoins, 24);
  assert.equal(normalCompletion.bossBonus, 0);

  // 5) Excluded sources via creditGoldToWallet (daily_login, daily_quest, achievement, treasure_chest,
  //    rewarded_ad, google_play_purchase, shop_purchase) are STRICTLY untouched by +100% Gold Mastery!
  const excludedSources = [
    'daily_login',
    'daily_quest',
    'achievement',
    'treasure_chest',
    'rewarded_ad',
    'google_play_purchase',
    'shop_purchase',
  ] as const;
  let testWallet: GoldWalletState = walletMax;
  for (const src of excludedSources) {
    const before = testWallet.balance;
    const credited = creditGoldToWallet(testWallet, {
      amount: 100,
      source: src,
      label: `Test ${src}`,
      idempotencyKey: `stage5-excl-${src}`,
    });
    assert.equal(credited.ok, true);
    assert.equal(credited.wallet.balance - before, 100);
    testWallet = credited.wallet;
  }
});

test('Stage 5 Scenarios 16-20: Life Mastery max capacity (3 -> 8, + packs up to 14), no mid-run auto-refill, next-level activation, HUD hearts display, and never-exceed-max guard', () => {
  // Base 3 + Life Mastery (0..5) = 3..8; stacks cleanly with Permanent +1 Can packs (up to 3+6+5 = 14)
  assert.equal(computeMaxLifeCapacity(0, 0), 3);
  assert.equal(computeMaxLifeCapacity(0, 1), 4);
  assert.equal(computeMaxLifeCapacity(0, 5), 8);
  assert.equal(computeMaxLifeCapacity(2, 3), 8);
  assert.equal(computeMaxLifeCapacity(6, 5), 14);
  assert.equal(computeMaxLifeCapacity(6, 99), 14); // clamped to +5 Life Mastery

  // Mid-run Life Mastery purchase updates maxLives WITHOUT auto-refilling current lives!
  const st = createInitialState(1000, 700, 0, 'normal');
  startGame(st, () => 0.5, 1, 'normal');
  assert.equal(st.lives, 3);
  assert.equal(st.maxLives, 3);

  // Player loses 1 life (2/3) then upgrades Life Mastery (+1 -> maxLives 4): current lives MUST remain 2!
  st.lives = 2;
  setPermanentMaxLives(st, computeMaxLifeCapacity(0, 1), { syncCurrentLives: false });
  assert.equal(st.maxLives, 4);
  assert.equal(st.lives, 2);

  // Even at full 3/3 mid-run, upgrading Life Mastery (+2 -> maxLives 5) does NOT auto-refill mid-run
  st.lives = 3;
  setPermanentMaxLives(st, computeMaxLifeCapacity(0, 2), { syncCurrentLives: false });
  assert.equal(st.maxLives, 5);
  assert.equal(st.lives, 3);

  // Life restoration via grantCurrentLives can fill up to the new maxLives (5) and NEVER exceeds maxLives
  assert.equal(grantCurrentLives(st, 10, 'ghost_drop'), 2);
  assert.equal(st.lives, 5);
  assert.equal(grantCurrentLives(st, 1, 'chest'), 0);
  assert.equal(st.lives, 5);

  // Stacked ceiling 14 works cleanly in engine setPermanentMaxLives without truncating at 12
  setPermanentMaxLives(st, computeMaxLifeCapacity(6, 5), { syncCurrentLives: true });
  assert.equal(st.maxLives, 14);
  assert.equal(st.lives, 14);

  // Next level / fresh session starts with updated maxLives (e.g. 4/4, 8/8)
  const freshStore = createInitialActiveLivesState();
  assert.equal(resolveStartingLivesForLevel(freshStore, 'normal', 4), 4);
  assert.equal(resolveStartingLivesForLevel(freshStore, 'normal', 8), 8);

  // Mid-run Life Mastery upgrade recorded on level completion grants the new capacity slot on next level
  // without restoring lost lives: 3/3 + 1 upgrade -> 4/4 next level; 2/3 + 1 upgrade -> 3/4 next level.
  const storeAfterPerfect = recordCurrentLivesForDifficulty(freshStore, 'normal', Math.min(4, 3 + 1), 4, false);
  assert.equal(resolveStartingLivesForLevel(storeAfterPerfect, 'normal', 4), 4);

  const storeAfterOneLoss = recordCurrentLivesForDifficulty(freshStore, 'normal', Math.min(4, 2 + 1), 4, false);
  assert.equal(resolveStartingLivesForLevel(storeAfterOneLoss, 'normal', 4), 3);

  // Existing HUD hearts contract stays cleanly readable for 3, 4, and 8 max lives (max 3 hearts + +N badge)
  const hud3 = computeHudHeartsDisplay(3, 3);
  assert.equal(hud3.visibleHeartSlots, 3);
  assert.equal(hud3.filledHearts, 3);
  assert.equal(hud3.extraLivesLabel, null);

  const hud4 = computeHudHeartsDisplay(4, 4);
  assert.equal(hud4.visibleHeartSlots, 3);
  assert.equal(hud4.filledHearts, 3);
  assert.equal(hud4.extraLivesLabel, '+1');

  const hud8 = computeHudHeartsDisplay(8, 8);
  assert.equal(hud8.visibleHeartSlots, 3);
  assert.equal(hud8.filledHearts, 3);
  assert.equal(hud8.extraLivesLabel, '+5');
});

test('Stage 5 Scenarios 21-24: Atomic unlimited Gold Mastery & legacy Life Mastery purchases, insufficient gold & cap guards, reload & multi-difficulty persistence, legacy compat, and Admin Sandbox isolation', () => {
  const storage = createMemoryStorage();
  let wallet = createInitialGoldWallet(1545, 'normal');
  saveGoldWallet(wallet, storage);

  // Admin Test blocks real-gold spend
  assert.equal(
    purchaseHeroGoldMasteryUpgrade(wallet, { isAdminTest: true, storage }).code,
    'ADMIN_TEST_BLOCKED'
  );
  assert.equal(
    purchaseHeroLifeMasteryUpgrade(wallet, { isAdminTest: true, storage }).code,
    'ADMIN_TEST_BLOCKED'
  );

  // Buy Altın Ustalığı (0% -> 5%, -22g -> 1523g) — Yaşam Ustalığı stays +0
  const gm1 = purchaseHeroGoldMasteryUpgrade(wallet, { storage, timestampMs: 3000 });
  assert.equal(gm1.ok, true);
  assert.equal(gm1.spentGold, 22);
  assert.equal(gm1.nextUpgradeLevel, 1);
  assert.equal(gm1.nextGoldMasteryPct, 5);
  assert.equal(gm1.wallet.balance, 1523);
  assert.equal(getWalletHeroLifeMasteryUpgradeLevel(gm1.wallet), 0);
  assert.equal(getWalletHeroLifeMasteryExtraLives(gm1.wallet), 0);
  wallet = gm1.wallet;

  // Duplicate key rejected
  assert.equal(
    purchaseHeroGoldMasteryUpgrade(wallet, {
      idempotencyKey: buildHeroGoldMasteryUpgradeKey(1),
      storage,
      timestampMs: 3001,
    }).code,
    'DUPLICATE_KEY'
  );

  // Buy legacy Yaşam Ustalığı (+0 -> +1, -1500g -> 23g) — Altın Ustalığı stays 5%
  const lm1 = purchaseHeroLifeMasteryUpgrade(wallet, { storage, timestampMs: 3002 });
  assert.equal(lm1.ok, true);
  assert.equal(lm1.spentGold, 1500);
  assert.equal(lm1.nextUpgradeLevel, 1);
  assert.equal(lm1.nextExtraLives, 1);
  assert.equal(lm1.wallet.balance, 23);
  assert.equal(getWalletHeroGoldMasteryPct(lm1.wallet), 5);
  wallet = lm1.wallet;

  // Duplicate Life Mastery key rejected
  assert.equal(
    purchaseHeroLifeMasteryUpgrade(wallet, {
      idempotencyKey: buildHeroLifeMasteryUpgradeKey(1),
      storage,
      timestampMs: 3003,
    }).code,
    'DUPLICATE_KEY'
  );

  // Insufficient gold for next Gold Mastery (30) and next Life Mastery (2400) -> rejected cleanly with balance intact
  const gmLow = purchaseHeroGoldMasteryUpgrade(wallet, { storage, timestampMs: 3004 });
  assert.equal(gmLow.ok, false);
  assert.equal(gmLow.code, 'INSUFFICIENT_GOLD');
  assert.equal(gmLow.wallet.balance, 23);

  const lmLow = purchaseHeroLifeMasteryUpgrade(wallet, { storage, timestampMs: 3005 });
  assert.equal(lmLow.ok, false);
  assert.equal(lmLow.code, 'INSUFFICIENT_GOLD');
  assert.equal(lmLow.wallet.balance, 23);

  // Gold Mastery is unlimited (lv 20 -> 21 succeeds), while legacy Life Mastery stays capped at level 5
  const highWallet = {
    ...wallet,
    balance: 999_999_999,
    heroGoldMasteryUpgradeLevel: 20,
    heroLifeMasteryUpgradeLevel: HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL,
  };
  assert.equal(purchaseHeroGoldMasteryUpgrade(highWallet, { storage }).ok, true);
  assert.equal(
    purchaseHeroLifeMasteryUpgrade(highWallet, { storage }).code,
    'MAX_LEVEL_REACHED'
  );

  // Reload persistence
  saveGoldWallet(wallet, storage);
  const reloaded = loadGoldWallet(0, storage, 'normal');
  assert.equal(reloaded.balance, 23);
  assert.equal(getWalletHeroGoldMasteryUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroGoldMasteryPct(reloaded), 5);
  assert.equal(getWalletHeroLifeMasteryUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroLifeMasteryExtraLives(reloaded), 1);

  // Cross-difficulty persistence across ALL difficulties
  let switched = reloaded;
  for (const diff of DIFFICULTY_ORDER) {
    switched = switchGoldWalletDifficulty(switched, diff, { storage });
    assert.equal(getWalletHeroGoldMasteryPct(switched), 5);
    assert.equal(getWalletHeroLifeMasteryExtraLives(switched), 1);
    assert.equal(switched.balance, 23);
  }

  // Persistence failure rolls back both cleanly
  const failingStorage: WalletStorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  const failGm = purchaseHeroGoldMasteryUpgrade(createInitialGoldWallet(2000, 'normal'), {
    storage: failingStorage,
  });
  assert.equal(failGm.ok, false);
  assert.equal(failGm.code, 'PERSISTENCE_FAILED');
  assert.equal(failGm.wallet.balance, 2000);
  assert.equal(getWalletHeroGoldMasteryPct(failGm.wallet), 0);

  const failLm = purchaseHeroLifeMasteryUpgrade(createInitialGoldWallet(2000, 'normal'), {
    storage: failingStorage,
  });
  assert.equal(failLm.ok, false);
  assert.equal(failLm.code, 'PERSISTENCE_FAILED');
  assert.equal(failLm.wallet.balance, 2000);
  assert.equal(getWalletHeroLifeMasteryExtraLives(failLm.wallet), 0);

  // Legacy Stage 4 save loads cleanly with 0 defaults & all Stage 1-4 upgrades intact
  const stage4Legacy = {
    version: 1,
    balance: 900,
    totalEarned: 3000,
    totalSpent: 2100,
    ownedItemIds: [],
    equippedEffectId: null,
    helperLevels: {},
    equippedHelperId: null,
    equippedAccessories: {},
    history: [],
    claimedRewardKeys: [],
    rewardedLevelStars: { 'normal:1': 3 },
    dailyLogin: { lastClaimDate: '2026-01-01', streakDay: 1, totalClaims: 1 },
    heroAttackUpgradeLevel: 4,
    heroCritChanceUpgradeLevel: 3,
    heroCritDamageUpgradeLevel: 2,
    heroDoubleStrikeUpgradeLevel: 5,
    heroBossMasteryUpgradeLevel: 2,
  };
  const normalized = normalizeGoldWallet(stage4Legacy, 'normal');
  assert.equal(normalized.heroAttackUpgradeLevel, 4);
  assert.equal(normalized.heroDoubleStrikeUpgradeLevel, 5);
  assert.equal(normalized.heroBossMasteryUpgradeLevel, 2);
  assert.equal(normalized.heroGoldMasteryUpgradeLevel, 0);
  assert.equal(normalized.heroLifeMasteryUpgradeLevel, 0);
  assert.equal(getWalletHeroGoldMasteryPct(normalized), 0);
  assert.equal(getWalletHeroLifeMasteryExtraLives(normalized), 0);

  // Admin Sandbox isolation
  const realWallet = createInitialGoldWallet(200, 'normal');
  const bundle = createAdminSandboxBundle({
    goldWallet: realWallet,
    crystalWallet: createInitialSwampCrystalWallet(),
    permanentExtraLife: createInitialPermanentExtraLifeState(),
    progression: createInitialProgressionState(),
  });
  const admGm = adminSandboxGrantFreePurchase(
    bundle,
    { kind: 'hero_gold_mastery_upgrade' },
    true
  );
  assert.equal(admGm.ok, true);
  assert.equal(getWalletHeroGoldMasteryPct(admGm.bundle.goldWallet), 5);
  const admLm = adminSandboxGrantFreePurchase(
    admGm.bundle,
    { kind: 'hero_life_mastery_upgrade' },
    true
  );
  assert.equal(admLm.ok, true);
  assert.equal(getWalletHeroLifeMasteryExtraLives(admLm.bundle.goldWallet), 1);
  assert.equal(getWalletHeroGoldMasteryPct(realWallet), 0);
  assert.equal(getWalletHeroLifeMasteryExtraLives(realWallet), 0);
  assert.equal(realWallet.balance, 200);
});

test('Main Screen Redesign: 4x2 Hero Upgrade Grid displays exact 8 unlimited cards in order inside bottom dock, right-edge vertical 5-item column floats in playfield, and Top HUD shows Gold + Crystal pills & centered COMBO', () => {
  const appSource = readFileSync(resolve('src/App.tsx'), 'utf8');
  const hudSource = readFileSync(resolve('src/components/GameHud.tsx'), 'utf8');
  const barSource = readFileSync(resolve('src/components/InGameHeroUpgradeBar.tsx'), 'utf8');

  // Exact 8-card 4+4 order in InGameHeroUpgradeBar (Slot #8 is Kombo Ustalığı)
  const keys = [
    "testKey: 'attack'",
    "testKey: 'crit-damage'",
    "testKey: 'double-strike'",
    "testKey: 'gold-mastery'",
    "testKey: 'attack-speed'",
    "testKey: 'chain-attack'",
    "testKey: 'area-damage'",
    "testKey: 'combo-mastery'",
  ];
  let prevIdx = 0;
  for (const key of keys) {
    const idx = barSource.indexOf(key);
    assert.ok(idx > prevIdx, `Expected ${key} after previous card`);
    prevIdx = idx;
  }

  assert.match(barSource, /Saldırı Gücü/);
  assert.match(barSource, /Kritik Hasar/);
  assert.match(barSource, /Çift Vuruş/);
  assert.match(barSource, /Altın Ustalığı/);
  assert.match(barSource, /Saldırı Hızı/);
  assert.match(barSource, /Zincirleme Saldırı/);
  assert.match(barSource, /Alan Hasarı/);
  assert.match(barSource, /Kombo Ustalığı/);
  assert.match(barSource, /grid-cols-4/);
  assert.match(barSource, /stopPropagation/);
  assert.doesNotMatch(barSource, /setExpanded/);
  assert.doesNotMatch(barSource, /ChevronUp/);
  assert.doesNotMatch(barSource, /onPause/);

  // 4-zone structure in App.tsx: playfield holds right-edge vertical 5-item strip, bottom dock holds 4x2 upgrade grid
  const idxPlayfield = appSource.indexOf('data-testid="swamp-playfield-zone"');
  const idxAbilityStrip = appSource.indexOf('<InGameAbilityStrip');
  const idxDock = appSource.indexOf('data-testid="ingame-bottom-dock"');
  const idxUpgradeGrid = appSource.indexOf('<InGameHeroUpgradeBar');

  assert.ok(idxPlayfield > 0, 'playfield zone exists');
  assert.ok(idxAbilityStrip > idxPlayfield, 'right-edge vertical 5-item strip sits inside playfield zone');
  assert.ok(idxDock > idxAbilityStrip, 'bottom dock renders strictly below playfield zone');
  assert.ok(idxUpgradeGrid > idxDock, '4x2 hero upgrade grid sits inside bottom dock');

  // Top HUD crystal pill + centered COMBO + full Turkish item names in vertical stack
  assert.match(hudSource, /data-testid="hud-coins"/);
  assert.match(hudSource, /data-testid="hud-crystals"/);
  assert.match(hudSource, /data-testid="hud-add-crystals-btn"/);
  assert.match(hudSource, /data-testid="hud-combo"/);
  assert.match(hudSource, /data-testid=\{`ability-name-\$\{abilityId\}`\}/);
  assert.match(hudSource, /\{def\.name\}/);

  // All 8 upgrade handlers wired to InGameHeroUpgradeBar in App.tsx
  assert.match(appSource, /onUpgradeAttackPower=\{handleUpgradeHeroAttackPower\}/);
  assert.match(appSource, /onUpgradeCritDamage=\{handleUpgradeHeroCritDamage\}/);
  assert.match(appSource, /onUpgradeDoubleStrike=\{handleUpgradeHeroDoubleStrike\}/);
  assert.match(appSource, /onUpgradeGoldMastery=\{handleUpgradeHeroGoldMastery\}/);
  assert.match(appSource, /onUpgradeAttackSpeed=\{handleUpgradeHeroAttackSpeed\}/);
  assert.match(appSource, /onUpgradeChainAttack=\{handleUpgradeHeroChainAttack\}/);
  assert.match(appSource, /onUpgradeAreaDamage=\{handleUpgradeHeroAreaDamage\}/);
  assert.match(appSource, /onUpgradeComboMastery=\{handleUpgradeHeroComboMastery\}/);
});

test('Main Screen Redesign: 4 bottom-row unlimited hero upgrades (Saldırı Hızı, Zincirleme Saldırı, Alan Hasarı, Kombo Ustalığı) + legacy Son Darbe compat have exact curves, atomic purchases, reload/difficulty persistence, and Admin Sandbox isolation', () => {
  // Constants & progression tables
  assert.equal(HERO_AUTO_ATTACK_BASE_INTERVAL_SEC, 1.2);
  assert.equal(HERO_BASE_ATTACK_SPEED, Number((1 / 1.2).toFixed(3)));
  assert.equal(HERO_ATTACK_SPEED_STEP, 0.02);
  assert.equal(HERO_MAX_ATTACK_SPEED, Number((1 / (1.2 * 0.5)).toFixed(3)));
  assert.equal(HERO_MAX_ATTACK_SPEED_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(HERO_ATTACK_SPEED_BASE_UPGRADE_COST, 15);
  assert.equal(getHeroAutoAttackIntervalSec(0), 1.2);
  assert.ok(getHeroAutoAttackIntervalSec(100) < 1.2 && getHeroAutoAttackIntervalSec(100) > 0.6);
  assert.equal(formatAttackSpeedVal(1.0), '1.00');
  assert.equal(getHeroAttackSpeedUpgradeCost(0), 15);
  assert.equal(getHeroAttackSpeedUpgradeCost(1), 20);

  assert.equal(HERO_BASE_CHAIN_ATTACK_PCT, 0);
  assert.equal(HERO_CHAIN_ATTACK_STEP_PCT, 1);
  assert.equal(HERO_MAX_CHAIN_ATTACK_PCT, 35);
  assert.equal(HERO_MAX_CHAIN_ATTACK_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(HERO_CHAIN_ATTACK_BASE_UPGRADE_COST, 24);
  assert.equal(getHeroChainAttackPct(0), 0);
  assert.equal(getHeroChainAttackPct(16), 17.5);
  assert.equal(getHeroChainAttackUpgradeCost(0), 24);
  assert.equal(getHeroChainAttackUpgradeCost(1), 32);

  assert.equal(HERO_BASE_AREA_DAMAGE_PCT, 0);
  assert.equal(HERO_AREA_DAMAGE_STEP_PCT, 1);
  assert.equal(HERO_MAX_AREA_DAMAGE_PCT, 60);
  assert.equal(HERO_MAX_AREA_DAMAGE_UPGRADE_LEVEL, HERO_UNLIMITED_UPGRADE_SAFETY_CAP);
  assert.equal(HERO_AREA_DAMAGE_BASE_UPGRADE_COST, 28);
  assert.equal(getHeroAreaDamagePct(0), 0);
  assert.equal(getHeroAreaDamagePct(20), 30);
  assert.equal(getHeroAreaDamageUpgradeCost(0), 28);
  assert.equal(getHeroAreaDamageUpgradeCost(1), 37);

  assert.equal(HERO_COMBO_MASTERY_BASE_UPGRADE_COST, 24);
  assert.equal(getHeroComboMasteryBonusDamage(0, 5), 0);
  assert.equal(getHeroComboMasteryBonusDamage(3, 1), 0);
  assert.equal(getHeroComboMasteryBonusDamage(3, 4), 9);
  assert.equal(getHeroComboMasteryUpgradeCost(0), 24);
  assert.equal(getHeroComboMasteryUpgradeCost(1), 34);

  // Legacy Execute Damage retained for backwards save compat
  assert.equal(HERO_BASE_EXECUTE_DAMAGE_PCT, 0);
  assert.equal(HERO_EXECUTE_DAMAGE_STEP_PCT, 10);
  assert.equal(HERO_MAX_EXECUTE_DAMAGE_PCT, 100);
  assert.equal(HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL, 10);
  assert.equal(HERO_EXECUTE_DAMAGE_BASE_UPGRADE_COST, 850);
  assert.equal(getHeroExecuteDamagePct(10), 100);
  assert.equal(getHeroExecuteDamageUpgradeCost(10), null);

  // Snapshot base values
  const snap0 = getHeroCombatStatsSnapshot({});
  assert.equal(snap0.autoAttackIntervalSec, 1.2);
  assert.equal(snap0.nextAttackSpeedUpgradeCost, 15);
  assert.equal(snap0.chainAttackPct, 0);
  assert.equal(snap0.nextChainAttackUpgradeCost, 24);
  assert.equal(snap0.areaDamagePct, 0);
  assert.equal(snap0.nextAreaDamageUpgradeCost, 28);
  assert.equal(snap0.comboMasteryBonusPerStep, 0);
  assert.equal(snap0.nextComboMasteryBonusPerStep, 1);
  assert.equal(snap0.nextComboMasteryUpgradeCost, 24);

  // Atomic wallet purchases, guards & persistence
  const storage = createMemoryStorage();
  let wallet = createInitialGoldWallet(106, 'normal');
  saveGoldWallet(wallet, storage);

  // Admin test blocks real-gold spend
  assert.equal(purchaseHeroAttackSpeedUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');
  assert.equal(purchaseHeroChainAttackUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');
  assert.equal(purchaseHeroAreaDamageUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');
  assert.equal(purchaseHeroComboMasteryUpgrade(wallet, { isAdminTest: true, storage }).code, 'ADMIN_TEST_BLOCKED');

  // Buy all 4 once: 15 + 24 + 28 + 24 = 91 spent -> 15 left
  const rAs = purchaseHeroAttackSpeedUpgrade(wallet, { storage, timestampMs: 4000 });
  assert.equal(rAs.ok, true);
  assert.equal(rAs.spentGold, 15);
  assert.equal(rAs.wallet.balance, 91);
  wallet = rAs.wallet;

  assert.equal(
    purchaseHeroAttackSpeedUpgrade(wallet, {
      idempotencyKey: buildHeroAttackSpeedUpgradeKey(1),
      storage,
      timestampMs: 4001,
    }).code,
    'DUPLICATE_KEY'
  );

  const rCa = purchaseHeroChainAttackUpgrade(wallet, { storage, timestampMs: 4002 });
  assert.equal(rCa.ok, true);
  assert.equal(rCa.spentGold, 24);
  assert.equal(rCa.wallet.balance, 67);
  wallet = rCa.wallet;

  assert.equal(
    purchaseHeroChainAttackUpgrade(wallet, {
      idempotencyKey: buildHeroChainAttackUpgradeKey(1),
      storage,
      timestampMs: 4003,
    }).code,
    'DUPLICATE_KEY'
  );

  const rAd = purchaseHeroAreaDamageUpgrade(wallet, { storage, timestampMs: 4004 });
  assert.equal(rAd.ok, true);
  assert.equal(rAd.spentGold, 28);
  assert.equal(rAd.wallet.balance, 39);
  wallet = rAd.wallet;

  assert.equal(
    purchaseHeroAreaDamageUpgrade(wallet, {
      idempotencyKey: buildHeroAreaDamageUpgradeKey(1),
      storage,
      timestampMs: 4005,
    }).code,
    'DUPLICATE_KEY'
  );

  const rCm = purchaseHeroComboMasteryUpgrade(wallet, { storage, timestampMs: 4006 });
  assert.equal(rCm.ok, true);
  assert.equal(rCm.spentGold, 24);
  assert.equal(rCm.wallet.balance, 15);
  wallet = rCm.wallet;

  assert.equal(
    purchaseHeroComboMasteryUpgrade(wallet, {
      idempotencyKey: buildHeroComboMasteryUpgradeKey(1),
      storage,
      timestampMs: 4007,
    }).code,
    'DUPLICATE_KEY'
  );

  // Insufficient gold rejected for all 4 (remaining 15 < 20/32/37/34)
  assert.equal(purchaseHeroAttackSpeedUpgrade(wallet, { storage }).code, 'INSUFFICIENT_GOLD');
  assert.equal(purchaseHeroChainAttackUpgrade(wallet, { storage }).code, 'INSUFFICIENT_GOLD');
  assert.equal(purchaseHeroAreaDamageUpgrade(wallet, { storage }).code, 'INSUFFICIENT_GOLD');
  assert.equal(purchaseHeroComboMasteryUpgrade(wallet, { storage }).code, 'INSUFFICIENT_GOLD');

  // Legacy Execute Damage still enforces cap 10; unlimited 4 upgrades succeed beyond lv 20
  const highWallet = {
    ...wallet,
    balance: 999_999_999,
    heroAttackSpeedUpgradeLevel: 25,
    heroChainAttackUpgradeLevel: 25,
    heroAreaDamageUpgradeLevel: 25,
    heroComboMasteryUpgradeLevel: 25,
    heroExecuteDamageUpgradeLevel: HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL,
  };
  assert.equal(purchaseHeroAttackSpeedUpgrade(highWallet, { storage }).ok, true);
  assert.equal(purchaseHeroChainAttackUpgrade(highWallet, { storage }).ok, true);
  assert.equal(purchaseHeroAreaDamageUpgrade(highWallet, { storage }).ok, true);
  assert.equal(purchaseHeroComboMasteryUpgrade(highWallet, { storage }).ok, true);
  assert.equal(purchaseHeroExecuteDamageUpgrade(highWallet, { storage }).code, 'MAX_LEVEL_REACHED');

  // Reload & cross-difficulty persistence
  saveGoldWallet(wallet, storage);
  const reloaded = loadGoldWallet(0, storage, 'normal');
  assert.equal(reloaded.balance, 15);
  assert.equal(getWalletHeroAttackSpeedUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroChainAttackUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroAreaDamageUpgradeLevel(reloaded), 1);
  assert.equal(getWalletHeroComboMasteryUpgradeLevel(reloaded), 1);

  let switched = reloaded;
  for (const diff of DIFFICULTY_ORDER) {
    switched = switchGoldWalletDifficulty(switched, diff, { storage });
    assert.equal(getWalletHeroAttackSpeedUpgradeLevel(switched), 1);
    assert.equal(getWalletHeroChainAttackUpgradeLevel(switched), 1);
    assert.equal(getWalletHeroAreaDamageUpgradeLevel(switched), 1);
    assert.equal(getWalletHeroComboMasteryUpgradeLevel(switched), 1);
  }

  // Legacy Stage 5 save without the 4 new fields normalizes cleanly with 0 defaults
  const legacyStage5 = {
    version: 1,
    balance: 1200,
    totalEarned: 4000,
    totalSpent: 2800,
    ownedItemIds: [],
    equippedEffectId: null,
    helperLevels: {},
    equippedHelperId: null,
    equippedAccessories: {},
    history: [],
    claimedRewardKeys: [],
    rewardedLevelStars: { 'normal:1': 3 },
    dailyLogin: { lastClaimDate: '2026-01-01', streakDay: 1, totalClaims: 1 },
    heroAttackUpgradeLevel: 4,
    heroCritChanceUpgradeLevel: 2,
    heroCritDamageUpgradeLevel: 3,
    heroDoubleStrikeUpgradeLevel: 2,
    heroBossMasteryUpgradeLevel: 1,
    heroGoldMasteryUpgradeLevel: 2,
    heroLifeMasteryUpgradeLevel: 1,
  };
  const normalized = normalizeGoldWallet(legacyStage5, 'normal');
  assert.equal(normalized.heroAttackUpgradeLevel, 4);
  assert.equal(normalized.heroGoldMasteryUpgradeLevel, 2);
  assert.equal(normalized.heroAttackSpeedUpgradeLevel, 0);
  assert.equal(normalized.heroChainAttackUpgradeLevel, 0);
  assert.equal(normalized.heroAreaDamageUpgradeLevel, 0);
  assert.equal(normalized.heroComboMasteryUpgradeLevel, 0);
  assert.equal(normalized.heroExecuteDamageUpgradeLevel, 0);

  // Admin Sandbox isolation for all 4 bottom-row upgrades
  const realWallet = createInitialGoldWallet(100, 'normal');
  const bundle = createAdminSandboxBundle({
    goldWallet: realWallet,
    crystalWallet: createInitialSwampCrystalWallet(),
    permanentExtraLife: createInitialPermanentExtraLifeState(),
    progression: createInitialProgressionState(),
  });
  const a1 = adminSandboxGrantFreePurchase(bundle, { kind: 'hero_attack_speed_upgrade' }, true);
  assert.equal(a1.ok, true);
  assert.equal(getWalletHeroAttackSpeedUpgradeLevel(a1.bundle.goldWallet), 1);
  const a2 = adminSandboxGrantFreePurchase(a1.bundle, { kind: 'hero_chain_attack_upgrade' }, true);
  assert.equal(a2.ok, true);
  assert.equal(getWalletHeroChainAttackUpgradeLevel(a2.bundle.goldWallet), 1);
  const a3 = adminSandboxGrantFreePurchase(a2.bundle, { kind: 'hero_area_damage_upgrade' }, true);
  assert.equal(a3.ok, true);
  assert.equal(getWalletHeroAreaDamageUpgradeLevel(a3.bundle.goldWallet), 1);
  const a4 = adminSandboxGrantFreePurchase(a3.bundle, { kind: 'hero_combo_mastery_upgrade' }, true);
  assert.equal(a4.ok, true);
  assert.equal(getWalletHeroComboMasteryUpgradeLevel(a4.bundle.goldWallet), 1);

  // Real wallet remains strictly untouched
  assert.equal(getWalletHeroAttackSpeedUpgradeLevel(realWallet), 0);
  assert.equal(getWalletHeroChainAttackUpgradeLevel(realWallet), 0);
  assert.equal(getWalletHeroAreaDamageUpgradeLevel(realWallet), 0);
  assert.equal(getWalletHeroComboMasteryUpgradeLevel(realWallet), 0);
  assert.equal(realWallet.balance, 100);
});




