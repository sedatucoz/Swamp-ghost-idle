/**
 * Passive Prestige Infrastructure ("Bataklık Ruhu") for Future 1000-Level Expansion.
 *
 * CRITICAL PHASE CONSTRAINT:
 * - `PRESTIGE_SYSTEM_ENABLED` is strictly `false` in this release.
 * - NO UI button, NO prestige gain during gameplay, NO reset of player gold/crystals/XP/upgrades,
 *   and ZERO active gameplay side effects.
 * - Pure, modular, versioned TypeScript data models, calculators, permanent bonus scaffolding,
 *   shop catalog structure, history log, and atomic reset planner ready for future activation.
 */

export const PRESTIGE_SYSTEM_ENABLED = false as const;
export const PRESTIGE_STATE_VERSION = 1 as const;
export const PRESTIGE_STORAGE_KEY = 'swamp_ghost_prestige_v1';
export const PRESTIGE_CURRENCY_NAME = 'Bataklık Ruhu';
export const PRESTIGE_MIN_UNLOCK_LEVEL = 100;

export type PrestigeBonusId =
  | 'spirit_attack_multiplier'
  | 'spirit_gold_multiplier'
  | 'spirit_crit_chance_bonus'
  | 'spirit_boss_damage_bonus';

export interface SwampSpiritCurrency {
  /** Currently spendable Bataklık Ruhu balance */
  readonly balance: number;
  /** Lifetime cumulative Bataklık Ruhu earned across all prestiges */
  readonly totalEarned: number;
  /** Lifetime cumulative Bataklık Ruhu spent in the Prestige Shop */
  readonly totalSpent: number;
}

export interface PrestigePermanentBonuses {
  /** Multiplicative bonus to hero attack damage (0 = +0%, inactive while system disabled) */
  readonly attackBonusPct: number;
  /** Multiplicative bonus to ghost/boss gold (0 = +0%, inactive while system disabled) */
  readonly goldBonusPct: number;
  /** Flat additive bonus to crit chance percentage (0 = +0%, inactive while system disabled) */
  readonly critChanceBonusPct: number;
  /** Multiplicative bonus to Boss damage (0 = +0%, inactive while system disabled) */
  readonly bossDamageBonusPct: number;
}

export interface PrestigeHistoryEntry {
  readonly id: string;
  readonly prestigeNumber: number;
  readonly timestampMs: number;
  readonly highestLevelReached: number;
  readonly spiritPointsAwarded: number;
  readonly totalGoldEarnedBeforeReset: number;
}

export interface PrestigeShopItemSpec {
  readonly id: PrestigeBonusId;
  readonly name: string;
  readonly description: string;
  readonly baseCost: number;
  readonly costGrowthMultiplier: number;
  readonly bonusPctPerLevel: number;
  readonly maxLevel: number | null; // null = unlimited
}

export interface PrestigeState {
  readonly version: typeof PRESTIGE_STATE_VERSION;
  readonly enabled: boolean;
  readonly prestigeCount: number;
  readonly currency: SwampSpiritCurrency;
  /** Permanent prestige upgrade levels (strictly separate from normal gold upgrades) */
  readonly upgradeLevels: Readonly<Record<PrestigeBonusId, number>>;
  readonly history: readonly PrestigeHistoryEntry[];
  readonly lastPrestigeAtMs: number | null;
}

export interface PrestigeResetEligibilityInput {
  readonly highestLevelReached: number;
  readonly lifetimeGoldEarned: number;
  readonly currentPrestigeCount: number;
}

export interface PrestigeResetPlan {
  readonly canPrestige: boolean;
  readonly reason: 'system_disabled' | 'level_too_low' | 'eligible';
  readonly projectedSpiritGain: number;
  readonly resetsNormalUpgrades: boolean;
  readonly resetsGoldBalance: boolean;
  readonly preservesCrystals: boolean;
  readonly preservesHelpersAndCosmetics: boolean;
  readonly preservesPrestigeCurrencyAndUpgrades: boolean;
}

export const PRESTIGE_SHOP_CATALOG: readonly PrestigeShopItemSpec[] = Object.freeze([
  Object.freeze({
    id: 'spirit_attack_multiplier',
    name: 'Ruhsal Saldırı',
    description: 'Tüm kahraman saldırılarına kalıcı yüzdelik hasar artışı sağlar.',
    baseCost: 5,
    costGrowthMultiplier: 1.35,
    bonusPctPerLevel: 10,
    maxLevel: null,
  }),
  Object.freeze({
    id: 'spirit_gold_multiplier',
    name: 'Bataklık Bereketi',
    description: 'Hayalet ve Boss altın ödüllerine kalıcı yüzdelik artış sağlar.',
    baseCost: 5,
    costGrowthMultiplier: 1.35,
    bonusPctPerLevel: 10,
    maxLevel: null,
  }),
  Object.freeze({
    id: 'spirit_crit_chance_bonus',
    name: 'Kadim Odak',
    description: 'Kritik vuruş ihtimaline kalıcı artış sağlar.',
    baseCost: 10,
    costGrowthMultiplier: 1.5,
    bonusPctPerLevel: 1,
    maxLevel: 20,
  }),
  Object.freeze({
    id: 'spirit_boss_damage_bonus',
    name: 'Kral Avcısı',
    description: 'Boss karşılaşmalarına karşı kalıcı hasar artışı sağlar.',
    baseCost: 8,
    costGrowthMultiplier: 1.4,
    bonusPctPerLevel: 15,
    maxLevel: null,
  }),
]);

export function createInitialPrestigeState(): PrestigeState {
  return {
    version: PRESTIGE_STATE_VERSION,
    enabled: PRESTIGE_SYSTEM_ENABLED,
    prestigeCount: 0,
    currency: {
      balance: 0,
      totalEarned: 0,
      totalSpent: 0,
    },
    upgradeLevels: {
      spirit_attack_multiplier: 0,
      spirit_gold_multiplier: 0,
      spirit_crit_chance_bonus: 0,
      spirit_boss_damage_bonus: 0,
    },
    history: [],
    lastPrestigeAtMs: null,
  };
}

export function normalizePrestigeState(raw: unknown): PrestigeState {
  const initial = createInitialPrestigeState();
  if (!raw || typeof raw !== 'object') {
    return initial;
  }
  const obj = raw as Record<string, unknown>;
  const rawCurrency =
    obj.currency && typeof obj.currency === 'object'
      ? (obj.currency as Record<string, unknown>)
      : {};
  const balance = Math.max(0, Math.floor(Number(rawCurrency.balance) || 0));
  const totalSpent = Math.max(0, Math.floor(Number(rawCurrency.totalSpent) || 0));
  const totalEarned = Math.max(balance + totalSpent, Math.floor(Number(rawCurrency.totalEarned) || 0));

  const rawUpgrades =
    obj.upgradeLevels && typeof obj.upgradeLevels === 'object'
      ? (obj.upgradeLevels as Record<string, unknown>)
      : {};

  const upgradeLevels: Record<PrestigeBonusId, number> = {
    spirit_attack_multiplier: Math.max(0, Math.floor(Number(rawUpgrades.spirit_attack_multiplier) || 0)),
    spirit_gold_multiplier: Math.max(0, Math.floor(Number(rawUpgrades.spirit_gold_multiplier) || 0)),
    spirit_crit_chance_bonus: Math.max(
      0,
      Math.min(20, Math.floor(Number(rawUpgrades.spirit_crit_chance_bonus) || 0))
    ),
    spirit_boss_damage_bonus: Math.max(0, Math.floor(Number(rawUpgrades.spirit_boss_damage_bonus) || 0)),
  };

  const history: PrestigeHistoryEntry[] = [];
  if (Array.isArray(obj.history)) {
    for (const item of obj.history) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      if (typeof r.id !== 'string' || r.id.length === 0) continue;
      history.push({
        id: r.id.slice(0, 80),
        prestigeNumber: Math.max(1, Math.floor(Number(r.prestigeNumber) || 1)),
        timestampMs: Math.max(0, Math.floor(Number(r.timestampMs) || 0)),
        highestLevelReached: Math.max(1, Math.floor(Number(r.highestLevelReached) || 1)),
        spiritPointsAwarded: Math.max(0, Math.floor(Number(r.spiritPointsAwarded) || 0)),
        totalGoldEarnedBeforeReset: Math.max(0, Math.floor(Number(r.totalGoldEarnedBeforeReset) || 0)),
      });
      if (history.length >= 50) break;
    }
  }

  return {
    version: PRESTIGE_STATE_VERSION,
    // Always enforce passive flag while PRESTIGE_SYSTEM_ENABLED === false
    enabled: PRESTIGE_SYSTEM_ENABLED,
    prestigeCount: Math.max(0, Math.floor(Number(obj.prestigeCount) || 0)),
    currency: {
      balance,
      totalEarned,
      totalSpent,
    },
    upgradeLevels,
    history,
    lastPrestigeAtMs:
      typeof obj.lastPrestigeAtMs === 'number' && Number.isFinite(obj.lastPrestigeAtMs)
        ? Math.floor(obj.lastPrestigeAtMs)
        : null,
  };
}

/**
 * Pure future formula for Bataklık Ruhu (Swamp Spirit) prestige points.
 * Always returns 0 while `PRESTIGE_SYSTEM_ENABLED === false` unless `options.previewFormula` is true.
 */
export function calculateProjectedSwampSpiritGain(
  input: PrestigeResetEligibilityInput,
  options?: { readonly previewFormula?: boolean }
): number {
  if (!PRESTIGE_SYSTEM_ENABLED && !options?.previewFormula) {
    return 0;
  }
  const safeLevel = Math.max(0, Math.floor(Number(input.highestLevelReached) || 0));
  if (safeLevel < PRESTIGE_MIN_UNLOCK_LEVEL) {
    return 0;
  }
  const safeGold = Math.max(0, Number(input.lifetimeGoldEarned) || 0);
  const levelComponent = Math.floor(Math.pow(safeLevel - PRESTIGE_MIN_UNLOCK_LEVEL + 10, 1.15) * 0.5);
  const goldComponent = Math.floor(Math.sqrt(safeGold / 1000));
  return Math.max(1, levelComponent + goldComponent);
}

/**
 * Computes effective permanent Prestige bonuses.
 * Strictly returns all zeros while `PRESTIGE_SYSTEM_ENABLED === false` so current gameplay is 100% unaffected.
 */
export function getActivePrestigeBonuses(state: PrestigeState): PrestigePermanentBonuses {
  if (!PRESTIGE_SYSTEM_ENABLED || !state.enabled) {
    return {
      attackBonusPct: 0,
      goldBonusPct: 0,
      critChanceBonusPct: 0,
      bossDamageBonusPct: 0,
    };
  }
  return {
    attackBonusPct: state.upgradeLevels.spirit_attack_multiplier * 10,
    goldBonusPct: state.upgradeLevels.spirit_gold_multiplier * 10,
    critChanceBonusPct: state.upgradeLevels.spirit_crit_chance_bonus * 1,
    bossDamageBonusPct: state.upgradeLevels.spirit_boss_damage_bonus * 15,
  };
}

/**
 * Evaluates whether a prestige reset is eligible.
 * Always reports `canPrestige: false, reason: 'system_disabled'` while `PRESTIGE_SYSTEM_ENABLED === false`.
 */
export function planPrestigeReset(input: PrestigeResetEligibilityInput): PrestigeResetPlan {
  if (!PRESTIGE_SYSTEM_ENABLED) {
    return {
      canPrestige: false,
      reason: 'system_disabled',
      projectedSpiritGain: 0,
      resetsNormalUpgrades: false,
      resetsGoldBalance: false,
      preservesCrystals: true,
      preservesHelpersAndCosmetics: true,
      preservesPrestigeCurrencyAndUpgrades: true,
    };
  }
  const projected = calculateProjectedSwampSpiritGain(input, { previewFormula: true });
  if (input.highestLevelReached < PRESTIGE_MIN_UNLOCK_LEVEL || projected <= 0) {
    return {
      canPrestige: false,
      reason: 'level_too_low',
      projectedSpiritGain: 0,
      resetsNormalUpgrades: true,
      resetsGoldBalance: true,
      preservesCrystals: true,
      preservesHelpersAndCosmetics: true,
      preservesPrestigeCurrencyAndUpgrades: true,
    };
  }
  return {
    canPrestige: true,
    reason: 'eligible',
    projectedSpiritGain: projected,
    resetsNormalUpgrades: true,
    resetsGoldBalance: true,
    preservesCrystals: true,
    preservesHelpersAndCosmetics: true,
    preservesPrestigeCurrencyAndUpgrades: true,
  };
}

/**
 * Atomic prestige execution gate.
 * Strictly returns `{ ok: false, reason: 'system_disabled' }` with unmodified state while passive.
 */
export function executePrestigeReset(
  state: PrestigeState,
  _input: PrestigeResetEligibilityInput
): {
  readonly ok: boolean;
  readonly reason: 'system_disabled' | 'not_eligible' | 'completed';
  readonly spiritAwarded: number;
  readonly state: PrestigeState;
} {
  if (!PRESTIGE_SYSTEM_ENABLED) {
    return {
      ok: false,
      reason: 'system_disabled',
      spiritAwarded: 0,
      state,
    };
  }
  return {
    ok: false,
    reason: 'not_eligible',
    spiritAwarded: 0,
    state,
  };
}

export function getPrestigeShopItemCost(itemId: PrestigeBonusId, currentLevel: number): number | null {
  const spec = PRESTIGE_SHOP_CATALOG.find((item) => item.id === itemId);
  if (!spec) return null;
  const safeLv = Math.max(0, Math.floor(Number(currentLevel) || 0));
  if (spec.maxLevel !== null && safeLv >= spec.maxLevel) return null;
  return Math.max(1, Math.round(spec.baseCost * Math.pow(spec.costGrowthMultiplier, safeLv)));
}
