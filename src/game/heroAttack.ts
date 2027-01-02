/**
 * Centralized Clicker RPG Hero Combat Stats, 8 Unlimited Gold Upgrades,
 * Non-Recursive Combat Resolution, Fractional Gold Accumulator, and Ghost HP Rules.
 *
 * Eight Unlimited Upgrades (4×2 In-Game Hero Upgrade Bar):
 * 1. Saldırı Gücü       (`heroAttackUpgradeLevel`)       : Damage = 2 + lv | Costs: 10, 14, 19, 25 -> ×1.12
 * 2. Kritik Hasar       (`heroCritDamageUpgradeLevel`)   : Fixed 2× crit, Chance = 60*lv/(lv+24)% | Costs: 14, 19, 25, 32 -> ×1.13
 * 3. Çift Vuruş         (`heroDoubleStrikeUpgradeLevel`) : Chance = 30*lv/(lv+18)%, 30% primary dmg to 2nd ghost (whiffs if solo) | Costs: 18, 24, 32 -> ×1.13
 * 4. Altın Ustalığı     (`heroGoldMasteryUpgradeLevel`)  : +5% per level (ghost & Boss kills ONLY) | Costs: 22, 30, 40 -> ×1.14
 * 5. Saldırı Hızı       (`heroAttackSpeedUpgradeLevel`)  : Auto-attack ONLY, reduction = 50*lv/(lv+14)%, interval = 1.2*(1-p/100)s (min 0.60s) | Costs: 15, 20, 27 -> ×1.12
 * 6. Zincirleme Saldırı (`heroChainAttackUpgradeLevel`)  : Chance = 35*lv/(lv+16)%, max 1 jump, 50% primary dmg | Costs: 24, 32, 42 -> ×1.13
 * 7. Alan Hasarı        (`heroAreaDamageUpgradeLevel`)   : Splash = 60*lv/(lv+20)% to max 2 nearby living ghosts | Costs: 28, 37, 48 -> ×1.14
 * 8. Kombo Ustalığı     (`heroComboMasteryUpgradeLevel`) : +lv * max(0, comboMult - 1) flat primary dmg | Costs: 24, 34, 46 -> ×1.16
 *
 * Strict Non-Recursion Rule:
 * - Only primary attacks (manual tap or Hero auto-attack) roll Crit, Çift Vuruş, Zincirleme Saldırı, and Alan Hasarı.
 * - Secondary hits NEVER roll Crit or re-trigger any secondary effect.
 */

import { DEFAULT_DIFFICULTY, type DifficultyId } from './difficulty';
import {
  computeNormalGhostHp,
  getBaseGhostGoldForLevel,
  getBossContentSpec,
  getDifficultyClickerGoldMultiplier,
  getSpeciesGoldMultiplier,
} from './levelContentRegistry';
import type { GhostEncounterCategory, GhostKind } from './types';

// ============================================================================
// 0. Global Unlimited Upgrade Safety Cap & Stepped Cost Engine
// ============================================================================

/** Safe upper sanity cap preventing corrupted saves from overflowing IEEE-754 integers. */
export const HERO_UNLIMITED_UPGRADE_SAFETY_CAP = 1_000_000;

/**
 * Computes strictly monotonic, deterministic unlimited upgrade costs from an
 * explicit early prefix table followed by iterative rounded geometric growth.
 * Levels 0..29 use the exact per-card growthMultiplier; beyond level 29 the step
 * tapers smoothly so Lv 100–1000+ costs remain strictly increasing without
 * saturating IEEE-754 MAX_SAFE_INTEGER.
 */
function computeUnlimitedUpgradeCost(
  prefixCosts: readonly number[],
  growthMultiplier: number,
  currentUpgradeLevel: number
): number {
  const safeLevel = Math.max(
    0,
    Math.min(HERO_UNLIMITED_UPGRADE_SAFETY_CAP, Math.floor(Number(currentUpgradeLevel) || 0))
  );
  if (safeLevel < prefixCosts.length) {
    return prefixCosts[safeLevel];
  }
  let cost = prefixCosts[prefixCosts.length - 1];
  for (let i = prefixCosts.length; i <= safeLevel; i++) {
    const stepMult =
      i < 30
        ? growthMultiplier
        : 1 + (growthMultiplier - 1) / (1 + (i - 29) * 0.06);
    const grown = Math.round(cost * stepMult);
    cost = Math.max(cost + 1, grown);
    if (cost >= Number.MAX_SAFE_INTEGER) {
      return Number.MAX_SAFE_INTEGER;
    }
  }
  return cost;
}

function normalizeUnlimitedLevel(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.max(0, Math.min(HERO_UNLIMITED_UPGRADE_SAFETY_CAP, Math.floor(num)));
}

// ============================================================================
// 1. Saldırı Gücü (Hero Attack Power) — UNLIMITED
// ============================================================================

export const HERO_BASE_ATTACK_POWER = 2;
export const HERO_ATTACK_BASE_UPGRADE_COST = 10;
export const HERO_ATTACK_COST_PREFIX: readonly number[] = Object.freeze([10, 14, 19, 25]);
export const HERO_ATTACK_COST_MULTIPLIER = 1.12;
export const HERO_MAX_ATTACK_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_ATTACK_UPGRADE_ITEM_ID = 'hero_attack_power_upgrade';

export function normalizeHeroAttackUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/** Permanent Hero base attack power: 2 + level (0 -> 2, 1 -> 3, 2 -> 4, ...). */
export function getHeroAttackPower(upgradeLevel: number): number {
  return HERO_BASE_ATTACK_POWER + normalizeHeroAttackUpgradeLevel(upgradeLevel);
}

/** Next Saldırı Gücü cost: lv 0..3 = [10, 14, 19, 25], then ×1.12 (tapered past lv 29). */
export function getHeroAttackUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_ATTACK_COST_PREFIX,
    HERO_ATTACK_COST_MULTIPLIER,
    normalizeHeroAttackUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroAttackUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroAttackUpgradeLevel(targetUpgradeLevel));
  return `hero_attack_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 2. Kritik Hasar (Fixed 2× Multiplier, Unlimited Crit Chance Card) — UNLIMITED
// ============================================================================

/** Fixed critical hit damage multiplier in Clicker RPG (strictly 2×). */
export const HERO_FIXED_CRIT_MULTIPLIER = 2.0;
export const HERO_BASE_CRIT_DAMAGE_MULT = HERO_FIXED_CRIT_MULTIPLIER;
export const HERO_BASE_ATTACK_SPEED_LEVEL = 0;
export const HERO_BASE_COMBO_MASTERY_LEVEL = 0;
export const HERO_CRIT_DAMAGE_STEP_MULT = 0;
export const HERO_MAX_CRIT_DAMAGE_MULT = HERO_FIXED_CRIT_MULTIPLIER;
export const HERO_MAX_CRIT_DAMAGE_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_CRIT_DAMAGE_BASE_UPGRADE_COST = 14;
export const HERO_CRIT_CARD_COST_PREFIX: readonly number[] = Object.freeze([14, 19, 25, 32]);
export const HERO_CRIT_CARD_COST_MULTIPLIER = 1.13;
export const HERO_CRIT_DAMAGE_UPGRADE_ITEM_ID = 'hero_crit_damage_upgrade';

export function normalizeHeroCritDamageUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Clicker RPG Kritik Hasar card critical chance formula:
 *   CritChance%(lv) = 60 * lv / (lv + 24)
 * Approaches 60% asymptotically; strictly monotonic and unlimited.
 */
export function getHeroCritCardChancePct(upgradeLevel: number): number {
  const lv = normalizeHeroCritDamageUpgradeLevel(upgradeLevel);
  if (lv <= 0) return 0;
  return (60 * lv) / (lv + 24);
}

/** Fixed 2× critical hit damage multiplier. */
export function getHeroCritDamageMultiplier(_upgradeLevel = 0): number {
  return HERO_FIXED_CRIT_MULTIPLIER;
}

export function isHeroCritDamageMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Kritik Hasar cost: lv 0..3 = [14, 19, 25, 32], then ×1.13 (tapered past lv 29). */
export function getHeroCritDamageUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_CRIT_CARD_COST_PREFIX,
    HERO_CRIT_CARD_COST_MULTIPLIER,
    normalizeHeroCritDamageUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroCritDamageUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroCritDamageUpgradeLevel(targetUpgradeLevel));
  return `hero_crit_damage_upgrade:lv:${safeTarget}`;
}

/** Formats multiplier cleanly for Turkish UI: 2 -> "2x", 2.25 -> "2,25x". */
export function formatCritMultiplierTr(mult: number): string {
  const rounded = Math.round(mult * 100) / 100;
  if (Number.isInteger(rounded)) {
    return `${rounded}x`;
  }
  return `${String(rounded).replace('.', ',')}x`;
}

// ============================================================================
// 2B. Legacy Critical Hit Chance Helpers (Preserved for Save Compatibility)
// ============================================================================

export const HERO_BASE_CRIT_CHANCE_PCT = 0;
export const HERO_CRIT_CHANCE_STEP_PCT = 1;
export const HERO_MAX_CRIT_CHANCE_PCT = 60;
export const HERO_MAX_CRIT_CHANCE_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_CRIT_CHANCE_BASE_UPGRADE_COST = 10;
export const HERO_CRIT_CHANCE_UPGRADE_ITEM_ID = 'hero_crit_chance_upgrade';

export function normalizeHeroCritChanceUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

export function getHeroCritChancePct(upgradeLevel: number): number {
  return getHeroCritCardChancePct(upgradeLevel);
}

export function isHeroCritChanceMaxed(_upgradeLevel: number): boolean {
  return false;
}

export function getHeroCritChanceUpgradeCost(currentUpgradeLevel: number): number {
  return getHeroCritDamageUpgradeCost(currentUpgradeLevel);
}

export function buildHeroCritChanceUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroCritChanceUpgradeLevel(targetUpgradeLevel));
  return `hero_crit_chance_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 3. Çift Vuruş (Double Strike — 30% primary dmg to 2nd living ghost) — UNLIMITED
// ============================================================================

export const HERO_BASE_DOUBLE_STRIKE_CHANCE_PCT = 0;
export const HERO_DOUBLE_STRIKE_STEP_PCT = 2;
export const HERO_MAX_DOUBLE_STRIKE_CHANCE_PCT = 30;
export const HERO_MAX_DOUBLE_STRIKE_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_DOUBLE_STRIKE_BASE_UPGRADE_COST = 18;
export const HERO_DOUBLE_STRIKE_COST_PREFIX: readonly number[] = Object.freeze([18, 24, 32]);
export const HERO_DOUBLE_STRIKE_COST_MULTIPLIER = 1.13;
export const HERO_DOUBLE_STRIKE_SECONDARY_DAMAGE_RATIO = 0.3;
export const HERO_DOUBLE_STRIKE_UPGRADE_ITEM_ID = 'hero_double_strike_upgrade';

export function normalizeHeroDoubleStrikeUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Clicker RPG Çift Vuruş chance formula:
 *   DoubleStrike%(lv) = 30 * lv / (lv + 18)
 * When triggered, deals 30% of primary damage to a 2nd living ghost; whiffs if solo.
 */
export function getHeroDoubleStrikeChancePct(upgradeLevel: number): number {
  const lv = normalizeHeroDoubleStrikeUpgradeLevel(upgradeLevel);
  if (lv <= 0) return 0;
  return (30 * lv) / (lv + 18);
}

export function isHeroDoubleStrikeMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Çift Vuruş cost: lv 0..2 = [18, 24, 32], then ×1.13 (tapered past lv 29). */
export function getHeroDoubleStrikeUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_DOUBLE_STRIKE_COST_PREFIX,
    HERO_DOUBLE_STRIKE_COST_MULTIPLIER,
    normalizeHeroDoubleStrikeUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroDoubleStrikeUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroDoubleStrikeUpgradeLevel(targetUpgradeLevel));
  return `hero_double_strike_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 4. Altın Ustalığı (Gold Mastery — +5% per level, ghost & Boss kills ONLY) — UNLIMITED
// ============================================================================

export const HERO_BASE_GOLD_MASTERY_PCT = 0;
export const HERO_GOLD_MASTERY_STEP_PCT = 5;
export const HERO_MAX_GOLD_MASTERY_PCT = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_MAX_GOLD_MASTERY_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_GOLD_MASTERY_BASE_UPGRADE_COST = 22;
export const HERO_GOLD_MASTERY_COST_PREFIX: readonly number[] = Object.freeze([22, 30, 40]);
export const HERO_GOLD_MASTERY_COST_MULTIPLIER = 1.14;
export const HERO_GOLD_MASTERY_UPGRADE_ITEM_ID = 'hero_gold_mastery_upgrade';

export function normalizeHeroGoldMasteryUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Clicker RPG Altın Ustalığı bonus: strictly +5% per level (unlimited).
 * Applies ONLY to normal ghost kill gold and Boss kill gold.
 */
export function getHeroGoldMasteryPct(upgradeLevel: number): number {
  const lv = normalizeHeroGoldMasteryUpgradeLevel(upgradeLevel);
  return HERO_BASE_GOLD_MASTERY_PCT + lv * HERO_GOLD_MASTERY_STEP_PCT;
}

export function isHeroGoldMasteryMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Altın Ustalığı cost: lv 0..2 = [22, 30, 40], then ×1.14 (tapered past lv 29). */
export function getHeroGoldMasteryUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_GOLD_MASTERY_COST_PREFIX,
    HERO_GOLD_MASTERY_COST_MULTIPLIER,
    normalizeHeroGoldMasteryUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroGoldMasteryUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroGoldMasteryUpgradeLevel(targetUpgradeLevel));
  return `hero_gold_mastery_upgrade:lv:${safeTarget}`;
}

/**
 * Applies Gold Mastery bonus strictly ONCE to an eligible base gold reward
 * (ONLY normal ghost kill gold and Boss kill gold).
 */
export function applyHeroGoldMasteryBonus(baseGold: number, goldMasteryPct: number): number {
  const safeBase = Number.isFinite(baseGold) ? baseGold : 0;
  if (safeBase <= 0) return 0;
  const safePct = Math.max(0, Number.isFinite(goldMasteryPct) ? goldMasteryPct : 0);
  if (safePct <= 0) return Math.round(safeBase);
  return Math.max(0, Math.round(safeBase * (1 + safePct / 100)));
}

// ============================================================================
// 5. Saldırı Hızı (Attack Speed — Hero Auto-Attack ONLY, Base 1.2s) — UNLIMITED
// ============================================================================

export const HERO_AUTO_ATTACK_BASE_INTERVAL_SEC = 1.2;
export const HERO_BASE_ATTACK_SPEED = Number((1 / HERO_AUTO_ATTACK_BASE_INTERVAL_SEC).toFixed(3));
export const HERO_ATTACK_SPEED_STEP = 0.02;
export const HERO_MAX_ATTACK_SPEED = Number((1 / (HERO_AUTO_ATTACK_BASE_INTERVAL_SEC * 0.5)).toFixed(3));
export const HERO_MAX_ATTACK_SPEED_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_ATTACK_SPEED_BASE_UPGRADE_COST = 15;
export const HERO_ATTACK_SPEED_COST_PREFIX: readonly number[] = Object.freeze([15, 20, 27]);
export const HERO_ATTACK_SPEED_COST_MULTIPLIER = 1.12;
export const HERO_ATTACK_SPEED_UPGRADE_ITEM_ID = 'hero_attack_speed_upgrade';

export function normalizeHeroAttackSpeedUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Clicker RPG Saldırı Hızı auto-attack interval reduction percentage:
 *   SpeedBonus%(lv) = 50 * lv / (lv + 14)
 * Strictly affects Hero auto-attack ONLY — NEVER manual tap cooldown/rate.
 */
export function getHeroAttackSpeedBonusPct(upgradeLevel: number): number {
  const lv = normalizeHeroAttackSpeedUpgradeLevel(upgradeLevel);
  if (lv <= 0) return 0;
  return (50 * lv) / (lv + 14);
}

/**
 * Hero auto-attack interval in seconds:
 *   interval = 1.2 * (1 - (50 * lv / (lv + 14)) / 100)
 * Starts at 1.20s (lv 0) and asymptotically approaches 0.60s.
 */
export function getHeroAutoAttackIntervalSec(upgradeLevel: number): number {
  const reductionPct = getHeroAttackSpeedBonusPct(upgradeLevel);
  return Math.max(0.6, HERO_AUTO_ATTACK_BASE_INTERVAL_SEC * (1 - reductionPct / 100));
}

/** Auto-attacks per second (derived from getHeroAutoAttackIntervalSec). */
export function getHeroAttackSpeed(upgradeLevel: number): number {
  const interval = getHeroAutoAttackIntervalSec(upgradeLevel);
  return Math.round((1 / interval) * 100) / 100;
}

export function isHeroAttackSpeedMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Saldırı Hızı cost: lv 0..2 = [15, 20, 27], then ×1.12 (tapered past lv 29). */
export function getHeroAttackSpeedUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_ATTACK_SPEED_COST_PREFIX,
    HERO_ATTACK_SPEED_COST_MULTIPLIER,
    normalizeHeroAttackSpeedUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroAttackSpeedUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroAttackSpeedUpgradeLevel(targetUpgradeLevel));
  return `hero_attack_speed_upgrade:lv:${safeTarget}`;
}

export function formatAttackSpeedVal(speed: number): string {
  return Number.isFinite(speed) ? speed.toFixed(2) : HERO_BASE_ATTACK_SPEED.toFixed(2);
}

// ============================================================================
// 6. Zincirleme Saldırı (Chain Attack — max 1 jump, 50% primary dmg) — UNLIMITED
// ============================================================================

export const HERO_BASE_CHAIN_ATTACK_PCT = 0;
export const HERO_CHAIN_ATTACK_STEP_PCT = 1;
export const HERO_MAX_CHAIN_ATTACK_PCT = 35;
export const HERO_MAX_CHAIN_ATTACK_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_CHAIN_ATTACK_BASE_UPGRADE_COST = 24;
export const HERO_CHAIN_ATTACK_COST_PREFIX: readonly number[] = Object.freeze([24, 32, 42]);
export const HERO_CHAIN_ATTACK_COST_MULTIPLIER = 1.13;
export const HERO_CHAIN_ATTACK_DAMAGE_RATIO = 0.5;
export const HERO_CHAIN_ATTACK_MAX_JUMPS = 1;
export const HERO_CHAIN_ATTACK_UPGRADE_ITEM_ID = 'hero_chain_attack_upgrade';

export function normalizeHeroChainAttackUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Clicker RPG Zincirleme Saldırı chance formula:
 *   ChainChance%(lv) = 35 * lv / (lv + 16)
 * Chains to at most 1 other living ghost for 50% of primary damage; never re-chains.
 */
export function getHeroChainAttackPct(upgradeLevel: number): number {
  const lv = normalizeHeroChainAttackUpgradeLevel(upgradeLevel);
  if (lv <= 0) return 0;
  return (35 * lv) / (lv + 16);
}

export function isHeroChainAttackMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Zincirleme Saldırı cost: lv 0..2 = [24, 32, 42], then ×1.13 (tapered past lv 29). */
export function getHeroChainAttackUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_CHAIN_ATTACK_COST_PREFIX,
    HERO_CHAIN_ATTACK_COST_MULTIPLIER,
    normalizeHeroChainAttackUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroChainAttackUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroChainAttackUpgradeLevel(targetUpgradeLevel));
  return `hero_chain_attack_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 7. Alan Hasarı (Area Damage — max 2 nearby living ghosts) — UNLIMITED
// ============================================================================

export const HERO_BASE_AREA_DAMAGE_PCT = 0;
export const HERO_AREA_DAMAGE_STEP_PCT = 1;
export const HERO_MAX_AREA_DAMAGE_PCT = 60;
export const HERO_MAX_AREA_DAMAGE_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_AREA_DAMAGE_BASE_UPGRADE_COST = 28;
export const HERO_AREA_DAMAGE_COST_PREFIX: readonly number[] = Object.freeze([28, 37, 48]);
export const HERO_AREA_DAMAGE_COST_MULTIPLIER = 1.14;
export const HERO_AREA_DAMAGE_MAX_TARGETS = 2;
export const HERO_AREA_DAMAGE_UPGRADE_ITEM_ID = 'hero_area_damage_upgrade';

export function normalizeHeroAreaDamageUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Clicker RPG Alan Hasarı splash percentage formula:
 *   AreaDamage%(lv) = 60 * lv / (lv + 20)
 * Applies splash damage to up to 2 nearest living ghosts; never triggers secondary effects.
 */
export function getHeroAreaDamagePct(upgradeLevel: number): number {
  const lv = normalizeHeroAreaDamageUpgradeLevel(upgradeLevel);
  if (lv <= 0) return 0;
  return (60 * lv) / (lv + 20);
}

export function isHeroAreaDamageMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Alan Hasarı cost: lv 0..2 = [28, 37, 48], then ×1.14. */
export function getHeroAreaDamageUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_AREA_DAMAGE_COST_PREFIX,
    HERO_AREA_DAMAGE_COST_MULTIPLIER,
    normalizeHeroAreaDamageUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroAreaDamageUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroAreaDamageUpgradeLevel(targetUpgradeLevel));
  return `hero_area_damage_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 8. Kombo Ustalığı (Combo Mastery — Replaces Son Darbe in Slot #8) — UNLIMITED
// ============================================================================

export const HERO_BASE_COMBO_MASTERY_BONUS = 0;
export const HERO_COMBO_MASTERY_STEP_BONUS = 1;
export const HERO_MAX_COMBO_MASTERY_UPGRADE_LEVEL = HERO_UNLIMITED_UPGRADE_SAFETY_CAP;
export const HERO_COMBO_MASTERY_BASE_UPGRADE_COST = 24;
export const HERO_COMBO_MASTERY_COST_PREFIX: readonly number[] = Object.freeze([24, 34, 46]);
export const HERO_COMBO_MASTERY_COST_MULTIPLIER = 1.16;
export const HERO_COMBO_MASTERY_UPGRADE_ITEM_ID = 'hero_combo_mastery_upgrade';

export function normalizeHeroComboMasteryUpgradeLevel(raw: unknown): number {
  return normalizeUnlimitedLevel(raw);
}

/**
 * Flat bonus damage per combo step above x1:
 *   ComboBonus = level * Math.max(0, comboMultiplier - 1)
 * At x1 -> +0, x2 -> +level, x3 -> +2*level, x4 -> +3*level, x5 -> +4*level.
 */
export function getHeroComboMasteryBonusDamage(
  upgradeLevel: number,
  comboMultiplier: number
): number {
  const lv = normalizeHeroComboMasteryUpgradeLevel(upgradeLevel);
  if (lv <= 0) return 0;
  const safeCombo = Math.max(1, Math.floor(Number.isFinite(comboMultiplier) ? comboMultiplier : 1));
  return lv * Math.max(0, safeCombo - 1);
}

export function isHeroComboMasteryMaxed(_upgradeLevel: number): boolean {
  return false;
}

/** Next Kombo Ustalığı cost: lv 0..2 = [24, 34, 46], then ×1.16 (tapered past lv 29). */
export function getHeroComboMasteryUpgradeCost(currentUpgradeLevel: number): number {
  return computeUnlimitedUpgradeCost(
    HERO_COMBO_MASTERY_COST_PREFIX,
    HERO_COMBO_MASTERY_COST_MULTIPLIER,
    normalizeHeroComboMasteryUpgradeLevel(currentUpgradeLevel)
  );
}

export function buildHeroComboMasteryUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroComboMasteryUpgradeLevel(targetUpgradeLevel));
  return `hero_combo_mastery_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 9. Legacy Upgrades (Preserved Strictly for Backwards Save Compatibility)
// ============================================================================

export const HERO_BASE_BOSS_MASTERY_PCT = 0;
export const HERO_BOSS_MASTERY_STEP_PCT = 5;
export const HERO_MAX_BOSS_MASTERY_PCT = 50;
export const HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL = 10;
export const HERO_BOSS_MASTERY_BASE_UPGRADE_COST = 750;
export const HERO_BOSS_MASTERY_UPGRADE_ITEM_ID = 'hero_boss_mastery_upgrade';

export function normalizeHeroBossMasteryUpgradeLevel(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.max(0, Math.min(HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL, Math.floor(num)));
}

export function getHeroBossMasteryPct(upgradeLevel: number): number {
  const lv = normalizeHeroBossMasteryUpgradeLevel(upgradeLevel);
  return Math.min(HERO_MAX_BOSS_MASTERY_PCT, lv * HERO_BOSS_MASTERY_STEP_PCT);
}

export function isHeroBossMasteryMaxed(upgradeLevel: number): boolean {
  return normalizeHeroBossMasteryUpgradeLevel(upgradeLevel) >= HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL;
}

export function getHeroBossMasteryUpgradeCost(currentUpgradeLevel: number): number | null {
  const lv = normalizeHeroBossMasteryUpgradeLevel(currentUpgradeLevel);
  if (lv >= HERO_MAX_BOSS_MASTERY_UPGRADE_LEVEL) return null;
  return computeUnlimitedUpgradeCost([HERO_BOSS_MASTERY_BASE_UPGRADE_COST], 1.6, lv);
}

export function buildHeroBossMasteryUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroBossMasteryUpgradeLevel(targetUpgradeLevel));
  return `hero_boss_mastery_upgrade:lv:${safeTarget}`;
}

export const HERO_BASE_LIFE_MASTERY_EXTRA_LIVES = 0;
export const HERO_LIFE_MASTERY_STEP_LIVES = 1;
export const HERO_MAX_LIFE_MASTERY_EXTRA_LIVES = 5;
export const HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL = 5;
export const HERO_LIFE_MASTERY_BASE_UPGRADE_COST = 1500;
export const HERO_LIFE_MASTERY_UPGRADE_ITEM_ID = 'hero_life_mastery_upgrade';

export function normalizeHeroLifeMasteryUpgradeLevel(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.max(0, Math.min(HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL, Math.floor(num)));
}

export function getHeroLifeMasteryExtraLives(upgradeLevel: number): number {
  const lv = normalizeHeroLifeMasteryUpgradeLevel(upgradeLevel);
  return Math.min(HERO_MAX_LIFE_MASTERY_EXTRA_LIVES, lv * HERO_LIFE_MASTERY_STEP_LIVES);
}

export function isHeroLifeMasteryMaxed(upgradeLevel: number): boolean {
  return normalizeHeroLifeMasteryUpgradeLevel(upgradeLevel) >= HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL;
}

export function getHeroLifeMasteryUpgradeCost(currentUpgradeLevel: number): number | null {
  const lv = normalizeHeroLifeMasteryUpgradeLevel(currentUpgradeLevel);
  if (lv >= HERO_MAX_LIFE_MASTERY_UPGRADE_LEVEL) return null;
  return computeUnlimitedUpgradeCost([HERO_LIFE_MASTERY_BASE_UPGRADE_COST], 1.6, lv);
}

export function buildHeroLifeMasteryUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroLifeMasteryUpgradeLevel(targetUpgradeLevel));
  return `hero_life_mastery_upgrade:lv:${safeTarget}`;
}

export const HERO_BASE_EXECUTE_DAMAGE_PCT = 0;
export const HERO_EXECUTE_DAMAGE_STEP_PCT = 10;
export const HERO_MAX_EXECUTE_DAMAGE_PCT = 100;
export const HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL = 10;
export const HERO_EXECUTE_DAMAGE_BASE_UPGRADE_COST = 850;
export const HERO_EXECUTE_DAMAGE_UPGRADE_ITEM_ID = 'hero_execute_damage_upgrade';

export function normalizeHeroExecuteDamageUpgradeLevel(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.max(0, Math.min(HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL, Math.floor(num)));
}

export function getHeroExecuteDamagePct(upgradeLevel: number): number {
  const lv = normalizeHeroExecuteDamageUpgradeLevel(upgradeLevel);
  return Math.min(HERO_MAX_EXECUTE_DAMAGE_PCT, lv * HERO_EXECUTE_DAMAGE_STEP_PCT);
}

export function isHeroExecuteDamageMaxed(upgradeLevel: number): boolean {
  return (
    normalizeHeroExecuteDamageUpgradeLevel(upgradeLevel) >= HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL
  );
}

export function getHeroExecuteDamageUpgradeCost(currentUpgradeLevel: number): number | null {
  const lv = normalizeHeroExecuteDamageUpgradeLevel(currentUpgradeLevel);
  if (lv >= HERO_MAX_EXECUTE_DAMAGE_UPGRADE_LEVEL) return null;
  return computeUnlimitedUpgradeCost([HERO_EXECUTE_DAMAGE_BASE_UPGRADE_COST], 1.6, lv);
}

export function buildHeroExecuteDamageUpgradeKey(targetUpgradeLevel: number): string {
  const safeTarget = Math.max(1, normalizeHeroExecuteDamageUpgradeLevel(targetUpgradeLevel));
  return `hero_execute_damage_upgrade:lv:${safeTarget}`;
}

// ============================================================================
// 10. Compact Turkish Percentage Formatter (For 4×2 Mobile Cards)
// ============================================================================

/**
 * Formats asymptotic percentage values clearly & compactly for narrow mobile upgrade cards
 * so every single level-up shows a crisp, readable stat progression:
 *   0 -> "%0", 0.02 -> "%0,02", 0.199 -> "%0,2", 1.94 -> "%1,9", 15.0 -> "%15"
 */
export function formatCompactPctTr(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '%0';
  if (pct < 0.1) {
    return `%${pct.toFixed(2).replace('.', ',')}`;
  }
  const rounded1 = Math.round(pct * 10) / 10;
  if (Number.isInteger(rounded1)) {
    return `%${rounded1}`;
  }
  return `%${rounded1.toFixed(1).replace('.', ',')}`;
}

// ============================================================================
// 11. Unified Snapshots
// ============================================================================

export interface HeroAttackSnapshot {
  readonly upgradeLevel: number;
  readonly attackPower: number;
  readonly nextAttackPower: number;
  readonly nextUpgradeCost: number;
}

export interface HeroCombatStatsSnapshot {
  readonly attackUpgradeLevel: number;
  readonly attackPower: number;
  readonly nextAttackPower: number;
  readonly nextAttackUpgradeCost: number;

  readonly critChanceUpgradeLevel: number;
  readonly critChancePct: number;
  readonly nextCritChancePct: number | null;
  readonly nextCritChanceUpgradeCost: number | null;
  readonly isCritChanceMaxed: boolean;

  readonly critDamageUpgradeLevel: number;
  readonly critDamageMultiplier: number;
  readonly nextCritDamageMultiplier: number | null;
  readonly critCardChancePct: number;
  readonly nextCritCardChancePct: number;
  readonly nextCritDamageUpgradeCost: number;
  readonly isCritDamageMaxed: boolean;

  readonly doubleStrikeUpgradeLevel: number;
  readonly doubleStrikeChancePct: number;
  readonly nextDoubleStrikeChancePct: number;
  readonly nextDoubleStrikeUpgradeCost: number;
  readonly isDoubleStrikeMaxed: boolean;

  readonly bossMasteryUpgradeLevel: number;
  readonly bossMasteryPct: number;
  readonly nextBossMasteryPct: number | null;
  readonly nextBossMasteryUpgradeCost: number | null;
  readonly isBossMasteryMaxed: boolean;

  readonly goldMasteryUpgradeLevel: number;
  readonly goldMasteryPct: number;
  readonly nextGoldMasteryPct: number;
  readonly nextGoldMasteryUpgradeCost: number;
  readonly isGoldMasteryMaxed: boolean;

  readonly lifeMasteryUpgradeLevel: number;
  readonly lifeMasteryExtraLives: number;
  readonly nextLifeMasteryExtraLives: number | null;
  readonly nextLifeMasteryUpgradeCost: number | null;
  readonly isLifeMasteryMaxed: boolean;

  readonly attackSpeedUpgradeLevel: number;
  readonly attackSpeed: number;
  readonly nextAttackSpeed: number;
  readonly attackSpeedBonusPct: number;
  readonly nextAttackSpeedBonusPct: number;
  readonly autoAttackIntervalSec: number;
  readonly nextAutoAttackIntervalSec: number;
  readonly nextAttackSpeedUpgradeCost: number;
  readonly isAttackSpeedMaxed: boolean;

  readonly chainAttackUpgradeLevel: number;
  readonly chainAttackPct: number;
  readonly nextChainAttackPct: number;
  readonly nextChainAttackUpgradeCost: number;
  readonly isChainAttackMaxed: boolean;

  readonly areaDamageUpgradeLevel: number;
  readonly areaDamagePct: number;
  readonly nextAreaDamagePct: number;
  readonly nextAreaDamageUpgradeCost: number;
  readonly isAreaDamageMaxed: boolean;

  readonly comboMasteryUpgradeLevel: number;
  readonly comboMasteryBonusPerStep: number;
  readonly nextComboMasteryBonusPerStep: number;
  readonly nextComboMasteryUpgradeCost: number;
  readonly isComboMasteryMaxed: boolean;

  readonly executeDamageUpgradeLevel: number;
  readonly executeDamagePct: number;
  readonly nextExecuteDamagePct: number | null;
  readonly nextExecuteDamageUpgradeCost: number | null;
  readonly isExecuteDamageMaxed: boolean;
}

export function getHeroAttackSnapshot(
  source: number | { readonly heroAttackUpgradeLevel?: number } | null | undefined
): HeroAttackSnapshot {
  const rawLevel =
    typeof source === 'number'
      ? source
      : source && typeof source === 'object'
        ? source.heroAttackUpgradeLevel
        : 0;
  const upgradeLevel = normalizeHeroAttackUpgradeLevel(rawLevel);
  const attackPower = getHeroAttackPower(upgradeLevel);
  return {
    upgradeLevel,
    attackPower,
    nextAttackPower: attackPower + 1,
    nextUpgradeCost: getHeroAttackUpgradeCost(upgradeLevel),
  };
}

export function getHeroCombatStatsSnapshot(
  source:
    | {
        readonly heroAttackUpgradeLevel?: number;
        readonly heroCritChanceUpgradeLevel?: number;
        readonly heroCritDamageUpgradeLevel?: number;
        readonly heroDoubleStrikeUpgradeLevel?: number;
        readonly heroBossMasteryUpgradeLevel?: number;
        readonly heroGoldMasteryUpgradeLevel?: number;
        readonly heroLifeMasteryUpgradeLevel?: number;
        readonly heroAttackSpeedUpgradeLevel?: number;
        readonly heroChainAttackUpgradeLevel?: number;
        readonly heroAreaDamageUpgradeLevel?: number;
        readonly heroComboMasteryUpgradeLevel?: number;
        readonly heroExecuteDamageUpgradeLevel?: number;
      }
    | null
    | undefined
): HeroCombatStatsSnapshot {
  const attackUpgradeLevel = normalizeHeroAttackUpgradeLevel(source?.heroAttackUpgradeLevel);
  const attackPower = getHeroAttackPower(attackUpgradeLevel);

  const critDamageUpgradeLevel = normalizeHeroCritDamageUpgradeLevel(
    source?.heroCritDamageUpgradeLevel
  );
  const critCardChancePct = getHeroCritCardChancePct(critDamageUpgradeLevel);
  const nextCritCardChancePct = getHeroCritCardChancePct(critDamageUpgradeLevel + 1);

  const critChanceUpgradeLevel = normalizeHeroCritChanceUpgradeLevel(
    source?.heroCritChanceUpgradeLevel
  );
  // Active crit chance is driven directly by Card #2 ("Kritik Hasar") in Clicker RPG
  const critChancePct = critCardChancePct;

  const doubleStrikeUpgradeLevel = normalizeHeroDoubleStrikeUpgradeLevel(
    source?.heroDoubleStrikeUpgradeLevel
  );
  const doubleStrikeChancePct = getHeroDoubleStrikeChancePct(doubleStrikeUpgradeLevel);

  const bossMasteryUpgradeLevel = normalizeHeroBossMasteryUpgradeLevel(
    source?.heroBossMasteryUpgradeLevel
  );
  const bossMasteryPct = getHeroBossMasteryPct(bossMasteryUpgradeLevel);
  const bossMasteryMaxed = isHeroBossMasteryMaxed(bossMasteryUpgradeLevel);

  const goldMasteryUpgradeLevel = normalizeHeroGoldMasteryUpgradeLevel(
    source?.heroGoldMasteryUpgradeLevel
  );
  const goldMasteryPct = getHeroGoldMasteryPct(goldMasteryUpgradeLevel);

  const lifeMasteryUpgradeLevel = normalizeHeroLifeMasteryUpgradeLevel(
    source?.heroLifeMasteryUpgradeLevel
  );
  const lifeMasteryExtraLives = getHeroLifeMasteryExtraLives(lifeMasteryUpgradeLevel);
  const lifeMasteryMaxed = isHeroLifeMasteryMaxed(lifeMasteryUpgradeLevel);

  const attackSpeedUpgradeLevel = normalizeHeroAttackSpeedUpgradeLevel(
    source?.heroAttackSpeedUpgradeLevel
  );
  const attackSpeed = getHeroAttackSpeed(attackSpeedUpgradeLevel);
  const attackSpeedBonusPct = getHeroAttackSpeedBonusPct(attackSpeedUpgradeLevel);
  const autoAttackIntervalSec = getHeroAutoAttackIntervalSec(attackSpeedUpgradeLevel);

  const chainAttackUpgradeLevel = normalizeHeroChainAttackUpgradeLevel(
    source?.heroChainAttackUpgradeLevel
  );
  const chainAttackPct = getHeroChainAttackPct(chainAttackUpgradeLevel);

  const areaDamageUpgradeLevel = normalizeHeroAreaDamageUpgradeLevel(
    source?.heroAreaDamageUpgradeLevel
  );
  const areaDamagePct = getHeroAreaDamagePct(areaDamageUpgradeLevel);

  const comboMasteryUpgradeLevel = normalizeHeroComboMasteryUpgradeLevel(
    source?.heroComboMasteryUpgradeLevel
  );

  const executeDamageUpgradeLevel = normalizeHeroExecuteDamageUpgradeLevel(
    source?.heroExecuteDamageUpgradeLevel
  );
  const executeDamagePct = getHeroExecuteDamagePct(executeDamageUpgradeLevel);
  const executeDamageMaxed = isHeroExecuteDamageMaxed(executeDamageUpgradeLevel);

  return {
    attackUpgradeLevel,
    attackPower,
    nextAttackPower: attackPower + 1,
    nextAttackUpgradeCost: getHeroAttackUpgradeCost(attackUpgradeLevel),

    critChanceUpgradeLevel,
    critChancePct,
    nextCritChancePct: nextCritCardChancePct,
    nextCritChanceUpgradeCost: getHeroCritDamageUpgradeCost(critDamageUpgradeLevel),
    isCritChanceMaxed: false,

    critDamageUpgradeLevel,
    critDamageMultiplier: HERO_FIXED_CRIT_MULTIPLIER,
    nextCritDamageMultiplier: HERO_FIXED_CRIT_MULTIPLIER,
    critCardChancePct,
    nextCritCardChancePct,
    nextCritDamageUpgradeCost: getHeroCritDamageUpgradeCost(critDamageUpgradeLevel),
    isCritDamageMaxed: false,

    doubleStrikeUpgradeLevel,
    doubleStrikeChancePct,
    nextDoubleStrikeChancePct: getHeroDoubleStrikeChancePct(doubleStrikeUpgradeLevel + 1),
    nextDoubleStrikeUpgradeCost: getHeroDoubleStrikeUpgradeCost(doubleStrikeUpgradeLevel),
    isDoubleStrikeMaxed: false,

    bossMasteryUpgradeLevel,
    bossMasteryPct,
    nextBossMasteryPct: bossMasteryMaxed
      ? null
      : getHeroBossMasteryPct(bossMasteryUpgradeLevel + 1),
    nextBossMasteryUpgradeCost: getHeroBossMasteryUpgradeCost(bossMasteryUpgradeLevel),
    isBossMasteryMaxed: bossMasteryMaxed,

    goldMasteryUpgradeLevel,
    goldMasteryPct,
    nextGoldMasteryPct: getHeroGoldMasteryPct(goldMasteryUpgradeLevel + 1),
    nextGoldMasteryUpgradeCost: getHeroGoldMasteryUpgradeCost(goldMasteryUpgradeLevel),
    isGoldMasteryMaxed: false,

    lifeMasteryUpgradeLevel,
    lifeMasteryExtraLives,
    nextLifeMasteryExtraLives: lifeMasteryMaxed
      ? null
      : getHeroLifeMasteryExtraLives(lifeMasteryUpgradeLevel + 1),
    nextLifeMasteryUpgradeCost: getHeroLifeMasteryUpgradeCost(lifeMasteryUpgradeLevel),
    isLifeMasteryMaxed: lifeMasteryMaxed,

    attackSpeedUpgradeLevel,
    attackSpeed,
    nextAttackSpeed: getHeroAttackSpeed(attackSpeedUpgradeLevel + 1),
    attackSpeedBonusPct,
    nextAttackSpeedBonusPct: getHeroAttackSpeedBonusPct(attackSpeedUpgradeLevel + 1),
    autoAttackIntervalSec,
    nextAutoAttackIntervalSec: getHeroAutoAttackIntervalSec(attackSpeedUpgradeLevel + 1),
    nextAttackSpeedUpgradeCost: getHeroAttackSpeedUpgradeCost(attackSpeedUpgradeLevel),
    isAttackSpeedMaxed: false,

    chainAttackUpgradeLevel,
    chainAttackPct,
    nextChainAttackPct: getHeroChainAttackPct(chainAttackUpgradeLevel + 1),
    nextChainAttackUpgradeCost: getHeroChainAttackUpgradeCost(chainAttackUpgradeLevel),
    isChainAttackMaxed: false,

    areaDamageUpgradeLevel,
    areaDamagePct,
    nextAreaDamagePct: getHeroAreaDamagePct(areaDamageUpgradeLevel + 1),
    nextAreaDamageUpgradeCost: getHeroAreaDamageUpgradeCost(areaDamageUpgradeLevel),
    isAreaDamageMaxed: false,

    comboMasteryUpgradeLevel,
    comboMasteryBonusPerStep: comboMasteryUpgradeLevel,
    nextComboMasteryBonusPerStep: comboMasteryUpgradeLevel + 1,
    nextComboMasteryUpgradeCost: getHeroComboMasteryUpgradeCost(comboMasteryUpgradeLevel),
    isComboMasteryMaxed: false,

    executeDamageUpgradeLevel,
    executeDamagePct,
    nextExecuteDamagePct: executeDamageMaxed
      ? null
      : getHeroExecuteDamagePct(executeDamageUpgradeLevel + 1),
    nextExecuteDamageUpgradeCost: getHeroExecuteDamageUpgradeCost(executeDamageUpgradeLevel),
    isExecuteDamageMaxed: executeDamageMaxed,
  };
}

// ============================================================================
// 12. Centralized Non-Recursive Clicker RPG Combat Resolver
// ============================================================================

export interface HeroCombatAttackInput {
  readonly attackPower: number;
  readonly critChancePct: number;
  readonly comboMasteryLevel?: number;
  readonly comboMultiplier?: number;
  readonly doubleStrikeChancePct?: number;
  readonly chainAttackChancePct?: number;
  readonly areaDamagePct?: number;
}

export interface HeroCombatAttackResolution {
  readonly baseAttackPower: number;
  readonly comboBonusDamage: number;
  readonly preCritDamage: number;
  readonly primaryDamage: number;
  readonly isCrit: boolean;
  readonly critMultiplier: number;
  /** True if Çift Vuruş proc rolled; applies 20% primaryDamage ONLY if a 2nd living ghost exists */
  readonly doubleStrikeTriggered: boolean;
  readonly doubleStrikeDamage: number;
  /** True if Zincirleme Saldırı proc rolled; applies 50% primaryDamage to at most 1 other living ghost */
  readonly chainTriggered: boolean;
  readonly chainDamage: number;
  /** Active Alan Hasarı splash percentage (0..60) */
  readonly areaDamagePct: number;
  /** Splash damage dealt to up to 2 nearest living ghosts (0 if level == 0) */
  readonly areaDamage: number;
}

/**
 * Resolves ONE primary Hero attack (shared identically by Manual Tap and Hero Auto-Attack).
 *
 * Strictly Non-Recursive Contract:
 * 1. Base Primary Damage = attackPower + comboMasteryLevel * max(0, comboMultiplier - 1)
 * 2. Critical Hit roll (fixed 2× multiplier, chance = 60*lv/(lv+300)%)
 * 3. Secondary procs rolled strictly ONCE for primary attacks ONLY:
 *    - Çift Vuruş: 20% of primaryDamage to 2nd living ghost (whiffs if solo)
 *    - Zincirleme Saldırı: 50% of primaryDamage to max 1 other living ghost (never chains again)
 *    - Alan Hasarı: areaDamagePct% of primaryDamage to max 2 nearby living ghosts
 *    Secondary hits NEVER crit and NEVER trigger any secondary effect.
 */
export function resolveHeroCombatAttack(
  input: HeroCombatAttackInput,
  rng: () => number = Math.random
): HeroCombatAttackResolution {
  const baseAttackPower = Math.max(
    HERO_BASE_ATTACK_POWER,
    Math.floor(Number.isFinite(input.attackPower) ? input.attackPower : HERO_BASE_ATTACK_POWER)
  );
  const comboBonusDamage = getHeroComboMasteryBonusDamage(
    input.comboMasteryLevel ?? 0,
    input.comboMultiplier ?? 1
  );
  const preCritDamage = baseAttackPower + comboBonusDamage;

  const safeCritChancePct = Math.max(
    0,
    Math.min(60, Number.isFinite(input.critChancePct) ? input.critChancePct : 0)
  );
  const isCrit = safeCritChancePct > 0 && rng() < safeCritChancePct / 100;
  const primaryDamage = isCrit
    ? Math.max(preCritDamage, Math.round(preCritDamage * HERO_FIXED_CRIT_MULTIPLIER))
    : preCritDamage;

  const safeDoubleStrikePct = Math.max(
    0,
    Math.min(30, Number.isFinite(input.doubleStrikeChancePct) ? input.doubleStrikeChancePct! : 0)
  );
  const doubleStrikeTriggered = safeDoubleStrikePct > 0 && rng() < safeDoubleStrikePct / 100;
  const doubleStrikeDamage = doubleStrikeTriggered
    ? Math.max(1, Math.round(primaryDamage * HERO_DOUBLE_STRIKE_SECONDARY_DAMAGE_RATIO))
    : 0;

  const safeChainPct = Math.max(
    0,
    Math.min(35, Number.isFinite(input.chainAttackChancePct) ? input.chainAttackChancePct! : 0)
  );
  const chainTriggered = safeChainPct > 0 && rng() < safeChainPct / 100;
  const chainDamage = chainTriggered
    ? Math.max(1, Math.round(primaryDamage * HERO_CHAIN_ATTACK_DAMAGE_RATIO))
    : 0;

  const safeAreaPct = Math.max(
    0,
    Math.min(60, Number.isFinite(input.areaDamagePct) ? input.areaDamagePct! : 0)
  );
  const areaDamage =
    safeAreaPct > 0 ? Math.max(1, Math.round(primaryDamage * (safeAreaPct / 100))) : 0;

  return {
    baseAttackPower,
    comboBonusDamage,
    preCritDamage,
    primaryDamage,
    isCrit,
    critMultiplier: isCrit ? HERO_FIXED_CRIT_MULTIPLIER : 1,
    doubleStrikeTriggered,
    doubleStrikeDamage,
    chainTriggered,
    chainDamage,
    areaDamagePct: safeAreaPct,
    areaDamage,
  };
}

// ============================================================================
// 12B. Backwards-Compatible Single-Roll Wrapper
// ============================================================================

export interface HeroDamageRollInput {
  readonly attackPower: number;
  readonly critChancePct: number;
  readonly critDamageMultiplier: number;
  readonly doubleStrikeChancePct?: number;
  readonly bossMasteryPct?: number;
  readonly comboMasteryLevel?: number;
  readonly comboMultiplier?: number;
  readonly isBoss?: boolean;
}

export interface HeroDamageRollResult {
  readonly baseDamage: number;
  readonly damage: number;
  readonly isDoubleStrike: boolean;
  readonly isCrit: boolean;
  readonly critMultiplier: number;
  readonly bossMasteryMultiplier: number;
}

export function rollHeroAttackDamage(
  stats: HeroDamageRollInput,
  rng: () => number = Math.random
): HeroDamageRollResult {
  const resolved = resolveHeroCombatAttack(
    {
      attackPower: stats.attackPower,
      critChancePct: stats.critChancePct,
      comboMasteryLevel: stats.comboMasteryLevel ?? 0,
      comboMultiplier: stats.comboMultiplier ?? 1,
      doubleStrikeChancePct: stats.doubleStrikeChancePct ?? 0,
    },
    rng
  );
  return {
    baseDamage: resolved.preCritDamage,
    damage: resolved.primaryDamage,
    isDoubleStrike: resolved.doubleStrikeTriggered,
    isCrit: resolved.isCrit,
    critMultiplier: resolved.critMultiplier,
    bossMasteryMultiplier: 1,
  };
}

/**
 * Applies hero attack damage to a target's current HP, clamping strictly at >= 0.
 * Formula: max(0, currentHp - damage).
 */
export function applyHeroDamage(currentHp: number, attackDamage: number): number {
  const safeHp = Math.max(0, Math.floor(Number.isFinite(currentHp) ? currentHp : 0));
  const safeDamage = Math.max(1, Math.floor(Number.isFinite(attackDamage) ? attackDamage : 1));
  return Math.max(0, safeHp - safeDamage);
}

// ============================================================================
// 13. Guaranteed Ghost/Boss Kill Gold & Fractional Gold Accumulator
// ============================================================================

/** Global kill-gold balance multiplier (50% reduction) applied strictly once to Normal/Special Ghost kills */
export const GHOST_KILL_GOLD_BALANCE_MULTIPLIER = 0.5;
/** Global kill-gold balance multiplier (50% reduction) applied strictly once to Boss kills */
export const BOSS_KILL_GOLD_BALANCE_MULTIPLIER = 0.5;

function roundGold6(value: number): number {
  return Math.max(0, Math.round(value * 1_000_000) / 1_000_000);
}

export function normalizeFractionalGoldCarry(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const frac = num - Math.floor(num);
  const rounded = roundGold6(frac);
  return rounded >= 1 ? 0 : rounded;
}

/**
 * Exact normal ghost kill gold (may be fractional before accumulation):
 *   baseGold(band) * speciesGoldMult * difficultyGoldMult * (1 + goldMasteryPct / 100) * 0.5
 * Effective base after 50% reduction: Levels 1–10 = 1, Levels 11–20 = 2.
 */
export function calculateNormalGhostKillGold(
  kind: GhostKind,
  level: number,
  difficulty: DifficultyId = DEFAULT_DIFFICULTY,
  goldMasteryPct = 0
): number {
  const baseGold = getBaseGhostGoldForLevel(level);
  const speciesMult = getSpeciesGoldMultiplier(kind);
  const diffMult = getDifficultyClickerGoldMultiplier(difficulty);
  const safeMasteryPct = Math.max(0, Number.isFinite(goldMasteryPct) ? goldMasteryPct : 0);
  const masteryMult = 1 + safeMasteryPct / 100;
  return roundGold6(
    baseGold * speciesMult * diffMult * masteryMult * GHOST_KILL_GOLD_BALANCE_MULTIPLIER
  );
}

/**
 * Exact Boss kill gold (50% reduction applied strictly once; may be fractional before accumulation):
 * - Level 10 first victory effective base = 22 (replay 25% = 5.5)
 * - Level 20 first victory effective base = 38 (replay 25% = 9.5)
 * Multiplied by difficultyGoldMult (Kolay 1.00, Normal 1.12, Usta 1.30)
 * and Gold Mastery (1 + goldMasteryPct / 100).
 */
export function calculateBossKillGoldPrecise(
  bossLevel: number,
  difficulty: DifficultyId = DEFAULT_DIFFICULTY,
  isFirstDefeat = true,
  goldMasteryPct = 0
): number {
  const safeBossLevel = Math.max(10, Math.floor(Number.isFinite(bossLevel) ? bossLevel : 10));
  const spec = getBossContentSpec(safeBossLevel);
  const baseFirstVictory = spec
    ? spec.firstVictoryBaseGold
    : safeBossLevel <= 10
      ? 44
      : safeBossLevel <= 20
        ? 76
        : Math.max(76, Math.round(getBaseGhostGoldForLevel(safeBossLevel) * 9.0));
  const ratio = isFirstDefeat ? 1 : (spec?.replayGoldRatio ?? 0.25);
  const diffMult = getDifficultyClickerGoldMultiplier(difficulty);
  const safeMasteryPct = Math.max(0, Number.isFinite(goldMasteryPct) ? goldMasteryPct : 0);
  const masteryMult = 1 + safeMasteryPct / 100;
  return roundGold6(
    baseFirstVictory * ratio * diffMult * masteryMult * BOSS_KILL_GOLD_BALANCE_MULTIPLIER
  );
}

export interface FractionalGoldAccumulationResult {
  readonly wholeGold: number;
  readonly nextCarry: number;
  readonly rawGold: number;
}

/**
 * Accumulates fractional gold cleanly without losing small percentage gains
 * (e.g., +0.01 from +1% Altın Ustalığı or fractional Boss replay rewards):
 * Grants +1 whole gold every time `carry + rawGold >= 1.0`.
 */
export function accumulateFractionalGold(
  currentCarry: number,
  rawGold: number
): FractionalGoldAccumulationResult {
  const safeCarry = normalizeFractionalGoldCarry(currentCarry);
  const safeRaw = Number.isFinite(rawGold) && rawGold > 0 ? roundGold6(rawGold) : 0;
  if (safeRaw <= 0) {
    return { wholeGold: 0, nextCarry: safeCarry, rawGold: 0 };
  }
  const total = roundGold6(safeCarry + safeRaw);
  const wholeGold = Math.floor(total + 1e-9);
  const nextCarry = normalizeFractionalGoldCarry(total - wholeGold);
  return {
    wholeGold,
    nextCarry,
    rawGold: safeRaw,
  };
}

// ============================================================================
// 14. Centralized Regular Ghost HP System (Clicker RPG Levels 1–20 Formula)
// ============================================================================

/** Starting HP for the very first regular Normal Ghost at Level 1 (Normal difficulty, 2x HP balance). */
export const FIRST_NORMAL_GHOST_BASE_HP = 20;

/** Reference base HP table retained for backwards-compatible imports (2x HP balance). */
export const REGULAR_GHOST_BASE_HP_BY_KIND: Readonly<Record<GhostKind, number>> = Object.freeze({
  normal: 20,
  small: 16,
  approacher: 18,
  tall: 26,
  fat: 32,
  scholar: 36,
  scary: 42,
  fiery: 38,
  prankster: 32,
  wealthy: 34,
  rare: 30,
  giant: 34,
  angry_boss: 36,
  poison_balloon: 38,
  swamp_monster: 40,
});

/**
 * Authoritative Clicker RPG Normal Ghost HP (with 2x HP balance multiplier):
 *   D(L) = 2 + Math.floor((L - 1) / 10)
 *   HP(L) = Math.ceil(5 * D(L) * (1 + 0.01 * ((L - 1) % 10)))
 *   GhostHP = Math.max(1, Math.round(HP(L) * speciesHpMult * difficultyHpMult)) * 2
 */
export function getRegularGhostMaxHp(
  kind: GhostKind,
  level: number,
  _encounterCategory: GhostEncounterCategory = 'standard',
  difficulty: DifficultyId = DEFAULT_DIFFICULTY,
  heroAttackPower?: number
): number {
  return computeNormalGhostHp(kind, level, difficulty, heroAttackPower);
}
