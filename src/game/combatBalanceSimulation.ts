/**
 * Reproducible Discrete-Event Monte Carlo Combat, Economy & Progression Simulator
 * for Swamp Ghost (Levels 1–20 across Kolay, Normal, Usta & 3 Player Profiles).
 *
 * Uses ONLY real game formulas imported directly from:
 * - `difficulty.ts` (escape quotas, HP/gold multipliers, Boss attack cadence, combo x1..x5)
 * - `levels.ts` (spawn intervals, maxConcurrent, hover/approach durations, characterWeights)
 * - `levelContentRegistry.ts` (computeNormalGhostHp, computeBossMaxHpForLevel, 10-kill target)
 * - `characters.ts` (species hover multipliers)
 * - `heroAttack.ts` (all 8 unlimited upgrades, costs, asymptotic formulas, fractional kill gold)
 * - `goldEconomy.ts` (level clear gold, level milestone gold)
 * - `rewards.ts` (life drop rates, gold drop rates, wealthy bonus coins)
 * - `boss.ts` (Boss HP, Boss encounter mechanics)
 *
 * Strict Simulation Contracts:
 * - Deterministic Mulberry32 PRNG seeded per (seed, difficulty, profile, runIndex).
 * - Manual taps and Hero auto-attack advance on strictly independent clocks.
 * - Purchasing an upgrade NEVER mutates HP of already-living ghosts on screen.
 * - 3-life & escape-quota system preserved verbatim (Kolay 40, Normal 20, Usta 10).
 * - Gold Mastery (+1%/lv) applies ONLY to normal ghost & Boss kill gold.
 */

import { getBossConfig, isBossLevel } from './boss';
import { CHARACTER_KINDS, CHARACTER_REGISTRY } from './characters';
import {
  ACTIVE_DIFFICULTY_ORDER,
  type ActiveDifficultyId,
  getBossAttackProfile,
  getComboMultiplierForStreak,
  getMaxEscapedGhosts,
} from './difficulty';
import {
  calculateLevelClearGold,
  LEVEL_MILESTONE_BASE_GOLD,
} from './goldEconomy';
import {
  accumulateFractionalGold,
  calculateBossKillGoldPrecise,
  calculateNormalGhostKillGold,
  getHeroAreaDamagePct,
  getHeroAreaDamageUpgradeCost,
  getHeroAttackPower,
  getHeroAttackSpeedUpgradeCost,
  getHeroAttackUpgradeCost,
  getHeroAutoAttackIntervalSec,
  getHeroChainAttackPct,
  getHeroChainAttackUpgradeCost,
  getHeroComboMasteryBonusDamage,
  getHeroComboMasteryUpgradeCost,
  getHeroCritCardChancePct,
  getHeroCritDamageUpgradeCost,
  getHeroDoubleStrikeChancePct,
  getHeroDoubleStrikeUpgradeCost,
  getHeroGoldMasteryPct,
  getHeroGoldMasteryUpgradeCost,
  HERO_CHAIN_ATTACK_DAMAGE_RATIO,
  HERO_DOUBLE_STRIKE_SECONDARY_DAMAGE_RATIO,
  HERO_FIXED_CRIT_MULTIPLIER,
} from './heroAttack';
import {
  computeBossMaxHpForLevel,
  computeNormalGhostHp,
  NORMAL_LEVEL_KILL_TARGET,
} from './levelContentRegistry';
import { getLevelConfig, type LevelConfig } from './levels';
import {
  getEffectiveGoldDropRate,
  getGoldDropAmount,
  getLifeDropRate,
  rollWealthyGhostCoins,
} from './rewards';
import type { GhostKind } from './types';

export type PlayerProfileId = 'active' | 'average' | 'passive';
export type UpgradeKey =
  | 'attack'
  | 'crit'
  | 'doubleStrike'
  | 'goldMastery'
  | 'attackSpeed'
  | 'chain'
  | 'area'
  | 'comboMastery';

export const UPGRADE_KEYS: readonly UpgradeKey[] = Object.freeze([
  'attack',
  'crit',
  'doubleStrike',
  'goldMastery',
  'attackSpeed',
  'chain',
  'area',
  'comboMastery',
]);

export interface PlayerProfileSpec {
  readonly id: PlayerProfileId;
  readonly label: string;
  /** Manual taps per second range [min, max] sampled per run */
  readonly manualTapsPerSecRange: readonly [number, number];
  /** Probability a manual tap misses/whiffs (human aiming error or brief pause) */
  readonly manualMissChance: number;
  /** Fraction of runs where player uses a timed helper (Basic 12s from L6+ or Phoenix 3s) */
  readonly timedHelperIntervalSec: number | null;
  /** Upgrade spend priority weights across the 8 upgrades */
  readonly upgradeWeights: Readonly<Record<UpgradeKey, number>>;
}

export const PLAYER_PROFILES: Readonly<Record<PlayerProfileId, PlayerProfileSpec>> = Object.freeze({
  active: {
    id: 'active',
    label: 'Aktif Oyuncu (~5.0 tık/sn)',
    manualTapsPerSecRange: [4.6, 5.4],
    manualMissChance: 0.04,
    timedHelperIntervalSec: null,
    upgradeWeights: {
      attack: 0.38,
      comboMastery: 0.17,
      crit: 0.15,
      area: 0.10,
      chain: 0.08,
      doubleStrike: 0.06,
      attackSpeed: 0.04,
      goldMastery: 0.02,
    },
  },
  average: {
    id: 'average',
    label: 'Ortalama Oyuncu (~3.2 tık/sn)',
    manualTapsPerSecRange: [2.9, 3.5],
    manualMissChance: 0.07,
    timedHelperIntervalSec: null,
    upgradeWeights: {
      attack: 0.28,
      crit: 0.14,
      attackSpeed: 0.13,
      comboMastery: 0.12,
      area: 0.10,
      chain: 0.09,
      doubleStrike: 0.07,
      goldMastery: 0.07,
    },
  },
  passive: {
    id: 'passive',
    label: 'Pasif Oyuncu (~1.0–1.5 tık/sn)',
    manualTapsPerSecRange: [1.0, 1.5],
    manualMissChance: 0.10,
    timedHelperIntervalSec: null,
    upgradeWeights: {
      attack: 0.27,
      attackSpeed: 0.22,
      area: 0.14,
      chain: 0.12,
      goldMastery: 0.09,
      crit: 0.08,
      doubleStrike: 0.05,
      comboMastery: 0.03,
    },
  },
});

export interface SimulationOptions {
  /** Number of runs per (difficulty, profile) pair. Default 33_334 -> 100_002/diff -> 300_006 total */
  readonly runsPerProfilePerDifficulty?: number;
  /** Fixed deterministic master seed */
  readonly seed?: number;
  /** Whether to allow 1 session revive on 3rd life loss (matches real game ad-revive rule) */
  readonly allowOneRevive?: boolean;
  /** Optional override for timed helper interval across runs (e.g. 12s basic helper or 3s Phoenix) */
  readonly helperIntervalSecOverride?: number | null;
  /** Optional custom strategy override for upgrade testing */
  readonly upgradeWeightsOverride?: Readonly<Record<UpgradeKey, number>>;
}

export interface LevelTelemetrySummary {
  readonly level: number;
  readonly isBoss: boolean;
  readonly attempts: number;
  readonly clears: number;
  readonly clearRatePct: number;
  readonly avgDurationSec: number;
  readonly avgKills: number;
  readonly avgEscapes: number;
  readonly avgGoldEarned: number;
  readonly avgGoldSpent: number;
  readonly avgGoldPerMin: number;
  readonly avgSpendPerMin: number;
  readonly avgAttackPower: number;
  readonly avgUpgradesBought: number;
  readonly avgLivesLost: number;
  readonly avgEffectiveDps: number;
}

export interface ProfileDifficultySimResult {
  readonly difficulty: ActiveDifficultyId;
  readonly profile: PlayerProfileId;
  readonly runs: number;
  readonly avgLevelsCompleted: number;
  readonly fullClearRatePct: number;
  readonly avgNormalLevelSec: number;
  readonly avgBoss10Sec: number;
  readonly avgBoss20Sec: number;
  readonly avgEscapesPerRun: number;
  readonly avgLivesLostPerRun: number;
  readonly avgLivesGainedDropsPerRun: number;
  readonly avgRevivesUsedPerRun: number;
  readonly avgTotalGoldEarned: number;
  readonly avgTotalGoldSpent: number;
  readonly avgFinalAttackPower: number;
  readonly avgUpgradeLevels: Readonly<Record<UpgradeKey, number>>;
  readonly hardestLevels: readonly { level: number; failSharePct: number; avgDurationSec: number }[];
  readonly levels: readonly LevelTelemetrySummary[];
}

export interface FullBalanceSimulationReport {
  readonly seed: number;
  readonly totalRuns: number;
  readonly runsPerDifficulty: number;
  readonly allowOneRevive: boolean;
  readonly results: readonly ProfileDifficultySimResult[];
}

/** Fast deterministic Mulberry32 PRNG */
function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PrecomputedLevelTable {
  readonly level: number;
  readonly isBoss: boolean;
  readonly cfg: LevelConfig;
  readonly killTarget: number;
  readonly kinds: readonly GhostKind[];
  readonly cumulativeWeights: readonly number[];
  readonly kindHoverMult: readonly number[];
  readonly kindLifeDropRate: readonly number[];
  readonly kindGoldDropRate: readonly number[];
  readonly kindGoldDropAmount: readonly number[];
  readonly bossMaxHp: number;
  readonly bossAttackCycleSec: number;
  readonly escapeLimit: number;
}

function buildPrecomputedLevels(difficulty: ActiveDifficultyId): readonly PrecomputedLevelTable[] {
  const escapeLimit = getMaxEscapedGhosts(difficulty);
  const bossAtk = getBossAttackProfile(difficulty);
  const bossAttackCycleSec =
    bossAtk.cooldownSec + bossAtk.windupSec + bossAtk.strikeSec + bossAtk.recoverSec;
  const out: PrecomputedLevelTable[] = [];

  for (let level = 1; level <= 20; level++) {
    const cfg = getLevelConfig(level, difficulty);
    const boss = isBossLevel(level);
    const kinds: GhostKind[] = [];
    const cumW: number[] = [];
    let sum = 0;
    for (const k of CHARACTER_KINDS) {
      const w = cfg.characterWeights[k] || 0;
      if (w > 0) {
        sum += w;
        kinds.push(k);
        cumW.push(sum);
      }
    }
    if (sum > 0) {
      for (let i = 0; i < cumW.length; i++) cumW[i] /= sum;
    } else {
      kinds.push('normal');
      cumW.push(1);
    }

    const kindHoverMult = kinds.map((k) => CHARACTER_REGISTRY[k]?.hoverMultiplier ?? 1.0);
    const kindLifeDropRate = kinds.map((k) => getLifeDropRate(k, 'standard'));
    const kindGoldDropRate = kinds.map((k) => getEffectiveGoldDropRate(k, level, 'standard'));
    const kindGoldDropAmount = kinds.map((k) => getGoldDropAmount(k, 'standard'));
    const bossMaxHp = boss ? computeBossMaxHpForLevel(level, difficulty) : 0;

    out.push({
      level,
      isBoss: boss,
      cfg,
      killTarget: boss ? 1 : NORMAL_LEVEL_KILL_TARGET,
      kinds,
      cumulativeWeights: cumW,
      kindHoverMult,
      kindLifeDropRate,
      kindGoldDropRate,
      kindGoldDropAmount,
      bossMaxHp,
      bossAttackCycleSec,
      escapeLimit,
    });
  }
  return out;
}

interface SimGhost {
  kind: GhostKind;
  kindIdx: number;
  hp: number;
  maxHp: number;
  escapeAt: number;
  isBoss: boolean;
}

function getUpgradeCost(key: UpgradeKey, lv: number): number {
  switch (key) {
    case 'attack':
      return getHeroAttackUpgradeCost(lv);
    case 'crit':
      return getHeroCritDamageUpgradeCost(lv);
    case 'doubleStrike':
      return getHeroDoubleStrikeUpgradeCost(lv);
    case 'goldMastery':
      return getHeroGoldMasteryUpgradeCost(lv);
    case 'attackSpeed':
      return getHeroAttackSpeedUpgradeCost(lv);
    case 'chain':
      return getHeroChainAttackUpgradeCost(lv);
    case 'area':
      return getHeroAreaDamageUpgradeCost(lv);
    case 'comboMastery':
      return getHeroComboMasteryUpgradeCost(lv);
  }
}

/**
 * Computes realistic combat power snapshot from current 8 upgrade levels (for dynamic HP evaluation
 * & DPS telemetry).
 */
export function computeSimulatedEffectiveDps(
  upg: Readonly<Record<UpgradeKey, number>>,
  manualTapsPerSec: number,
  avgComboMult: number,
  avgConcurrentTargets: number
): number {
  const atk = getHeroAttackPower(upg.attack);
  const comboBonus = getHeroComboMasteryBonusDamage(upg.comboMastery, avgComboMult);
  const preCrit = atk + comboBonus;
  const critPct = getHeroCritCardChancePct(upg.crit) / 100;
  const avgPrimary = preCrit * (1 + critPct * (HERO_FIXED_CRIT_MULTIPLIER - 1));

  const extraTargets = Math.max(0, avgConcurrentTargets - 1);
  const hasSecond = Math.min(1, extraTargets);
  const splashTargets = Math.min(2, extraTargets);

  const dsMult =
    (getHeroDoubleStrikeChancePct(upg.doubleStrike) / 100) *
    HERO_DOUBLE_STRIKE_SECONDARY_DAMAGE_RATIO *
    hasSecond;
  const chainMult =
    (getHeroChainAttackPct(upg.chain) / 100) * HERO_CHAIN_ATTACK_DAMAGE_RATIO * hasSecond;
  const areaMult = (getHeroAreaDamagePct(upg.area) / 100) * splashTargets;

  const autoRate = 1 / getHeroAutoAttackIntervalSec(upg.attackSpeed);
  const totalRate = manualTapsPerSec + autoRate;
  return totalRate * avgPrimary * (1 + dsMult + chainMult + areaMult);
}

/**
 * Executes a single full Level 1–20 run for (difficulty, profile) using discrete-event mechanics.
 */
function simulateSingleRun(
  tables: readonly PrecomputedLevelTable[],
  difficulty: ActiveDifficultyId,
  profile: PlayerProfileSpec,
  rng: () => number,
  allowOneRevive: boolean,
  helperIntervalOverride: number | null | undefined,
  weightsOverride: Readonly<Record<UpgradeKey, number>> | undefined,
  // Mutable accumulators for zero-GC speed across 300,000+ runs
  lvlAttempts: Float64Array,
  lvlClears: Float64Array,
  lvlDurationSum: Float64Array,
  lvlKillsSum: Float64Array,
  lvlEscapesSum: Float64Array,
  lvlGoldEarnedSum: Float64Array,
  lvlGoldSpentSum: Float64Array,
  lvlAtkPowerSum: Float64Array,
  lvlUpgradesBoughtSum: Float64Array,
  lvlLivesLostSum: Float64Array,
  lvlDpsSum: Float64Array,
  lvlFailCount: Float64Array
): {
  levelsCompleted: number;
  fullClear: boolean;
  normalSecSum: number;
  normalCount: number;
  boss10Sec: number;
  boss10Attempted: boolean;
  boss20Sec: number;
  boss20Attempted: boolean;
  totalEscapes: number;
  totalLivesLost: number;
  totalLivesGained: number;
  revivesUsed: number;
  totalGoldEarned: number;
  totalGoldSpent: number;
  finalAttackPower: number;
  upg: Record<UpgradeKey, number>;
} {
  const manualTapsPerSec =
    profile.manualTapsPerSecRange[0] +
    rng() * (profile.manualTapsPerSecRange[1] - profile.manualTapsPerSecRange[0]);
  const manualIntervalBase = 1 / manualTapsPerSec;
  const helperIntervalSec =
    helperIntervalOverride !== undefined ? helperIntervalOverride : profile.timedHelperIntervalSec;
  const weights = weightsOverride ?? profile.upgradeWeights;

  const upg: Record<UpgradeKey, number> = {
    attack: 0,
    crit: 0,
    doubleStrike: 0,
    goldMastery: 0,
    attackSpeed: 0,
    chain: 0,
    area: 0,
    comboMastery: 0,
  };

  let goldBalance = 0;
  let goldCarry = 0;
  let totalGoldEarned = 0;
  let totalGoldSpent = 0;
  let lives = 3;
  const maxLives = 3;
  let missedCount = 0;
  let streak = 0;
  let reviveUsed = false;
  let totalEscapes = 0;
  let totalLivesLost = 0;
  let totalLivesGained = 0;

  let levelsCompleted = 0;
  let normalSecSum = 0;
  let normalCount = 0;
  let boss10Sec = 0;
  let boss10Attempted = false;
  let boss20Sec = 0;
  let boss20Attempted = false;

  // Cached hero combat stats updated ONLY on purchase (never mutating living ghosts!)
  let attackPower = getHeroAttackPower(0);
  let critChance = getHeroCritCardChancePct(0) / 100;
  let dsChance = getHeroDoubleStrikeChancePct(0) / 100;
  let chainChance = getHeroChainAttackPct(0) / 100;
  let areaPct = getHeroAreaDamagePct(0) / 100;
  let goldMasteryPct = getHeroGoldMasteryPct(0);
  let autoIntervalSec = getHeroAutoAttackIntervalSec(0);
  let comboMasteryLv = 0;

  // Reusable buy helper respecting multi-upgrade distribution (saves for lagging weighted categories)
  const tryPurchaseUpgrades = (levelIdx: number, spentTracker: { spent: number; bought: number }) => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const totalLv =
        upg.attack +
        upg.crit +
        upg.doubleStrike +
        upg.goldMastery +
        upg.attackSpeed +
        upg.chain +
        upg.area +
        upg.comboMastery +
        1;
      let target: UpgradeKey | null = null;
      let bestDeficit = -Infinity;

      for (let i = 0; i < UPGRADE_KEYS.length; i++) {
        const k = UPGRADE_KEYS[i];
        const w = weights[k];
        if (w <= 0) continue;
        const currentShare = upg[k] / totalLv;
        const deficit = w - currentShare;
        if (deficit > bestDeficit) {
          bestDeficit = deficit;
          target = k;
        }
      }
      if (!target) break;
      const targetCost = getUpgradeCost(target, upg[target]);
      if (goldBalance < targetCost) break;

      goldBalance -= targetCost;
      totalGoldSpent += targetCost;
      spentTracker.spent += targetCost;
      spentTracker.bought += 1;
      upg[target] += 1;

      // Update cached hero stats cleanly (existing ghosts keep their spawned HP!)
      if (target === 'attack') attackPower = getHeroAttackPower(upg.attack);
      else if (target === 'crit') critChance = getHeroCritCardChancePct(upg.crit) / 100;
      else if (target === 'doubleStrike')
        dsChance = getHeroDoubleStrikeChancePct(upg.doubleStrike) / 100;
      else if (target === 'chain') chainChance = getHeroChainAttackPct(upg.chain) / 100;
      else if (target === 'area') areaPct = getHeroAreaDamagePct(upg.area) / 100;
      else if (target === 'goldMastery') goldMasteryPct = getHeroGoldMasteryPct(upg.goldMastery);
      else if (target === 'attackSpeed')
        autoIntervalSec = getHeroAutoAttackIntervalSec(upg.attackSpeed);
      else if (target === 'comboMastery') comboMasteryLv = upg.comboMastery;
    }
    void levelIdx;
  };

  for (let li = 0; li < tables.length; li++) {
    const tbl = tables[li];
    const level = tbl.level;
    lvlAttempts[li] += 1;

    const living: SimGhost[] = [];
    let t = 0;
    let levelKills = 0;
    let levelEscapes = 0;
    let levelGoldEarned = 0;
    let levelLivesLost = 0;
    const spentTracker = { spent: 0, bought: 0 };

    // Buy any affordable upgrades right before starting the level
    tryPurchaseUpgrades(li, spentTracker);

    const timeLimit = tbl.cfg.timeLimitSeconds;
    // Independent clocks: manual tap, auto-attack, spawn, boss attack, helper
    let nextManualAt = manualIntervalBase * (0.4 + rng() * 0.6);
    let nextAutoAt = 0.65; // Matches resetHeroAutoAttackState initial timer (0.65s)
    let nextHelperAt = helperIntervalSec !== null ? helperIntervalSec : Infinity;
    let nextSpawnAt = 0.25;
    let nextBossAttackAt = Infinity;

    if (tbl.isBoss) {
      const bossCfg = getBossConfig(level, difficulty, attackPower);
      const bossHp = computeBossMaxHpForLevel(level, difficulty, attackPower);
      living.push({
        kind: bossCfg.kind,
        kindIdx: 0,
        hp: bossHp,
        maxHp: bossHp,
        escapeAt: Infinity,
        isBoss: true,
      });
      nextSpawnAt = Infinity;
      // Boss approaches for ~approachDuration * 0.55 then starts attack cycle
      nextBossAttackAt = bossCfg.approachDuration * 0.55 + tbl.bossAttackCycleSec;
      if (level === 10) boss10Attempted = true;
      if (level === 20) boss20Attempted = true;
    }

    const spawnOneGhost = (now: number) => {
      // Pick species via real cumulative characterWeights
      const r = rng();
      let idx = tbl.kinds.length - 1;
      for (let i = 0; i < tbl.cumulativeWeights.length; i++) {
        if (r <= tbl.cumulativeWeights[i]) {
          idx = i;
          break;
        }
      }
      const kind = tbl.kinds[idx];
      const hp = computeNormalGhostHp(kind, level, difficulty, attackPower);
      // Real hittable window: part of rise (~45%) + hover duration (or approach + hold)
      const isApproach =
        kind === 'approacher' ||
        (tbl.cfg.approachChance > 0 && kind !== 'prankster' && rng() < tbl.cfg.approachChance);
      let hittableSec: number;
      if (isApproach) {
        hittableSec =
          tbl.cfg.approachDuration * 0.85 + tbl.cfg.approachHoldDuration;
      } else {
        const hover =
          (tbl.cfg.hoverDurationMin +
            rng() * (tbl.cfg.hoverDurationMax - tbl.cfg.hoverDurationMin)) *
          tbl.kindHoverMult[idx];
        hittableSec = tbl.cfg.riseDuration * 0.55 + hover + tbl.cfg.sinkDuration * 0.35;
      }
      living.push({
        kind,
        kindIdx: idx,
        hp,
        maxHp: hp,
        escapeAt: now + Math.max(0.7, hittableSec),
        isBoss: false,
      });
    };

    const registerEscape = (): boolean => {
      levelEscapes += 1;
      totalEscapes += 1;
      missedCount += 1;
      streak = 0; // Real rule: escape resets combo streak to 0
      if (missedCount >= tbl.escapeLimit) {
        missedCount = 0;
        lives -= 1;
        levelLivesLost += 1;
        totalLivesLost += 1;
        if (lives <= 0) {
          if (allowOneRevive && !reviveUsed) {
            reviveUsed = true;
            lives = 1;
            missedCount = 0;
            return false;
          }
          return true; // Game Over
        }
      }
      return false;
    };

    const awardKill = (g: SimGhost) => {
      streak += 1;
      levelKills += 1;
      if (g.isBoss) {
        const rawBossGold = calculateBossKillGoldPrecise(level, difficulty, true, goldMasteryPct);
        const acc = accumulateFractionalGold(goldCarry, rawBossGold);
        goldCarry = acc.nextCarry;
        if (acc.wholeGold > 0) {
          goldBalance += acc.wholeGold;
          levelGoldEarned += acc.wholeGold;
          totalGoldEarned += acc.wholeGold;
        }
        // Rare life drop on Boss
        if (lives < maxLives && rng() < getLifeDropRate(g.kind, 'standard')) {
          lives += 1;
          totalLivesGained += 1;
        }
      } else {
        const rawKillGold = calculateNormalGhostKillGold(
          g.kind,
          level,
          difficulty,
          goldMasteryPct
        );
        const acc = accumulateFractionalGold(goldCarry, rawKillGold);
        goldCarry = acc.nextCarry;
        let gained = acc.wholeGold;

        // Zengin Hayalet extra coin roll + rare Gold Drop
        if (g.kind === 'wealthy') {
          gained += rollWealthyGhostCoins(rng);
        }
        if (rng() < tbl.kindGoldDropRate[g.kindIdx]) {
          gained += tbl.kindGoldDropAmount[g.kindIdx];
        }
        if (gained > 0) {
          goldBalance += gained;
          levelGoldEarned += gained;
          totalGoldEarned += gained;
        }
        // Rare Life Drop
        if (lives < maxLives && rng() < tbl.kindLifeDropRate[g.kindIdx]) {
          lives += 1;
          totalLivesGained += 1;
        }
      }
      // Player spends newly earned gold mid-level cleanly (never alters living ghosts' HP!)
      tryPurchaseUpgrades(li, spentTracker);
    };

    const executePrimaryStrike = (isHelper: boolean) => {
      if (living.length === 0) return;
      // Target selection: lowest remaining escapeAt (urgent ghost first) or Boss
      let targetIdx = 0;
      let minEscape = living[0].escapeAt;
      for (let i = 1; i < living.length; i++) {
        if (living[i].escapeAt < minEscape) {
          minEscape = living[i].escapeAt;
          targetIdx = i;
        }
      }
      const primary = living[targetIdx];
      const comboMult = getComboMultiplierForStreak(streak);
      const preCrit = attackPower + getHeroComboMasteryBonusDamage(comboMasteryLv, comboMult);
      const isCrit = critChance > 0 && rng() < critChance;
      const primaryDmg = isCrit
        ? Math.max(preCrit, Math.round(preCrit * HERO_FIXED_CRIT_MULTIPLIER))
        : preCrit;

      primary.hp = Math.max(0, primary.hp - primaryDmg);

      // Non-recursive secondary effects ONLY on Hero manual/auto primary strikes (not helpers)
      const killedIndices: number[] = [];
      if (primary.hp <= 0) {
        killedIndices.push(targetIdx);
      }

      if (!isHelper && living.length > 1) {
        // Pick other living targets
        const otherIndices: number[] = [];
        for (let i = 0; i < living.length; i++) {
          if (i !== targetIdx && living[i].hp > 0) otherIndices.push(i);
        }
        if (otherIndices.length > 0) {
          // 1. Çift Vuruş (20% primaryDmg to 1 other living ghost)
          if (dsChance > 0 && rng() < dsChance) {
            const dsDmg = Math.max(1, Math.round(primaryDmg * HERO_DOUBLE_STRIKE_SECONDARY_DAMAGE_RATIO));
            const idx2 = otherIndices[0];
            living[idx2].hp = Math.max(0, living[idx2].hp - dsDmg);
            if (living[idx2].hp <= 0) killedIndices.push(idx2);
          }
          // 2. Zincirleme Saldırı (50% primaryDmg to max 1 other living ghost)
          if (chainChance > 0 && rng() < chainChance) {
            const chDmg = Math.max(1, Math.round(primaryDmg * HERO_CHAIN_ATTACK_DAMAGE_RATIO));
            const idx2 = otherIndices[otherIndices.length > 1 ? 1 : 0];
            if (living[idx2].hp > 0) {
              living[idx2].hp = Math.max(0, living[idx2].hp - chDmg);
              if (living[idx2].hp <= 0) killedIndices.push(idx2);
            }
          }
          // 3. Alan Hasarı (areaPct% primaryDmg to up to 2 nearby living ghosts)
          if (areaPct > 0) {
            const aoeDmg = Math.max(1, Math.round(primaryDmg * areaPct));
            const maxSplash = Math.min(2, otherIndices.length);
            for (let s = 0; s < maxSplash; s++) {
              const idx2 = otherIndices[s];
              if (living[idx2].hp > 0) {
                living[idx2].hp = Math.max(0, living[idx2].hp - aoeDmg);
                if (living[idx2].hp <= 0) killedIndices.push(idx2);
              }
            }
          }
        }
      }

      if (killedIndices.length > 0) {
        // Deduplicate & sort descending to splice safely
        killedIndices.sort((a, b) => b - a);
        let prev = -1;
        for (let i = 0; i < killedIndices.length; i++) {
          const ki = killedIndices[i];
          if (ki === prev) continue;
          prev = ki;
          const dead = living[ki];
          living.splice(ki, 1);
          awardKill(dead);
          if (levelKills >= tbl.killTarget) break;
        }
      }
    };

    let failed = false;
    // Safety cap: Boss max 260s, normal levels capped at timeLimit
    const hardTimeCap = tbl.isBoss ? 260 : timeLimit;

    while (levelKills < tbl.killTarget && !failed) {
      // Find soonest living ghost escape
      let nextEscapeAt = Infinity;
      let nextEscapeIdx = -1;
      for (let i = 0; i < living.length; i++) {
        if (living[i].escapeAt < nextEscapeAt) {
          nextEscapeAt = living[i].escapeAt;
          nextEscapeIdx = i;
        }
      }

      const canSpawn = !tbl.isBoss && living.length < tbl.cfg.maxConcurrent;
      const effectiveSpawnAt = canSpawn ? nextSpawnAt : Infinity;

      const nextEventTime = Math.min(
        nextManualAt,
        nextAutoAt,
        nextHelperAt,
        effectiveSpawnAt,
        nextEscapeAt,
        nextBossAttackAt,
        hardTimeCap
      );

      if (nextEventTime >= hardTimeCap) {
        t = hardTimeCap;
        failed = true; // Time ran out (normal level) or stalled Boss
        break;
      }

      t = nextEventTime;

      if (t === nextEscapeAt && nextEscapeIdx >= 0) {
        living.splice(nextEscapeIdx, 1);
        failed = registerEscape();
        // If we were capped at maxConcurrent, schedule next spawn immediately after slot frees
        if (!tbl.isBoss && nextSpawnAt < t) {
          nextSpawnAt =
            t +
            tbl.cfg.spawnIntervalMin +
            rng() * (tbl.cfg.spawnIntervalMax - tbl.cfg.spawnIntervalMin);
        }
      } else if (t === nextBossAttackAt) {
        nextBossAttackAt = t + tbl.bossAttackCycleSec;
        failed = registerEscape();
      } else if (t === effectiveSpawnAt) {
        spawnOneGhost(t);
        const delay =
          tbl.cfg.spawnIntervalMin +
          rng() * (tbl.cfg.spawnIntervalMax - tbl.cfg.spawnIntervalMin);
        nextSpawnAt = t + Math.max(0.18, delay);
      } else if (t === nextAutoAt) {
        // Strictly independent auto-attack clock
        if (living.length > 0) {
          executePrimaryStrike(false);
        }
        nextAutoAt = t + autoIntervalSec;
      } else if (t === nextHelperAt) {
        if (living.length > 0) {
          executePrimaryStrike(true);
        }
        nextHelperAt = t + (helperIntervalSec ?? 9999);
      } else {
        // Manual tap (strictly independent of auto-attack timer!)
        if (living.length > 0 && rng() >= profile.manualMissChance) {
          executePrimaryStrike(false);
        }
        // Slight natural human cadence jitter (±12%)
        nextManualAt = t + manualIntervalBase * (0.88 + rng() * 0.24);
      }
    }

    lvlDurationSum[li] += t;
    lvlKillsSum[li] += levelKills;
    lvlEscapesSum[li] += levelEscapes;
    lvlAtkPowerSum[li] += attackPower;
    lvlLivesLostSum[li] += levelLivesLost;
    lvlDpsSum[li] += computeSimulatedEffectiveDps(
      upg,
      manualTapsPerSec,
      getComboMultiplierForStreak(streak),
      tbl.isBoss ? 1 : Math.min(tbl.cfg.maxConcurrent, 2.2)
    );

    if (tbl.isBoss) {
      if (level === 10) boss10Sec = t;
      if (level === 20) boss20Sec = t;
    }

    if (failed) {
      lvlGoldEarnedSum[li] += levelGoldEarned;
      lvlGoldSpentSum[li] += spentTracker.spent;
      lvlUpgradesBoughtSum[li] += spentTracker.bought;
      lvlFailCount[li] += 1;
      break;
    }

    // Level cleared! Grant structured level-clear & milestone gold (NEVER multiplied by Gold Mastery)
    lvlClears[li] += 1;
    levelsCompleted += 1;
    if (!tbl.isBoss) {
      normalSecSum += t;
      normalCount += 1;
      const stars: 1 | 2 | 3 = levelEscapes === 0 ? 3 : levelEscapes <= Math.floor(tbl.escapeLimit * 0.25) ? 2 : 1;
      const clearGold = calculateLevelClearGold(level, stars, difficulty);
      goldBalance += clearGold;
      levelGoldEarned += clearGold;
      totalGoldEarned += clearGold;
    }
    const milestoneBase = LEVEL_MILESTONE_BASE_GOLD[level];
    if (milestoneBase) {
      goldBalance += milestoneBase;
      levelGoldEarned += milestoneBase;
      totalGoldEarned += milestoneBase;
    }

    lvlGoldEarnedSum[li] += levelGoldEarned;
    lvlGoldSpentSum[li] += spentTracker.spent;
    lvlUpgradesBoughtSum[li] += spentTracker.bought;
  }

  return {
    levelsCompleted,
    fullClear: levelsCompleted === 20,
    normalSecSum,
    normalCount,
    boss10Sec,
    boss10Attempted,
    boss20Sec,
    boss20Attempted,
    totalEscapes,
    totalLivesLost,
    totalLivesGained,
    revivesUsed: reviveUsed ? 1 : 0,
    totalGoldEarned,
    totalGoldSpent,
    finalAttackPower: attackPower,
    upg,
  };
}

/**
 * Runs the full reproducible Monte Carlo simulation across Kolay, Normal, and Usta
 * and all 3 player profiles (default: 33,334 runs/profile/diff = 100,002/diff = 300,006 total runs).
 */
export function runFullBalanceSimulation(
  options: SimulationOptions = {}
): FullBalanceSimulationReport {
  const runsPerProfile = Math.max(1, Math.floor(options.runsPerProfilePerDifficulty ?? 33_334));
  const seed = options.seed ?? 20270101;
  const allowOneRevive = options.allowOneRevive ?? false;
  const profiles: readonly PlayerProfileId[] = ['active', 'average', 'passive'];
  const results: ProfileDifficultySimResult[] = [];

  for (let di = 0; di < ACTIVE_DIFFICULTY_ORDER.length; di++) {
    const difficulty = ACTIVE_DIFFICULTY_ORDER[di];
    const tables = buildPrecomputedLevels(difficulty);

    for (let pi = 0; pi < profiles.length; pi++) {
      const profileId = profiles[pi];
      const profile = PLAYER_PROFILES[profileId];

      const lvlAttempts = new Float64Array(20);
      const lvlClears = new Float64Array(20);
      const lvlDurationSum = new Float64Array(20);
      const lvlKillsSum = new Float64Array(20);
      const lvlEscapesSum = new Float64Array(20);
      const lvlGoldEarnedSum = new Float64Array(20);
      const lvlGoldSpentSum = new Float64Array(20);
      const lvlAtkPowerSum = new Float64Array(20);
      const lvlUpgradesBoughtSum = new Float64Array(20);
      const lvlLivesLostSum = new Float64Array(20);
      const lvlDpsSum = new Float64Array(20);
      const lvlFailCount = new Float64Array(20);

      let sumLevelsCompleted = 0;
      let fullClears = 0;
      let normalSecTotal = 0;
      let normalCountTotal = 0;
      let boss10SecTotal = 0;
      let boss10Count = 0;
      let boss20SecTotal = 0;
      let boss20Count = 0;
      let escapesTotal = 0;
      let livesLostTotal = 0;
      let livesGainedTotal = 0;
      let revivesTotal = 0;
      let goldEarnedTotal = 0;
      let goldSpentTotal = 0;
      let finalAtkTotal = 0;
      const upgSums: Record<UpgradeKey, number> = {
        attack: 0,
        crit: 0,
        doubleStrike: 0,
        goldMastery: 0,
        attackSpeed: 0,
        chain: 0,
        area: 0,
        comboMastery: 0,
      };

      // Deterministic seed stream per (difficulty, profile)
      const rng = createMulberry32(seed + di * 1_000_003 + pi * 97_331);

      for (let r = 0; r < runsPerProfile; r++) {
        const res = simulateSingleRun(
          tables,
          difficulty,
          profile,
          rng,
          allowOneRevive,
          options.helperIntervalSecOverride,
          options.upgradeWeightsOverride,
          lvlAttempts,
          lvlClears,
          lvlDurationSum,
          lvlKillsSum,
          lvlEscapesSum,
          lvlGoldEarnedSum,
          lvlGoldSpentSum,
          lvlAtkPowerSum,
          lvlUpgradesBoughtSum,
          lvlLivesLostSum,
          lvlDpsSum,
          lvlFailCount
        );
        sumLevelsCompleted += res.levelsCompleted;
        if (res.fullClear) fullClears += 1;
        normalSecTotal += res.normalSecSum;
        normalCountTotal += res.normalCount;
        if (res.boss10Attempted) {
          boss10SecTotal += res.boss10Sec;
          boss10Count += 1;
        }
        if (res.boss20Attempted) {
          boss20SecTotal += res.boss20Sec;
          boss20Count += 1;
        }
        escapesTotal += res.totalEscapes;
        livesLostTotal += res.totalLivesLost;
        livesGainedTotal += res.totalLivesGained;
        revivesTotal += res.revivesUsed;
        goldEarnedTotal += res.totalGoldEarned;
        goldSpentTotal += res.totalGoldSpent;
        finalAtkTotal += res.finalAttackPower;
        for (const k of UPGRADE_KEYS) {
          upgSums[k] += res.upg[k];
        }
      }

      const levels: LevelTelemetrySummary[] = [];
      const failList: { level: number; failSharePct: number; avgDurationSec: number }[] = [];
      for (let li = 0; li < 20; li++) {
        const att = lvlAttempts[li];
        const avgDur = att > 0 ? lvlDurationSum[li] / att : 0;
        const avgGold = att > 0 ? lvlGoldEarnedSum[li] / att : 0;
        const avgSpent = att > 0 ? lvlGoldSpentSum[li] / att : 0;
        levels.push({
          level: li + 1,
          isBoss: isBossLevel(li + 1),
          attempts: att,
          clears: lvlClears[li],
          clearRatePct: att > 0 ? Number(((lvlClears[li] / att) * 100).toFixed(2)) : 0,
          avgDurationSec: Number(avgDur.toFixed(2)),
          avgKills: att > 0 ? Number((lvlKillsSum[li] / att).toFixed(2)) : 0,
          avgEscapes: att > 0 ? Number((lvlEscapesSum[li] / att).toFixed(2)) : 0,
          avgGoldEarned: Number(avgGold.toFixed(2)),
          avgGoldSpent: Number(avgSpent.toFixed(2)),
          avgGoldPerMin: avgDur > 0 ? Number(((avgGold / avgDur) * 60).toFixed(1)) : 0,
          avgSpendPerMin: avgDur > 0 ? Number(((avgSpent / avgDur) * 60).toFixed(1)) : 0,
          avgAttackPower: att > 0 ? Number((lvlAtkPowerSum[li] / att).toFixed(2)) : 0,
          avgUpgradesBought: att > 0 ? Number((lvlUpgradesBoughtSum[li] / att).toFixed(2)) : 0,
          avgLivesLost: att > 0 ? Number((lvlLivesLostSum[li] / att).toFixed(3)) : 0,
          avgEffectiveDps: att > 0 ? Number((lvlDpsSum[li] / att).toFixed(2)) : 0,
        });
        if (lvlFailCount[li] > 0) {
          failList.push({
            level: li + 1,
            failSharePct: Number(((lvlFailCount[li] / runsPerProfile) * 100).toFixed(2)),
            avgDurationSec: Number(avgDur.toFixed(2)),
          });
        }
      }
      failList.sort((a, b) => b.failSharePct - a.failSharePct);

      const avgUpgradeLevels: Record<UpgradeKey, number> = {
        attack: Number((upgSums.attack / runsPerProfile).toFixed(2)),
        crit: Number((upgSums.crit / runsPerProfile).toFixed(2)),
        doubleStrike: Number((upgSums.doubleStrike / runsPerProfile).toFixed(2)),
        goldMastery: Number((upgSums.goldMastery / runsPerProfile).toFixed(2)),
        attackSpeed: Number((upgSums.attackSpeed / runsPerProfile).toFixed(2)),
        chain: Number((upgSums.chain / runsPerProfile).toFixed(2)),
        area: Number((upgSums.area / runsPerProfile).toFixed(2)),
        comboMastery: Number((upgSums.comboMastery / runsPerProfile).toFixed(2)),
      };

      results.push({
        difficulty,
        profile: profileId,
        runs: runsPerProfile,
        avgLevelsCompleted: Number((sumLevelsCompleted / runsPerProfile).toFixed(2)),
        fullClearRatePct: Number(((fullClears / runsPerProfile) * 100).toFixed(2)),
        avgNormalLevelSec:
          normalCountTotal > 0 ? Number((normalSecTotal / normalCountTotal).toFixed(2)) : 0,
        avgBoss10Sec: boss10Count > 0 ? Number((boss10SecTotal / boss10Count).toFixed(2)) : 0,
        avgBoss20Sec: boss20Count > 0 ? Number((boss20SecTotal / boss20Count).toFixed(2)) : 0,
        avgEscapesPerRun: Number((escapesTotal / runsPerProfile).toFixed(2)),
        avgLivesLostPerRun: Number((livesLostTotal / runsPerProfile).toFixed(3)),
        avgLivesGainedDropsPerRun: Number((livesGainedTotal / runsPerProfile).toFixed(4)),
        avgRevivesUsedPerRun: Number((revivesTotal / runsPerProfile).toFixed(3)),
        avgTotalGoldEarned: Number((goldEarnedTotal / runsPerProfile).toFixed(1)),
        avgTotalGoldSpent: Number((goldSpentTotal / runsPerProfile).toFixed(1)),
        avgFinalAttackPower: Number((finalAtkTotal / runsPerProfile).toFixed(2)),
        avgUpgradeLevels,
        hardestLevels: failList.slice(0, 3),
        levels,
      });
    }
  }

  return {
    seed,
    totalRuns: runsPerProfile * profiles.length * ACTIVE_DIFFICULTY_ORDER.length,
    runsPerDifficulty: runsPerProfile * profiles.length,
    allowOneRevive,
    results,
  };
}
