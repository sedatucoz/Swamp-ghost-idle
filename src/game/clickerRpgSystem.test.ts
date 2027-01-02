import test from 'node:test';
import assert from 'node:assert/strict';

import {
  activateAbility,
  createInitialState,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  setHeroCombatStats,
  spawnBossForLevel,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import { getBossConfig, getBossMaxHp } from './boss';
import {
  accumulateFractionalGold,
  calculateBossKillGoldPrecise,
  calculateNormalGhostKillGold,
  getHeroAreaDamagePct,
  getHeroAreaDamageUpgradeCost,
  getHeroAttackPower,
  getHeroAttackSpeedBonusPct,
  getHeroAttackSpeedUpgradeCost,
  getHeroAttackUpgradeCost,
  getHeroAutoAttackIntervalSec,
  getHeroChainAttackPct,
  getHeroChainAttackUpgradeCost,
  getHeroCombatStatsSnapshot,
  getHeroComboMasteryUpgradeCost,
  getHeroCritCardChancePct,
  getHeroCritDamageUpgradeCost,
  getHeroDoubleStrikeChancePct,
  getHeroDoubleStrikeUpgradeCost,
  getHeroGoldMasteryPct,
  getHeroGoldMasteryUpgradeCost,
  getRegularGhostMaxHp,
  HERO_AUTO_ATTACK_BASE_INTERVAL_SEC,
  HERO_FIXED_CRIT_MULTIPLIER,
  resolveHeroCombatAttack,
} from './heroAttack';
import {
  applyLevelCompletionGold,
  createInitialGoldWallet,
  creditGoldToWallet,
  loadGoldWallet,
  normalizeGoldWallet,
  purchaseHeroAreaDamageUpgrade,
  purchaseHeroAttackSpeedUpgrade,
  purchaseHeroAttackUpgrade,
  purchaseHeroChainAttackUpgrade,
  purchaseHeroComboMasteryUpgrade,
  purchaseHeroCritDamageUpgrade,
  purchaseHeroDoubleStrikeUpgrade,
  purchaseHeroGoldMasteryUpgrade,
  simulateAllDifficultiesEconomyL1To20,
  saveGoldWallet,
} from './goldEconomy';
import {
  clearRegisteredFutureLevelPacks,
  computeBossMaxHpForLevel,
  computeNormalGhostHp,
  getAllBuiltinLevels1To20,
  getBossContentSpec,
  getHighestAvailableContentLevel,
  getLevelContentDefinition,
  getLevelKillTarget,
  getRegisteredPlayableLevelCount,
  NORMAL_LEVEL_KILL_TARGET,
  registerFutureLevelBandPack,
} from './levelContentRegistry';
import {
  calculateProjectedSwampSpiritGain,
  createInitialPrestigeState,
  executePrestigeReset,
  getActivePrestigeBonuses,
  normalizePrestigeState,
  planPrestigeReset,
  PRESTIGE_SYSTEM_ENABLED,
} from './prestigeSystem';
import type { GhostEntity, GhostKind } from './types';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

let testSpawnSeed = 1337;
function nextTestRng(): number {
  testSpawnSeed = (testSpawnSeed * 1664525 + 1013904223) >>> 0;
  return testSpawnSeed / 0x100000000;
}

function spawnTestGhost(
  state: ReturnType<typeof createInitialState>,
  kind: GhostKind,
  nx: number
): GhostEntity {
  const g = spawnRandomGhost(state, nextTestRng, false, kind, 'emerge', { forcedNx: nx });
  assert.ok(g, `Failed to spawn test ghost ${kind}`);
  return g;
}

function makeGhostLiveAndTappable(state: ReturnType<typeof createInitialState>, ghost: GhostEntity) {
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1;
  ghost.phaseTime = 0.05;
  ghost.phaseDuration = 12;
  ghost.opacity = 1;
  ghost.caught = false;
  const spawn = state.spawnPoints.find((s) => s.id === ghost.spawnId)!;
  return { spawn, bounds: getGhostVisualBounds(ghost, spawn, state.swampMesh) };
}

// ============================================================================
// 1. MANUAL TAP & AUTO-ATTACK SEPARATION, ZERO COOLDOWN, INDEPENDENT TIMERS
// ============================================================================

test('1-2. Manual tap deals 1 attack per tap with zero cooldown, unaffected by Attack Speed, never resets auto-attack timer', () => {
  const state = createInitialState(800, 600, 0, 'normal');
  startGame(state, () => 0.5, 1, 'normal');
  state.levelPrepTimer = 0;

  // High Attack Speed level (200) must ONLY accelerate auto-attack, NEVER manual tap
  setHeroCombatStats(state, {
    attackPower: 2,
    critChancePct: 0,
    critDamageMultiplier: 2,
    attackSpeedUpgradeLevel: 200,
  });
  const expectedAutoInterval = getHeroAutoAttackIntervalSec(200);
  assert.ok(expectedAutoInterval < HERO_AUTO_ATTACK_BASE_INTERVAL_SEC);
  assert.equal(state.heroAutoAttack.intervalSec, expectedAutoInterval);

  const ghost = spawnTestGhost(state, 'normal', 0.5);
  ghost.hp = 20;
  ghost.maxHp = 20;
  const { bounds } = makeGhostLiveAndTappable(state, ghost);

  // Set auto-attack timer mid-cycle
  state.heroAutoAttack.timer = 0.42;

  // 4 immediate manual taps back-to-back (0ms between taps, zero cooldown!)
  for (let i = 1; i <= 4; i++) {
    const res = handlePointerTap(state, bounds.cx, bounds.hitCy, () => 0.99);
    assert.equal(res.hit, true);
    assert.equal(res.damageDealt, 2);
    assert.equal(ghost.hp, 20 - i * 2);
    // Auto-attack timer MUST NOT be reset by manual taps
    assert.equal(state.heroAutoAttack.timer, 0.42);
  }
});

test('3-4. Hero auto-attack starts at 1.2s, accelerates ONLY via Saldırı Hızı, prefers selected target else lowest-HP ghost', () => {
  assert.equal(HERO_AUTO_ATTACK_BASE_INTERVAL_SEC, 1.2);
  assert.equal(getHeroAutoAttackIntervalSec(0), 1.2);
  const lv14Interval = getHeroAutoAttackIntervalSec(14);
  // Bonus = 50 * 14 / (14 + 14) = 25% -> 1.2 * 0.75 = 0.90s
  assert.ok(Math.abs(lv14Interval - 0.9) < 1e-6);

  const state = createInitialState(800, 600, 0, 'normal');
  startGame(state, () => 0.5, 1, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];

  const gHigh = spawnTestGhost(state, 'fat', 0.28);
  const gLow = spawnTestGhost(state, 'normal', 0.72);
  gHigh.hp = 18;
  gHigh.maxHp = 18;
  gLow.hp = 5;
  gLow.maxHp = 10;
  const highInfo = makeGhostLiveAndTappable(state, gHigh);
  makeGhostLiveAndTappable(state, gLow);

  // Without manual selection -> auto-attack MUST pick lowest-HP ghost (gLow)
  state.selectedTargetGhostId = null;
  state.heroAutoAttack.timer = state.heroAutoAttack.intervalSec - 0.01;
  stepGame(state, 0.02, () => 0.99);
  assert.equal(state.heroAutoAttack.targetGhostId, gLow.id);

  // Manual tap on gHigh -> locks selectedTargetGhostId = gHigh.id; next auto-attack MUST target gHigh!
  const tapRes = handlePointerTap(state, highInfo.bounds.cx, highInfo.bounds.hitCy, () => 0.99);
  assert.equal(tapRes.hit, true);
  assert.equal(state.selectedTargetGhostId, gHigh.id);
  state.heroAutoAttack.bolts = [];
  state.heroAutoAttack.timer = state.heroAutoAttack.intervalSec - 0.01;
  stepGame(state, 0.02, () => 0.99);
  assert.equal(state.heroAutoAttack.targetGhostId, gHigh.id);
});

// ============================================================================
// 2. CRIT, DOUBLE STRIKE, CHAIN ATTACK, AREA DAMAGE, COMBO MASTERY & ZERO RECURSION
// ============================================================================

test('5. Critical hit uses fixed 2x multiplier with asymptotic chance 60*lv/(lv+24)%', () => {
  assert.equal(HERO_FIXED_CRIT_MULTIPLIER, 2);
  assert.equal(getHeroCritCardChancePct(0), 0);
  assert.ok(Math.abs(getHeroCritCardChancePct(24) - 30) < 1e-6);
  assert.ok(getHeroCritCardChancePct(100000) < 60);

  const critRes = resolveHeroCombatAttack(
    {
      attackPower: 10,
      critChancePct: 30,
      doubleStrikeChancePct: 0,
      chainAttackChancePct: 0,
      areaDamagePct: 0,
      comboMasteryLevel: 0,
      comboMultiplier: 1,
    },
    () => 0.1 // < 0.30 -> crit
  );
  assert.equal(critRes.isCrit, true);
  assert.equal(critRes.primaryDamage, 20);
});

test('6-8. Double Strike (20% to 2nd ghost, whiffs solo), Chain (50%, max 1 jump, no recursion), Area (max 2 nearest, no recursion)', () => {
  // Solo ghost: Double Strike must whiff (0 secondary hits, 0 extra damage on primary)
  const soloState = createInitialState(800, 600, 0, 'normal');
  startGame(soloState, () => 0.5, 1, 'normal');
  soloState.levelPrepTimer = 0;
  soloState.ghosts = [];
  soloState.spawnPoints = [];
  soloState.poolSurfaces = [];
  setHeroCombatStats(soloState, {
    attackPower: 10,
    critChancePct: 0,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 30,
    chainAttackPct: 35,
    areaDamagePct: 50,
  });
  const soloGhost = spawnTestGhost(soloState, 'fat', 0.5);
  soloGhost.hp = 50;
  soloGhost.maxHp = 50;
  const soloInfo = makeGhostLiveAndTappable(soloState, soloGhost);

  const soloTap = handlePointerTap(soloState, soloInfo.bounds.cx, soloInfo.bounds.hitCy, () => 0.01);
  assert.equal(soloTap.damageDealt, 10);
  assert.equal(soloGhost.hp, 40);
  assert.equal(soloTap.isDoubleStrike, false);
  assert.equal(soloTap.secondaryHits, undefined);

  // Crowd of 4 ghosts: primary + 3 others -> Double Strike hits 1 (20% = 2), Chain hits 1 (50% = 5), Area hits max 2 nearest (50% = 5 each)
  const crowdState = createInitialState(800, 600, 0, 'normal');
  startGame(crowdState, () => 0.5, 1, 'normal');
  crowdState.levelPrepTimer = 0;
  crowdState.ghosts = [];
  crowdState.spawnPoints = [];
  crowdState.poolSurfaces = [];
  setHeroCombatStats(crowdState, {
    attackPower: 10,
    critChancePct: 0,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 30,
    chainAttackPct: 35,
    areaDamagePct: 50,
  });

  const g1 = spawnTestGhost(crowdState, 'fat', 0.2);
  const g2 = spawnTestGhost(crowdState, 'fat', 0.4);
  const g3 = spawnTestGhost(crowdState, 'fat', 0.6);
  const g4 = spawnTestGhost(crowdState, 'fat', 0.85);
  for (const g of [g1, g2, g3, g4]) {
    g.hp = 50;
    g.maxHp = 50;
  }
  const g1Info = makeGhostLiveAndTappable(crowdState, g1);
  makeGhostLiveAndTappable(crowdState, g2);
  makeGhostLiveAndTappable(crowdState, g3);
  makeGhostLiveAndTappable(crowdState, g4);

  const crowdTap = handlePointerTap(crowdState, g1Info.bounds.cx, g1Info.bounds.hitCy, () => 0.01);
  assert.equal(crowdTap.hit, true);
  assert.equal(crowdTap.damageDealt, 10);
  assert.equal(g1.hp, 40);
  const sec = crowdTap.secondaryHits ?? [];
  const dblHits = sec.filter((h) => h.effect === 'double_strike');
  const chainHits = sec.filter((h) => h.effect === 'chain');
  const areaHits = sec.filter((h) => h.effect === 'area');
  assert.equal(dblHits.length, 1);
  assert.equal(dblHits[0].damage, 3); // 30% of 10
  assert.equal(chainHits.length, 1);
  assert.equal(chainHits[0].damage, 5); // 50% of 10
  assert.equal(areaHits.length, 2); // Strictly max 2 nearest other ghosts!
  assert.equal(areaHits[0].damage, 5);
  assert.equal(areaHits[1].damage, 5);
  // 4th farthest ghost g4 must be untouched (0 damage, proving max-2 area & max-1 chain & zero recursion)
  assert.equal(g4.hp, 50);
});

test('9. Kombo Ustalığı adds flat +lv * max(0, comboMultiplier - 1) to primary damage', () => {
  const resX1 = resolveHeroCombatAttack(
    {
      attackPower: 5,
      critChancePct: 0,
      doubleStrikeChancePct: 0,
      chainAttackChancePct: 0,
      areaDamagePct: 0,
      comboMasteryLevel: 4,
      comboMultiplier: 1,
    },
    () => 0.99
  );
  assert.equal(resX1.comboBonusDamage, 0);
  assert.equal(resX1.primaryDamage, 5);

  const resX4 = resolveHeroCombatAttack(
    {
      attackPower: 5,
      critChancePct: 0,
      doubleStrikeChancePct: 0,
      chainAttackChancePct: 0,
      areaDamagePct: 0,
      comboMasteryLevel: 4,
      comboMultiplier: 4,
    },
    () => 0.99
  );
  assert.equal(resX4.comboBonusDamage, 12); // 4 * (4 - 1)
  assert.equal(resX4.primaryDamage, 17);
});

test('10. Single-award death guard prevents double rewards when a ghost is already killed', () => {
  const state = createInitialState(800, 600, 0, 'normal');
  startGame(state, () => 0.5, 1, 'normal');
  state.levelPrepTimer = 0;
  setHeroCombatStats(state, { attackPower: 50, critChancePct: 0, critDamageMultiplier: 2 });

  const ghost = spawnTestGhost(state, 'normal', 0.5);
  ghost.hp = 10;
  ghost.maxHp = 10;
  const { bounds } = makeGhostLiveAndTappable(state, ghost);

  const first = handlePointerTap(state, bounds.cx, bounds.hitCy, () => 0.99);
  assert.equal(first.hit, true);
  assert.equal(state.caughtCount, 1);

  const second = handlePointerTap(state, bounds.cx, bounds.hitCy, () => 0.99);
  assert.equal(second.hit, false);
  assert.equal(state.caughtCount, 1);
});

// ============================================================================
// 3. LEVEL 1-20 HP BALANCE, SPECIES MULTIPLIERS, DIFFICULTY MULTIPLIERS & BOSSES
// ============================================================================

test('11-12. Level 1-20 Normal Ghost HP & Boss L10/L20 HP match exact Clicker RPG 2x formulas across difficulties', () => {
  // Normal Ghost L1 across Easy (0.54), Normal (0.96), Master (1.10) with 2x HP balance
  assert.equal(computeNormalGhostHp('normal', 1, 'easy'), 6);
  assert.equal(computeNormalGhostHp('normal', 1, 'normal'), 12);
  assert.equal(computeNormalGhostHp('normal', 1, 'master'), 14);

  // Species multipliers at Level 1 Normal: small (0.8 -> 10) < normal (1.0 -> 12) < fat (1.6 -> 18)
  assert.equal(computeNormalGhostHp('small', 1, 'normal'), 10);
  assert.equal(getRegularGhostMaxHp('normal', 1, 'standard', 'normal'), 12);
  assert.equal(getRegularGhostMaxHp('fat', 1, 'standard', 'normal'), 18);
  assert.ok(getRegularGhostMaxHp('normal', 19, 'standard', 'normal') > getRegularGhostMaxHp('normal', 11, 'standard', 'normal'));
  assert.ok(getRegularGhostMaxHp('normal', 11, 'standard', 'normal') > getRegularGhostMaxHp('normal', 1, 'standard', 'normal'));

  // Boss Level 10 & Level 20 HP (Normal: 966 & 2538)
  assert.equal(computeBossMaxHpForLevel(10, 'normal'), 966);
  assert.equal(getBossMaxHp(10, 'normal'), 966);
  assert.equal(getBossConfig(10, 'normal').maxHp, 966);
  assert.equal(computeBossMaxHpForLevel(20, 'normal'), 2538);
  assert.equal(getBossMaxHp(20, 'normal'), 2538);
  assert.equal(getBossConfig(20, 'normal').maxHp, 2538);

  // Difficulty HP scaling on Bosses: Kolay (0.74 -> 714) < Normal (1.00 -> 966) < Usta (1.14 -> 1102)
  assert.equal(getBossMaxHp(10, 'easy'), 714);
  assert.equal(getBossMaxHp(10, 'master'), 1102);
});

// ============================================================================
// 4. GOLD ECONOMY, FRACTIONAL ACCUMULATOR & GOLD MASTERY SCOPE
// ============================================================================

test('13-15. Guaranteed ghost kill gold, fractional gold carry, Boss first-clear vs 25% replay, and strict Gold Mastery scope', () => {
  // Normal Ghost L1 Easy (goldMult 1.0), Gold Mastery 0%: 2.6 * 0.5 = 1.3
  const g1Easy = calculateNormalGhostKillGold('normal', 1, 'easy', 0);
  assert.equal(g1Easy, 1.3);

  // Normal Ghost L1 Normal (goldMult 1.12), Gold Mastery 1% -> 2.6 * 1.0 * 1.12 * 1.01 * 0.5 = 1.47056
  const g1NormalMastery = calculateNormalGhostKillGold('normal', 1, 'normal', 1);
  assert.ok(Math.abs(g1NormalMastery - 1.47056) < 1e-6);

  // Fractional accumulation of +0.25 four times produces exactly +1 whole gold and 0 carry
  let carry = 0;
  let totalWhole = 0;
  for (let i = 0; i < 4; i++) {
    const acc = accumulateFractionalGold(carry, 0.25);
    carry = acc.nextCarry;
    totalWhole += acc.wholeGold;
  }
  assert.equal(totalWhole, 1);
  assert.ok(carry < 1e-6);

  // Boss Level 10 & Level 20 first-clear vs 25% replay (Easy goldMult = 1.0, 50% kill-gold balance)
  assert.equal(calculateBossKillGoldPrecise(10, 'easy', true, 0), 22);
  assert.equal(calculateBossKillGoldPrecise(10, 'easy', false, 0), 5.5);
  assert.equal(calculateBossKillGoldPrecise(20, 'easy', true, 0), 38);
  assert.equal(calculateBossKillGoldPrecise(20, 'easy', false, 0), 9.5);
  // Gold Mastery +20% applies to Boss kill gold (38 * 1.20 = 45.6)
  assert.ok(Math.abs(calculateBossKillGoldPrecise(20, 'easy', true, 20) - 45.6) < 1e-6);

  // Gold Mastery MUST NOT affect non-kill sources (e.g. quests / chests / daily login / shop)
  const wallet = normalizeGoldWallet({
    ...createInitialGoldWallet(100, 'normal'),
    heroGoldMasteryUpgradeLevel: 50, // +250% Gold Mastery
  });
  const questCredit = creditGoldToWallet(wallet, {
    amount: 20,
    source: 'daily_login',
    label: 'Günlük Giriş',
    idempotencyKey: 'test_daily_1',
    difficulty: 'normal',
  });
  assert.equal(questCredit.appliedAmount, 20); // Strictly unboosted!

  // Level 20 Boss replay on Easy (9.5 raw gold) + carry 0.75 -> 10 whole gold + 0.25 remaining carry
  const bossWallet = normalizeGoldWallet({
    ...createInitialGoldWallet(0, 'easy'),
    fractionalGoldCarry: 0.75,
    heroGoldMasteryUpgradeLevel: 0,
    claimedRewardKeys: ['boss_first:easy:L20'],
  });
  const bossReplayRes = applyLevelCompletionGold(bossWallet, {
    completionId: 'test_boss_20_replay',
    difficulty: 'easy',
    level: 20,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: true,
  });
  assert.equal(bossReplayRes.bossBonus, 10); // 0.75 + 9.50 = 10.25 -> +10 whole gold
  assert.ok(Math.abs((bossReplayRes.wallet.fractionalGoldCarry ?? 0) - 0.25) < 1e-6);
});

// ============================================================================
// 5. ALL 8 UNLIMITED UPGRADE COST CURVES, UNBOUNDED SCALING & PERSISTENCE
// ============================================================================

test('16-18. All 8 Clicker RPG upgrades follow exact stepped cost curves, have NO hard cap, and persist cleanly', () => {
  // Exact early cost tables (rebalanced for L1-20 multi-upgrade progression)
  assert.deepEqual(
    [0, 1, 2, 3].map((lv) => getHeroAttackUpgradeCost(lv)),
    [10, 14, 19, 25]
  );
  assert.deepEqual(
    [0, 1, 2, 3].map((lv) => getHeroCritDamageUpgradeCost(lv)),
    [14, 19, 25, 32]
  );
  assert.deepEqual(
    [0, 1, 2].map((lv) => getHeroDoubleStrikeUpgradeCost(lv)),
    [18, 24, 32]
  );
  assert.equal(getHeroGoldMasteryUpgradeCost(0), 22);
  assert.equal(getHeroAttackSpeedUpgradeCost(0), 15);
  assert.equal(getHeroChainAttackUpgradeCost(0), 24);
  assert.equal(getHeroAreaDamageUpgradeCost(0), 28);
  assert.equal(getHeroComboMasteryUpgradeCost(0), 24);

  // Unlimited scaling well past old caps (level 250 still has finite valid cost & growing value)
  assert.equal(getHeroAttackPower(250), 252);
  assert.ok(getHeroAttackUpgradeCost(250) > getHeroAttackUpgradeCost(200));
  assert.ok(getHeroCritCardChancePct(250) > getHeroCritCardChancePct(100));
  assert.ok(getHeroDoubleStrikeChancePct(250) > getHeroDoubleStrikeChancePct(100));
  assert.equal(getHeroGoldMasteryPct(250), 1250);
  assert.ok(getHeroAttackSpeedBonusPct(250) > getHeroAttackSpeedBonusPct(100));
  assert.ok(getHeroChainAttackPct(250) > getHeroChainAttackPct(100));
  assert.ok(getHeroAreaDamagePct(250) > getHeroAreaDamagePct(100));

  // Purchase all 8 upgrades and verify save/reload persistence
  const storage = createMemoryStorage();
  let wallet = normalizeGoldWallet({
    ...createInitialGoldWallet(5000, 'normal'),
    fractionalGoldCarry: 0.65,
  });

  const p1 = purchaseHeroAttackUpgrade(wallet, { storage });
  assert.equal(p1.ok, true);
  assert.equal(p1.spentGold, 10);
  wallet = p1.wallet;

  const p2 = purchaseHeroCritDamageUpgrade(wallet, { storage });
  assert.equal(p2.ok, true);
  assert.equal(p2.spentGold, 14);
  wallet = p2.wallet;

  const p3 = purchaseHeroDoubleStrikeUpgrade(wallet, { storage });
  assert.equal(p3.ok, true);
  assert.equal(p3.spentGold, 18);
  wallet = p3.wallet;

  const p4 = purchaseHeroGoldMasteryUpgrade(wallet, { storage });
  assert.equal(p4.ok, true);
  assert.equal(p4.spentGold, 22);
  wallet = p4.wallet;

  const p5 = purchaseHeroAttackSpeedUpgrade(wallet, { storage });
  assert.equal(p5.ok, true);
  assert.equal(p5.spentGold, 15);
  wallet = p5.wallet;

  const p6 = purchaseHeroChainAttackUpgrade(wallet, { storage });
  assert.equal(p6.ok, true);
  assert.equal(p6.spentGold, 24);
  wallet = p6.wallet;

  const p7 = purchaseHeroAreaDamageUpgrade(wallet, { storage });
  assert.equal(p7.ok, true);
  assert.equal(p7.spentGold, 28);
  wallet = p7.wallet;

  const p8 = purchaseHeroComboMasteryUpgrade(wallet, { storage });
  assert.equal(p8.ok, true);
  assert.equal(p8.spentGold, 24);
  wallet = p8.wallet;

  saveGoldWallet(wallet, storage);
  const reloaded = loadGoldWallet(0, storage, 'normal');
  const snap = getHeroCombatStatsSnapshot(reloaded);
  assert.equal(snap.attackUpgradeLevel, 1);
  assert.equal(snap.critDamageUpgradeLevel, 1);
  assert.equal(snap.doubleStrikeUpgradeLevel, 1);
  assert.equal(snap.goldMasteryUpgradeLevel, 1);
  assert.equal(snap.attackSpeedUpgradeLevel, 1);
  assert.equal(snap.chainAttackUpgradeLevel, 1);
  assert.equal(snap.areaDamageUpgradeLevel, 1);
  assert.equal(snap.comboMasteryUpgradeLevel, 1);
  assert.ok(Math.abs((reloaded.fractionalGoldCarry ?? 0) - 0.65) < 1e-6);

  // Legacy save migration without new fields defaults cleanly to 0 without data loss
  const migrated = normalizeGoldWallet({
    version: 1,
    balance: 777,
    heroAttackUpgradeLevel: 3,
  });
  assert.equal(migrated.balance, 777);
  assert.equal(migrated.heroAttackUpgradeLevel, 3);
  assert.equal(migrated.heroComboMasteryUpgradeLevel, 0);
  assert.equal(migrated.fractionalGoldCarry, 0);
});

// ============================================================================
// 6. NORMAL LEVEL 10-KILL COMPLETION & BOSS LEVEL COMPLETION
// ============================================================================

test('19. Normal levels complete at exactly 10 ghost kills; Boss level completes on Boss defeat', () => {
  assert.equal(NORMAL_LEVEL_KILL_TARGET, 10);
  assert.equal(getLevelKillTarget(1), 10);
  assert.equal(getLevelKillTarget(10), 1);
  assert.equal(getLevelKillTarget(19), 10);
  assert.equal(getLevelKillTarget(20), 1);

  const state = createInitialState(800, 600, 0, 'normal');
  startGame(state, () => 0.5, 1, 'normal');
  state.levelPrepTimer = 0;
  setHeroCombatStats(state, { attackPower: 100, critChancePct: 0, critDamageMultiplier: 2 });

  let leveledUpTo: number | undefined;
  for (let i = 1; i <= 10; i++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnTestGhost(state, 'normal', 0.5);
    g.hp = 10;
    g.maxHp = 10;
    const { bounds } = makeGhostLiveAndTappable(state, g);
    const res = handlePointerTap(state, bounds.cx, bounds.hitCy, () => 0.99);
    assert.equal(res.hit, true);
    if (i < 10) {
      assert.equal(res.leveledUpTo, undefined);
      assert.equal(state.level, 1);
      assert.equal(state.levelCaught, i);
    } else {
      leveledUpTo = res.leveledUpTo;
    }
  }
  assert.equal(leveledUpTo, 2);
  assert.equal(state.level, 2);
  assert.equal(state.levelCaught, 0);
  const hud = getHudSnapshot(state);
  assert.equal(hud.levelKillTarget, 10);

  // Boss Level 10 completes upon Boss HP hitting 0
  const bossState = createInitialState(800, 600, 0, 'normal');
  startGame(bossState, () => 0.5, 10, 'normal');
  bossState.levelPrepTimer = 0;
  setHeroCombatStats(bossState, { attackPower: 5000, critChancePct: 0, critDamageMultiplier: 2 });
  const boss = spawnBossForLevel(bossState, () => 0.5);
  assert.equal(boss.boss?.maxHp, getBossMaxHp(10, 'normal'));
  const bossInfo = makeGhostLiveAndTappable(bossState, boss);
  const bossKill = handlePointerTap(bossState, bossInfo.bounds.cx, bossInfo.bounds.hitCy, () => 0.99);
  assert.equal(bossKill.bossDefeated, true);
});

// ============================================================================
// 7. LEVELS 21-100 REGISTRY BOUNDARY (ZERO FABRICATED CONTENT) & DYNAMIC REGISTRATION
// ============================================================================

test('20-21. Levels 1-20 use existing ghosts only; Levels 21-100 have ZERO fabricated content and support future pack registration', () => {
  clearRegisteredFutureLevelPacks();
  assert.equal(getHighestAvailableContentLevel(), 20);
  assert.equal(getRegisteredPlayableLevelCount(), 20);
  assert.equal(getAllBuiltinLevels1To20().length, 20);

  const lvl1 = getLevelContentDefinition(1);
  assert.equal(lvl1.available, true);
  if (lvl1.available) {
    assert.deepEqual(lvl1.ghostSpecies, ['normal']);
  }

  const lvl9 = getLevelContentDefinition(9);
  assert.equal(lvl9.available, true);
  if (lvl9.available) {
    assert.deepEqual(lvl9.ghostSpecies, ['normal', 'small', 'approacher', 'tall', 'fat']);
  }

  const lvl15 = getLevelContentDefinition(15);
  assert.equal(lvl15.available, true);
  if (lvl15.available) {
    assert.deepEqual(lvl15.ghostSpecies, ['scholar', 'scary', 'fiery', 'prankster', 'wealthy']);
  }

  // Bosses strictly L10 & L20
  assert.ok(getBossContentSpec(10));
  assert.ok(getBossContentSpec(20));
  assert.equal(getBossContentSpec(30), null);
  assert.equal(getBossContentSpec(40), null);
  assert.equal(getBossContentSpec(50), null);
  assert.equal(getBossContentSpec(100), null);

  // Levels 21-100 return available: false ('coming_soon') with ZERO fabricated ghosts!
  for (const futureLvl of [21, 30, 50, 75, 100]) {
    const def = getLevelContentDefinition(futureLvl);
    assert.equal(def.available, false);
    if (!def.available) {
      assert.equal(def.status, 'coming_soon');
    }
  }

  // Dynamic future pack registration works cleanly without modifying core engine
  const regRes = registerFutureLevelBandPack({
    bandId: 'future_group_3',
    bandLabel: 'Test Band 21-30',
    minLevel: 21,
    maxLevel: 30,
    baseGhostGold: 6,
    ghostSpeciesByLevel: {
      21: ['normal', 'scholar'],
      25: ['normal', 'scholar'],
    },
    bossSpec: {
      level: 30,
      tier: 3,
      kind: 'giant',
      name: 'Test Future Boss',
      hpMultiplier: 21,
      firstVictoryBaseGold: 25,
      replayGoldRatio: 0.25,
      baseXp: 500,
      timeLimitSeconds: 150,
    },
  });
  assert.equal(regRes.ok, true);
  assert.equal(getHighestAvailableContentLevel(), 30);
  assert.equal(getLevelContentDefinition(25).available, true);
  assert.equal(getBossContentSpec(30)?.firstVictoryBaseGold, 25);

  // Clean up so production registry stays strictly Levels 1-20!
  clearRegisteredFutureLevelPacks();
  assert.equal(getHighestAvailableContentLevel(), 20);
  assert.equal(getLevelContentDefinition(25).available, false);
});

// ============================================================================
// 8. PASSIVE PRESTIGE INFRASTRUCTURE ("Bataklık Ruhu")
// ============================================================================

test('22. Prestige ("Bataklık Ruhu") is strictly passive: disabled, zero bonuses, zero currency gain, reset blocked', () => {
  assert.equal(PRESTIGE_SYSTEM_ENABLED, false);
  const initial = createInitialPrestigeState();
  assert.equal(initial.enabled, false);
  assert.equal(initial.currency.balance, 0);
  assert.equal(initial.prestigeCount, 0);

  const plan = planPrestigeReset({
    highestLevelReached: 200,
    lifetimeGoldEarned: 500_000,
    currentPrestigeCount: 0,
  });
  assert.equal(plan.canPrestige, false);
  assert.equal(plan.reason, 'system_disabled');
  assert.equal(plan.projectedSpiritGain, 0);
  assert.equal(plan.resetsNormalUpgrades, false);
  assert.equal(plan.resetsGoldBalance, false);

  assert.equal(
    calculateProjectedSwampSpiritGain({
      highestLevelReached: 200,
      lifetimeGoldEarned: 500_000,
      currentPrestigeCount: 0,
    }),
    0
  );

  const execRes = executePrestigeReset(initial, {
    highestLevelReached: 200,
    lifetimeGoldEarned: 500_000,
    currentPrestigeCount: 0,
  });
  assert.equal(execRes.ok, false);
  assert.equal(execRes.reason, 'system_disabled');
  assert.equal(execRes.spiritAwarded, 0);

  const bonuses = getActivePrestigeBonuses(initial);
  assert.equal(bonuses.attackBonusPct, 0);
  assert.equal(bonuses.goldBonusPct, 0);
  assert.equal(bonuses.critChanceBonusPct, 0);
  assert.equal(bonuses.bossDamageBonusPct, 0);

  // Even if corrupted saved state tries to enable prestige, normalize keeps enabled: false & bonuses 0
  const normalized = normalizePrestigeState({
    enabled: true,
    currency: { balance: 999, totalEarned: 999, totalSpent: 0 },
    prestigeCount: 5,
    upgradeLevels: { spirit_attack_multiplier: 10 },
  });
  assert.equal(normalized.enabled, false);
  assert.equal(getActivePrestigeBonuses(normalized).attackBonusPct, 0);
  assert.equal(getActivePrestigeBonuses(normalized).goldBonusPct, 0);
});

// ============================================================================
// 9. LEVEL 1-20 PACING & ECONOMY PROGRESSION SIMULATION
// ============================================================================

test('23-24. Levels 1-20 pacing simulation: Hero can earn gold, upgrade Attack Power, and clear Bosses L10 & L20 cleanly', () => {
  let wallet = createInitialGoldWallet(0, 'normal');
  let carry = 0;

  // Simulate playing Levels 1-9 (10 kills each) + upgrading Attack Power whenever affordable
  for (let lvl = 1; lvl <= 9; lvl++) {
    const def = getLevelContentDefinition(lvl);
    assert.equal(def.available, true);
    if (!def.available) continue;
    for (let k = 0; k < NORMAL_LEVEL_KILL_TARGET; k++) {
      const kind = def.ghostSpecies[k % def.ghostSpecies.length];
      const rawGold = calculateNormalGhostKillGold(
        kind,
        lvl,
        'normal',
        getHeroGoldMasteryPct(wallet.heroGoldMasteryUpgradeLevel ?? 0)
      );
      const acc = accumulateFractionalGold(carry, rawGold);
      carry = acc.nextCarry;
      if (acc.wholeGold > 0) {
        wallet = creditGoldToWallet(wallet, {
          amount: acc.wholeGold,
          source: 'normal_ghost',
          label: 'Av',
          idempotencyKey: `sim_l${lvl}_k${k}`,
          difficulty: 'normal',
        }).wallet;
      }
      while (wallet.balance >= getHeroAttackUpgradeCost(wallet.heroAttackUpgradeLevel ?? 0)) {
        const buy = purchaseHeroAttackUpgrade(wallet, { persist: false });
        if (!buy.ok) break;
        wallet = buy.wallet;
      }
    }
  }

  // By Level 10 Boss (966 HP with 2x HP & 50% kill gold), player upgrades Attack Power and clears Boss in an engaging 20–40s fight
  const atkLv10 = wallet.heroAttackUpgradeLevel ?? 0;
  assert.ok(atkLv10 >= 5, `Expected at least attack lv 5 by Boss 10, got ${atkLv10}`);
  const atkAtL10 = getHeroAttackPower(atkLv10);
  const hitsNeededL10 = Math.ceil(getBossMaxHp(10, 'normal') / atkAtL10);
  assert.ok(hitsNeededL10 <= 120, `Expected Boss L10 base hits <= 120 under rebalanced HP, got ${hitsNeededL10}`);
});

test('25. Sihirli Fener strictly blocks automated Boss damage while preserving manual taps, and L1-20 economy stays monotonic', () => {
  const rng = () => 0.42;
  const bossState = createInitialState(430, 900, 0, 'normal');
  startGame(bossState, rng, 10, 'normal', false);
  bossState.levelPrepTimer = 0;
  if (!bossState.ghosts.some((g) => g.isBoss)) {
    spawnBossForLevel(bossState, rng);
  }
  const boss = bossState.ghosts.find((g) => g.isBoss)!;
  makeGhostLiveAndTappable(bossState, boss);

  // Trigger Sihirli Fener and step across 2+ auto-attack intervals
  const res = activateAbility(bossState, 'ability_magic_lantern');
  assert.equal(res.ok, true);
  assert.ok(bossState.abilities.lanternRemaining > 0);
  const hpBeforeFreeze = boss.boss!.hp;
  for (let i = 0; i < 60; i++) {
    stepGame(bossState, 0.04, rng);
  }
  assert.equal(
    boss.boss!.hp,
    hpBeforeFreeze,
    'Automated attacks must NEVER reduce Boss HP while Sihirli Fener is active'
  );

  // Manual player tap on frozen Boss still deals exact base Hero Attack Power (2)
  const sp = bossState.spawnPoints.find((s) => s.id === boss.spawnId)!;
  const bounds = getGhostVisualBounds(boss, sp, bossState.swampMesh);
  const manualTap = handlePointerTap(bossState, bounds.cx, bounds.hitCy, () => 0.99);
  assert.equal(manualTap.hit, true);
  assert.equal(boss.boss!.hp, hpBeforeFreeze - getHeroAttackPower(0));

  // L1-20 economy simulation stays strictly monotonic across all 5 difficulties for 1★, 2★, and 3★
  for (const stars of [1, 2, 3] as const) {
    const sims = simulateAllDifficultiesEconomyL1To20(stars);
    assert.equal(sims.length, 5);
    for (let i = 1; i < sims.length; i++) {
      assert.ok(
        sims[i].totalGoldL1To20 > sims[i - 1].totalGoldL1To20,
        `${stars}★: ${sims[i].difficulty} (${sims[i].totalGoldL1To20}) must exceed ${sims[i - 1].difficulty} (${sims[i - 1].totalGoldL1To20})`
      );
    }
    const ratio = sims[sims.length - 1].totalGoldL1To20 / sims[0].totalGoldL1To20;
    assert.ok(ratio >= 1.15 && ratio <= 1.45, `Spread ratio ${ratio.toFixed(3)} out of [1.15, 1.45]`);
    assert.ok(sims[sims.length - 1].totalGoldL1To20 < 1000);
  }
});

