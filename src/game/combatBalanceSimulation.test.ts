import assert from 'node:assert/strict';
import test from 'node:test';
import { getBossMaxHp } from './boss';
import { runFullBalanceSimulation } from './combatBalanceSimulation';
import { getDifficultyProfile, getMaxEscapedGhosts } from './difficulty';
import {
  createInitialState,
  handlePointerTap,
  setHeroCombatStats,
  spawnBossForLevel,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import {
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
  getHeroComboMasteryBonusDamage,
  getHeroComboMasteryUpgradeCost,
  getHeroCritCardChancePct,
  getHeroCritDamageMultiplier,
  getHeroCritDamageUpgradeCost,
  getHeroDoubleStrikeChancePct,
  getHeroDoubleStrikeUpgradeCost,
  getHeroGoldMasteryPct,
  getHeroGoldMasteryUpgradeCost,
} from './heroAttack';
import {
  BOSS_HP_BALANCE_MULTIPLIER,
  computeBossMaxHpForLevel,
  computeCombatPowerHpScale,
  computeNormalGhostHp,
  getBaseGhostGoldForLevel,
  getExpectedHeroAttackPowerForLevel,
  getLevelKillTarget,
  GHOST_HP_BALANCE_MULTIPLIER,
} from './levelContentRegistry';

test('1. Simulator is strictly deterministic under fixed seed and covers all 3 difficulties x 3 profiles', () => {
  const runA = runFullBalanceSimulation({
    runsPerProfilePerDifficulty: 12,
    seed: 20270101,
    allowOneRevive: false,
  });
  const runB = runFullBalanceSimulation({
    runsPerProfilePerDifficulty: 12,
    seed: 20270101,
    allowOneRevive: false,
  });

  assert.equal(runA.totalRuns, 12 * 3 * 3);
  assert.equal(runA.runsPerDifficulty, 12 * 3);
  assert.deepEqual(runA, runB);
});

test('2. Real engine: manual tap NEVER resets or delays Hero auto-attack timer', () => {
  const state = createInitialState(1000, 700, 0, 'normal');
  startGame(state, () => 0.9, 1, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  setHeroCombatStats(state, {
    attackPower: 2,
    critChancePct: 0,
    critDamageMultiplier: 2,
    attackSpeedUpgradeLevel: 4,
  });

  const ghost = spawnRandomGhost(state, () => 0.9, false, 'normal', 'emerge');
  assert.ok(ghost, 'Ghost should spawn cleanly');
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1;
  ghost.hp = 200;
  ghost.maxHp = 200;

  // Advance partway through the auto-attack cadence
  stepGame(state, 0.35, () => 0.9);
  const timerBeforeTap = state.heroAutoAttack.timer;
  assert.ok(timerBeforeTap > 0.1, 'Auto-attack timer should still be counting down');

  // Execute manual player tap directly on the ghost
  const sp = state.spawnPoints.find((p) => p.id === ghost.spawnId)!;
  const tap = handlePointerTap(state, sp.x, sp.y - 45, () => 0.9);
  assert.equal(tap.hit, true, 'Manual player tap should land on the ghost');
  assert.equal(
    state.heroAutoAttack.timer,
    timerBeforeTap,
    'Manual player tap MUST NOT reset or delay Hero auto-attack timer'
  );
  assert.equal(ghost.hp, 198, 'Manual tap should deal exact Hero Attack Power damage');
});

test('3. Real engine: purchasing Hero upgrades NEVER mutates HP of already-living normal ghosts or Bosses', () => {
  const state = createInitialState(1000, 700, 0, 'normal');
  startGame(state, () => 0.9, 5, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  setHeroCombatStats(state, { attackPower: 3, critChancePct: 0, critDamageMultiplier: 2 });

  const livingNormal = spawnRandomGhost(state, () => 0.9, false, 'normal', 'emerge');
  assert.ok(livingNormal, 'Normal ghost should spawn');
  const hpBeforeUpgrade = livingNormal.hp;
  const maxHpBeforeUpgrade = livingNormal.maxHp;

  // Player buys massive Attack Power upgrades mid-level
  setHeroCombatStats(state, { attackPower: 25, critChancePct: 18, critDamageMultiplier: 2 });
  assert.equal(livingNormal.hp, hpBeforeUpgrade, 'Living ghost HP must NEVER change on upgrade');
  assert.equal(
    livingNormal.maxHp,
    maxHpBeforeUpgrade,
    'Living ghost maxHp must NEVER change on upgrade'
  );

  // Newly spawned ghost reflects spawn-time combat-power cushion
  const nextSpawned = spawnRandomGhost(state, () => 0.9, false, 'normal', 'emerge');
  assert.ok(nextSpawned, 'Next ghost should spawn');
  assert.ok(
    nextSpawned.maxHp > maxHpBeforeUpgrade,
    'Overpowered newly spawned ghost should receive gentle spawn-time HP cushion'
  );
  assert.ok(
    nextSpawned.maxHp < maxHpBeforeUpgrade * 2.1,
    'Spawn-time HP cushion must stay sub-linear so upgrades always speed up kills'
  );

  // Same guarantee for Bosses on Level 10
  startGame(state, () => 0.9, 10, 'normal');
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  setHeroCombatStats(state, { attackPower: 8, critChancePct: 0, critDamageMultiplier: 2 });
  const livingBoss = spawnBossForLevel(state, () => 0.9);
  const bossHpBefore = livingBoss.hp;
  const bossMaxHpBefore = livingBoss.maxHp;

  setHeroCombatStats(state, { attackPower: 30, critChancePct: 0, critDamageMultiplier: 2 });
  assert.equal(livingBoss.hp, bossHpBefore, 'Living Boss HP must NEVER mutate on upgrade');
  assert.equal(livingBoss.maxHp, bossMaxHpBefore, 'Living Boss maxHp must NEVER mutate on upgrade');
  assert.equal(livingBoss.boss?.hp, bossHpBefore);
  assert.equal(livingBoss.boss?.maxHp, bossMaxHpBefore);
});

test('4. Rebalanced Ghost HP, Boss HP, smooth gold curve, and soft combat-power cushion invariants', () => {
  assert.equal(GHOST_HP_BALANCE_MULTIPLIER, 2);
  assert.equal(BOSS_HP_BALANCE_MULTIPLIER, 2);

  // Strict difficulty ordering & monotonic L1-20 progression
  for (let lvl = 1; lvl <= 20; lvl++) {
    const e = computeNormalGhostHp('normal', lvl, 'easy');
    const n = computeNormalGhostHp('normal', lvl, 'normal');
    const m = computeNormalGhostHp('normal', lvl, 'master');
    assert.ok(e < n && n < m, `Difficulty HP ordering violated at L${lvl}: ${e}/${n}/${m}`);
    if (lvl > 1) {
      assert.ok(
        computeNormalGhostHp('normal', lvl, 'normal') >=
          computeNormalGhostHp('normal', lvl - 1, 'normal'),
        `Normal HP must rise monotonically at L${lvl}`
      );
      assert.ok(
        getBaseGhostGoldForLevel(lvl) > getBaseGhostGoldForLevel(lvl - 1),
        `Smooth gold curve must rise strictly monotonically at L${lvl}`
      );
    }
  }

  // Boss HP strictly scales L10 -> L20 and easy < normal < master
  for (const bossLvl of [10, 20]) {
    const be = getBossMaxHp(bossLvl, 'easy');
    const bn = getBossMaxHp(bossLvl, 'normal');
    const bm = getBossMaxHp(bossLvl, 'master');
    assert.ok(be < bn && bn < bm, `Boss L${bossLvl} HP ordering violated: ${be}/${bn}/${bm}`);
  }
  assert.ok(computeBossMaxHpForLevel(20, 'normal') > computeBossMaxHpForLevel(10, 'normal') * 2);

  // Combat-power cushion is 1.0 at/below expected power and sub-linear above
  assert.equal(computeCombatPowerHpScale(10, undefined), 1.0);
  assert.equal(computeCombatPowerHpScale(10, getExpectedHeroAttackPowerForLevel(10)), 1.0);
  assert.equal(computeCombatPowerHpScale(10, 2), 1.0);
  const boosted = computeCombatPowerHpScale(10, getExpectedHeroAttackPowerForLevel(10) * 2);
  assert.ok(boosted > 1.2 && boosted < 1.5, `Expected gentle sub-linear cushion, got ${boosted}`);
  assert.ok(computeCombatPowerHpScale(10, 9999) <= 2.0, 'Cushion must hard-cap at 2.0x');
});

test('5. All 8 unlimited upgrades have balanced L1-20 impact, monotonic costs, and preserved rules', () => {
  // 1. Attack Power
  assert.equal(getHeroAttackPower(0), 2);
  assert.equal(getHeroAttackPower(10), 12);
  assert.equal(getHeroAttackUpgradeCost(0), 10);

  // 2. Fixed 2x Crit with responsive L1-20 curve (60 * lv / (lv + 24))
  assert.equal(getHeroCritDamageMultiplier(0), 2);
  assert.equal(getHeroCritDamageMultiplier(50), 2);
  assert.ok(getHeroCritCardChancePct(1) > 2.0 && getHeroCritCardChancePct(10000) < 60);

  // 3. Double Strike (30 * lv / (lv + 18))
  assert.ok(getHeroDoubleStrikeChancePct(1) > 1.5 && getHeroDoubleStrikeChancePct(10000) < 30);

  // 4. Gold Mastery (+5%/lv, realistic payback on kill gold ONLY)
  assert.equal(getHeroGoldMasteryPct(0), 0);
  assert.equal(getHeroGoldMasteryPct(1), 5);
  assert.equal(getHeroGoldMasteryUpgradeCost(0), 22);
  const baseKillGold = calculateNormalGhostKillGold('normal', 10, 'normal', 0);
  const boostedKillGold = calculateNormalGhostKillGold('normal', 10, 'normal', 20);
  assert.ok(Math.abs(boostedKillGold - baseKillGold * 1.2) < 1e-6);
  const baseBossGold = calculateBossKillGoldPrecise(10, 'normal', true, 0);
  const boostedBossGold = calculateBossKillGoldPrecise(10, 'normal', true, 20);
  assert.ok(Math.abs(boostedBossGold - baseBossGold * 1.2) < 1e-6);

  // 5. Attack Speed (auto-attack ONLY, 1.20s -> 0.60s)
  assert.equal(getHeroAutoAttackIntervalSec(0), 1.2);
  assert.ok(getHeroAttackSpeedBonusPct(5) > 12 && getHeroAttackSpeedBonusPct(10000) < 50);
  assert.ok(getHeroAutoAttackIntervalSec(10000) >= 0.6);

  // 6. Chain Attack (35 * lv / (lv + 16))
  assert.ok(getHeroChainAttackPct(1) > 2.0 && getHeroChainAttackPct(10000) < 35);

  // 7. Area Damage (60 * lv / (lv + 20))
  assert.ok(getHeroAreaDamagePct(1) > 2.5 && getHeroAreaDamagePct(10000) < 60);

  // 8. Combo Mastery (+lv * (comboMult - 1))
  assert.equal(getHeroComboMasteryBonusDamage(3, 1), 0);
  assert.equal(getHeroComboMasteryBonusDamage(3, 5), 12);

  // Strict monotonic costs for all 8 upgrades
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
    for (let lv = 0; lv < 25; lv++) {
      assert.ok(fn(lv + 1) > fn(lv), `Upgrade cost must strictly increase at lv ${lv}`);
    }
  }
});

test('6. Preserved core game rules (3-life escape quotas 40/20/10, 10 kills/normal, Boss L10 & L20) & balanced pacing sanity', () => {
  assert.equal(getMaxEscapedGhosts('easy'), 40);
  assert.equal(getMaxEscapedGhosts('normal'), 20);
  assert.equal(getMaxEscapedGhosts('master'), 10);
  assert.equal(getDifficultyProfile('easy').hpMultiplier < getDifficultyProfile('normal').hpMultiplier, true);
  assert.equal(getDifficultyProfile('normal').hpMultiplier < getDifficultyProfile('master').hpMultiplier, true);

  for (let lvl = 1; lvl <= 20; lvl++) {
    assert.equal(getLevelKillTarget(lvl), lvl % 10 === 0 ? 1 : 10);
  }

  // Quick 40-run/combo pacing verification on real simulator
  const sim = runFullBalanceSimulation({
    runsPerProfilePerDifficulty: 40,
    seed: 20270101,
    allowOneRevive: false,
  });

  const normalActive = sim.results.find((r) => r.difficulty === 'normal' && r.profile === 'active')!;
  const normalAverage = sim.results.find((r) => r.difficulty === 'normal' && r.profile === 'average')!;
  const easyPassive = sim.results.find((r) => r.difficulty === 'easy' && r.profile === 'passive')!;
  const masterActive = sim.results.find((r) => r.difficulty === 'master' && r.profile === 'active')!;
  const masterAverage = sim.results.find((r) => r.difficulty === 'master' && r.profile === 'average')!;

  // Late normal levels MUST NOT collapse to 5-second melts
  assert.ok(normalActive.levels[18].avgDurationSec >= 13.0, 'Normal/Active L19 should not melt under 13s');
  assert.ok(normalActive.avgBoss20Sec >= 15.0, 'Normal/Active Boss 20 should not melt under 15s');
  // Normal/Average should reliably progress and clear L1-20
  assert.ok(normalAverage.fullClearRatePct >= 90, 'Normal/Average should reliably clear L1-20');
  // Easy/Passive should be genuinely playable (major upgrade from 0% baseline)
  assert.ok(easyPassive.avgLevelsCompleted >= 15, 'Easy/Passive should progress deeply into L15-20');
  // Master/Active should be genuinely winnable (up from 0% baseline)
  assert.ok(masterActive.fullClearRatePct >= 90, 'Master/Active should be winnable for active players');
  // Master/Average should clear early & mid levels up to Boss 10 (up from 0.00 levels baseline)
  assert.ok(masterAverage.avgLevelsCompleted >= 9.0, 'Master/Average should clear L1-9+ cleanly');
});
