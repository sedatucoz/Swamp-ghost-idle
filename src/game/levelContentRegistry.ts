/**
 * Extensible Level & Ghost Group Content Registry (Swamp Ghost Clicker RPG).
 *
 * Scope & Strict Content Integrity Policy:
 * - Levels 1–20 are populated EXCLUSIVELY with the existing Swamp Ghost cast and Bosses:
 *     - Levels 1–9:   Group 1 (`normal`, `small`, `approacher`, `tall`, `fat`), 10 kills per level
 *     - Level 10:     Existing `rare` Boss (Bataklık Kralı)
 *     - Levels 11–19: Group 2 (`scholar`, `scary`, `fiery`, `prankster`, `wealthy`), 10 kills per level
 *     - Level 20:     Existing `giant` Boss (Dev Hayalet)
 * - Levels 21–100 contain ZERO fabricated ghost groups, ZERO invented names/art, and ZERO cloned ghosts.
 *   Querying Levels 21–100 cleanly reports `available: false` (`coming_soon`) until real user-supplied
 *   ghost group packs are registered via `registerLevelBandContent(...)` in future content drops.
 */

import { type DifficultyId, getDifficultyProfile, resolveDifficultyId } from './difficulty';
import type { GhostKind } from './types';

export const PLAYABLE_CONTENT_MIN_LEVEL = 1;
export const PLAYABLE_CONTENT_MAX_LEVEL = 20;
export const FUTURE_PLANNED_MAX_LEVEL = 100;
export const NORMAL_LEVEL_KILL_TARGET = 10;
export const BOSS_LEVEL_KILL_TARGET = 1;
/** Global HP balance multiplier applied strictly once to final Normal/Special Ghost HP */
export const GHOST_HP_BALANCE_MULTIPLIER = 2;
/** Global HP balance multiplier applied strictly once to final Boss HP */
export const BOSS_HP_BALANCE_MULTIPLIER = 2;

export type LevelBandId =
  | 'group_1_swamp_basics'
  | 'group_2_swamp_specialists'
  | `future_group_${number}`;

export interface GhostSpeciesCombatProfile {
  readonly kind: GhostKind;
  readonly displayName: string;
  readonly hpMultiplier: number;
  readonly goldMultiplier: number;
  readonly baseXp: number;
}

export interface BossLevelContentSpec {
  readonly level: number;
  readonly tier: number;
  readonly kind: GhostKind;
  readonly name: string;
  /** Boss multiplier = min(25, 20 + (tier - 1) * 0.5) */
  readonly hpMultiplier: number;
  /** Exact first-victory base gold reward (L10 = 8, L20 = 15) */
  readonly firstVictoryBaseGold: number;
  /** Exact replay gold ratio (0.25 = 25% of first-victory gold) */
  readonly replayGoldRatio: number;
  /** Exact base XP awarded once upon Boss defeat */
  readonly baseXp: number;
  readonly timeLimitSeconds: number;
}

export interface LevelContentDefinition {
  readonly level: number;
  readonly available: true;
  readonly bandId: LevelBandId;
  readonly bandLabel: string;
  readonly isBossLevel: boolean;
  /** Normal levels = 10 kills; Boss levels = 1 Boss kill */
  readonly killTarget: number;
  /** Reference player damage D(L) = 2 + floor((L - 1) / 10) */
  readonly referenceDamage: number;
  /** Base normal HP(L) = ceil(5 * D(L) * (1 + 0.01 * ((L - 1) % 10))) */
  readonly baseNormalHp: number;
  /** Base normal ghost gold reward for this band (L1-10 = 2, L11-20 = 4) */
  readonly baseGhostGold: number;
  /** Existing ghost species eligible to spawn on this level */
  readonly ghostSpecies: readonly GhostKind[];
  /** Optional new species introduced on this level */
  readonly introducedSpecies?: GhostKind;
  /** Populated strictly on Boss levels (L10, L20) */
  readonly boss?: BossLevelContentSpec;
}

export interface UnavailableLevelContentSlot {
  readonly level: number;
  readonly available: false;
  readonly status: 'coming_soon' | 'out_of_range';
  readonly bandIndex: number;
  readonly message: string;
}

export type LevelContentLookupResult =
  | LevelContentDefinition
  | UnavailableLevelContentSlot;

export interface FutureLevelBandPack {
  readonly bandId: LevelBandId;
  readonly bandLabel: string;
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly baseGhostGold: number;
  readonly ghostSpeciesByLevel: Readonly<Record<number, readonly GhostKind[]>>;
  readonly bossSpec?: BossLevelContentSpec;
}

/**
 * Authoritative species HP multipliers for the 10 existing Levels 1–20 ghosts.
 * Strictly matches the existing `GhostKind` cast without inventing any new ghosts.
 */
export const SPECIES_HP_MULTIPLIERS: Readonly<Partial<Record<GhostKind, number>>> = Object.freeze({
  small: 0.8,
  approacher: 0.9,
  normal: 1.0,
  prankster: 1.05,
  wealthy: 1.15,
  scholar: 1.2,
  fiery: 1.25,
  tall: 1.3,
  scary: 1.4,
  fat: 1.6,
  // Existing Boss/returnable species fallback multipliers (used only for non-boss admin/rare appearances)
  rare: 1.5,
  giant: 1.7,
  angry_boss: 1.8,
  poison_balloon: 1.9,
  swamp_monster: 2.0,
});

/**
 * Authoritative species Gold multipliers for the 10 existing Levels 1–20 ghosts.
 */
export const SPECIES_GOLD_MULTIPLIERS: Readonly<Partial<Record<GhostKind, number>>> = Object.freeze({
  small: 1.0,
  approacher: 1.0,
  normal: 1.0,
  tall: 1.15,
  prankster: 1.15,
  scholar: 1.25,
  fiery: 1.25,
  scary: 1.25,
  fat: 1.5,
  wealthy: 1.5,
  // Fallback for returnable/special non-boss ghosts
  rare: 1.5,
  giant: 1.5,
  angry_boss: 1.5,
  poison_balloon: 1.5,
  swamp_monster: 1.5,
});

/**
 * Reference Player Damage formula:
 *   D(L) = 2 + Math.floor((L - 1) / 10)
 * Levels 1–10 -> 2, Levels 11–20 -> 3.
 */
export function getReferencePlayerDamage(level: number): number {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  return 2 + Math.floor((safeLevel - 1) / 10);
}

/**
 * Smooth progressive Base Normal Ghost HP (pre-2x multiplier) across Levels 1–20+.
 * Eliminates both the harsh Level 1 Usta/Passive wall and the flat L1–19 plateau so
 * normal ghost HP scales harmoniously with multi-upgrade Hero combat power growth:
 *   HP_pre(L) = Math.ceil(6 + 1.08 * n + 0.056 * n * n)  where n = L - 1
 * Examples (pre-2x -> final Normal x2):
 *   L1  = 6  -> 12 HP (Kolay 8, Normal 12, Usta 14)
 *   L5  = 12 -> 24 HP
 *   L9  = 19 -> 38 HP
 *   L10 = 21 -> 42 HP (Boss 10 base)
 *   L11 = 23 -> 46 HP
 *   L15 = 33 -> 66 HP
 *   L19 = 44 -> 88 HP
 *   L20 = 47 -> 94 HP (Boss 20 base)
 */
export function getBaseNormalGhostHp(level: number): number {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  const n = safeLevel - 1;
  return Math.max(1, Math.ceil(6 + 1.08 * n + 0.056 * n * n));
}

/**
 * Expected baseline Hero Attack Power benchmark for a given level.
 * Used strictly by `computeCombatPowerHpScale` as a soft over-power cushion.
 */
export function getExpectedHeroAttackPowerForLevel(level: number): number {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  return 2 + 0.62 * (safeLevel - 1);
}

/**
 * Soft sub-linear spawn-time-only HP cushion when a player significantly out-scales
 * the level's expected attack power (e.g., via heavy chest/replay farming).
 * - Returns strictly `1.0` when `heroAttackPower` is omitted or at/below expected power
 *   (NEVER punishes standard or passive progression).
 * - Sub-linear (`1 + 0.36 * (ratio - 1)^0.72`, capped at `2.0x`) so upgrading ALWAYS
 *   makes kills noticeably faster while preventing late levels from collapsing to 3-second melts.
 * - Evaluated strictly at ghost/Boss spawn time — NEVER mutates living ghosts on screen.
 */
export function computeCombatPowerHpScale(
  level: number,
  heroAttackPower?: number
): number {
  if (heroAttackPower === undefined || !Number.isFinite(heroAttackPower) || heroAttackPower <= 0) {
    return 1.0;
  }
  const expected = getExpectedHeroAttackPowerForLevel(level);
  if (heroAttackPower <= expected) {
    return 1.0;
  }
  const ratio = heroAttackPower / expected;
  return Math.min(2.0, 1 + 0.36 * Math.pow(ratio - 1, 0.72));
}

/**
 * Difficulty HP multipliers:
 * - Kolay (easy):   0.90
 * - Normal (normal): 1.00
 * - Usta (master):  1.15
 */
export function getDifficultyHpMultiplier(difficulty: DifficultyId = 'normal'): number {
  const resolved = resolveDifficultyId(difficulty);
  return getDifficultyProfile(resolved).hpMultiplier;
}

/**
 * Difficulty Gold multipliers:
 * - Kolay (easy):   1.00
 * - Normal (normal): 1.10
 * - Usta (master):  1.20
 */
export function getDifficultyClickerGoldMultiplier(difficulty: DifficultyId = 'normal'): number {
  const resolved = resolveDifficultyId(difficulty);
  return getDifficultyProfile(resolved).goldMultiplier;
}

export function getSpeciesHpMultiplier(kind: GhostKind): number {
  return SPECIES_HP_MULTIPLIERS[kind] ?? 1.0;
}

export function getSpeciesGoldMultiplier(kind: GhostKind): number {
  return SPECIES_GOLD_MULTIPLIERS[kind] ?? 1.0;
}

/**
 * Boss HP multiplier formula:
 *   Tier 1 (L10) = 21.0, Tier 2 (L20) = 25.0, scaling smoothly to cap 30.0.
 */
export function getBossHpMultiplierForTier(tier: number): number {
  const safeTier = Math.max(1, Math.floor(Number.isFinite(tier) ? tier : 1));
  if (safeTier === 1) return 23.0;
  if (safeTier === 2) return 27.0;
  return Math.min(32.0, 27.0 + (safeTier - 2) * 1.25);
}

/**
 * Difficulty Boss HP scale (keeps Easy forgiving yet exciting, Normal crisp, Master intense).
 */
function getBossDifficultyHpMultiplier(difficulty: DifficultyId = 'normal'): number {
  const resolved = resolveDifficultyId(difficulty);
  if (resolved === 'easy' || resolved === 'very_easy') return 0.74;
  if (resolved === 'master') return 1.14;
  return 1.0;
}

/**
 * Computes final integer Boss HP for a Boss level, difficulty, and optional spawn-time heroAttackPower:
 *   previousHp = Math.max(1, Math.round(NormalHP(L) * BossMultiplier * bossDiffMult * powerScale))
 *   BossHP = Math.max(1, Math.round(previousHp * BOSS_HP_BALANCE_MULTIPLIER))
 */
export function computeBossMaxHpForLevel(
  bossLevel: number,
  difficulty: DifficultyId = 'normal',
  heroAttackPower?: number
): number {
  const safeLevel = Math.max(10, Math.floor(Number.isFinite(bossLevel) ? bossLevel : 10));
  const tier = Math.max(1, Math.floor(safeLevel / 10));
  const normalHp = getBaseNormalGhostHp(safeLevel);
  const bossMult = getBossHpMultiplierForTier(tier);
  const diffMult = getBossDifficultyHpMultiplier(difficulty);
  const powerScale = computeCombatPowerHpScale(safeLevel, heroAttackPower);
  const preBalanceHp = Math.max(1, Math.round(normalHp * bossMult * diffMult * powerScale));
  return Math.max(1, Math.round(preBalanceHp * BOSS_HP_BALANCE_MULTIPLIER));
}

/**
 * Computes final integer Normal Ghost HP for species, level, difficulty, and optional spawn-time heroAttackPower:
 *   previousHp = Math.max(1, Math.round(HP(L) * speciesHpMult * difficultyHpMult * powerScale))
 *   GhostHP = Math.max(1, Math.round(previousHp * GHOST_HP_BALANCE_MULTIPLIER))
 */
export function computeNormalGhostHp(
  kind: GhostKind,
  level: number,
  difficulty: DifficultyId = 'normal',
  heroAttackPower?: number
): number {
  const baseHp = getBaseNormalGhostHp(level);
  const speciesMult = getSpeciesHpMultiplier(kind);
  const diffMult = getDifficultyHpMultiplier(difficulty);
  const powerScale = computeCombatPowerHpScale(level, heroAttackPower);
  const preBalanceHp = Math.max(1, Math.round(baseHp * speciesMult * diffMult * powerScale));
  return Math.max(1, Math.round(preBalanceHp * GHOST_HP_BALANCE_MULTIPLIER));
}

/**
 * Smooth continuous base guaranteed gold (pre-0.5x kill-gold balance scale) across Levels 1–20+.
 * Eliminates the abrupt 2x Level 11 cliff while scaling organically with rising upgrade costs:
 * - Level 1:  2.60 (effective 1.30)
 * - Level 5:  3.88 (effective 1.94)
 * - Level 10: 5.48 (effective 2.74)
 * - Level 11: 5.80 (effective 2.90)
 * - Level 15: 7.08 (effective 3.54)
 * - Level 19: 8.36 (effective 4.18)
 */
export function getBaseGhostGoldForLevel(level: number): number {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  const registered = registeredFutureLevels.get(safeLevel);
  if (registered) {
    return registered.baseGhostGold;
  }
  return Number((2.6 + 0.32 * (safeLevel - 1)).toFixed(2));
}

// ============================================================================
// Built-In Real Content Definitions: STRICTLY Levels 1–20 ONLY
// ============================================================================

const LEVEL_10_BOSS_SPEC: BossLevelContentSpec = Object.freeze({
  level: 10,
  tier: 1,
  kind: 'rare',
  name: 'Bataklık Kralı',
  hpMultiplier: getBossHpMultiplierForTier(1), // 21.0
  firstVictoryBaseGold: 44, // 22 effective base gold after 0.5x kill-gold balance scale
  replayGoldRatio: 0.25,
  baseXp: 100,
  timeLimitSeconds: 135,
});

const LEVEL_20_BOSS_SPEC: BossLevelContentSpec = Object.freeze({
  level: 20,
  tier: 2,
  kind: 'giant',
  name: 'Dev Hayalet',
  hpMultiplier: getBossHpMultiplierForTier(2), // 25.0
  firstVictoryBaseGold: 76, // 38 effective base gold after 0.5x kill-gold balance scale
  replayGoldRatio: 0.25,
  baseXp: 200,
  timeLimitSeconds: 150,
});

function buildBuiltinLevels1To20(): ReadonlyMap<number, LevelContentDefinition> {
  const map = new Map<number, LevelContentDefinition>();

  const group1SpeciesByLevel: Record<number, readonly GhostKind[]> = {
    1: ['normal'],
    2: ['normal', 'small'],
    3: ['normal', 'small', 'approacher'],
    4: ['normal', 'small', 'approacher', 'tall'],
    5: ['normal', 'small', 'approacher', 'tall', 'fat'],
    6: ['normal', 'small', 'approacher', 'tall', 'fat'],
    7: ['normal', 'small', 'approacher', 'tall', 'fat'],
    8: ['normal', 'small', 'approacher', 'tall', 'fat'],
    9: ['normal', 'small', 'approacher', 'tall', 'fat'],
  };

  const group1Intro: Partial<Record<number, GhostKind>> = {
    1: 'normal',
    2: 'small',
    3: 'approacher',
    4: 'tall',
    5: 'fat',
  };

  for (let lvl = 1; lvl <= 9; lvl++) {
    map.set(
      lvl,
      Object.freeze({
        level: lvl,
        available: true as const,
        bandId: 'group_1_swamp_basics' as const,
        bandLabel: '1. Grup — Bataklık Başlangıcı',
        isBossLevel: false,
        killTarget: NORMAL_LEVEL_KILL_TARGET,
        referenceDamage: getReferencePlayerDamage(lvl),
        baseNormalHp: computeNormalGhostHp('normal', lvl, 'normal'),
        baseGhostGold: 2,
        ghostSpecies: Object.freeze([...group1SpeciesByLevel[lvl]]),
        ...(group1Intro[lvl] ? { introducedSpecies: group1Intro[lvl] } : {}),
      })
    );
  }

  map.set(
    10,
    Object.freeze({
      level: 10,
      available: true as const,
      bandId: 'group_1_swamp_basics' as const,
      bandLabel: '1. Grup Boss — Bataklık Kralı',
      isBossLevel: true,
      killTarget: BOSS_LEVEL_KILL_TARGET,
      referenceDamage: getReferencePlayerDamage(10),
      baseNormalHp: computeNormalGhostHp('normal', 10, 'normal'),
      baseGhostGold: 2,
      ghostSpecies: Object.freeze(['rare'] as const),
      boss: LEVEL_10_BOSS_SPEC,
    })
  );

  const group2SpeciesByLevel: Record<number, readonly GhostKind[]> = {
    11: ['scholar'],
    12: ['scholar', 'scary'],
    13: ['scholar', 'scary', 'fiery'],
    14: ['scholar', 'scary', 'fiery', 'prankster'],
    15: ['scholar', 'scary', 'fiery', 'prankster', 'wealthy'],
    16: ['scholar', 'scary', 'fiery', 'prankster', 'wealthy'],
    17: ['scholar', 'scary', 'fiery', 'prankster', 'wealthy'],
    18: ['scholar', 'scary', 'fiery', 'prankster', 'wealthy'],
    19: ['scholar', 'scary', 'fiery', 'prankster', 'wealthy'],
  };

  const group2Intro: Partial<Record<number, GhostKind>> = {
    11: 'scholar',
    12: 'scary',
    13: 'fiery',
    14: 'prankster',
    15: 'wealthy',
  };

  for (let lvl = 11; lvl <= 19; lvl++) {
    map.set(
      lvl,
      Object.freeze({
        level: lvl,
        available: true as const,
        bandId: 'group_2_swamp_specialists' as const,
        bandLabel: '2. Grup — Bataklık Uzmanları',
        isBossLevel: false,
        killTarget: NORMAL_LEVEL_KILL_TARGET,
        referenceDamage: getReferencePlayerDamage(lvl),
        baseNormalHp: computeNormalGhostHp('normal', lvl, 'normal'),
        baseGhostGold: 4,
        ghostSpecies: Object.freeze([...group2SpeciesByLevel[lvl]]),
        ...(group2Intro[lvl] ? { introducedSpecies: group2Intro[lvl] } : {}),
      })
    );
  }

  map.set(
    20,
    Object.freeze({
      level: 20,
      available: true as const,
      bandId: 'group_2_swamp_specialists' as const,
      bandLabel: '2. Grup Boss — Dev Hayalet',
      isBossLevel: true,
      killTarget: BOSS_LEVEL_KILL_TARGET,
      referenceDamage: getReferencePlayerDamage(20),
      baseNormalHp: computeNormalGhostHp('normal', 20, 'normal'),
      baseGhostGold: 4,
      ghostSpecies: Object.freeze(['giant'] as const),
      boss: LEVEL_20_BOSS_SPEC,
    })
  );

  return map;
}

const BUILTIN_LEVEL_REGISTRY: ReadonlyMap<number, LevelContentDefinition> =
  buildBuiltinLevels1To20();

/**
 * Runtime extension store for future user-supplied Level 21–100 content packs.
 * Remains strictly EMPTY by default so no fabricated 21–100 content ever ships.
 */
const registeredFutureLevels = new Map<number, LevelContentDefinition>();

/**
 * Registers a real future level band pack (e.g. Levels 21–30, 31–40, ..., 91–100)
 * once the developer supplies authentic ghost assets and configs.
 * Never overwrites built-in Levels 1–20.
 */
export function registerFutureLevelBandPack(pack: FutureLevelBandPack): {
  readonly ok: boolean;
  readonly registeredLevels: number;
  readonly error?: string;
} {
  const minL = Math.floor(pack.minLevel);
  const maxL = Math.floor(pack.maxLevel);
  if (minL <= PLAYABLE_CONTENT_MAX_LEVEL || maxL > FUTURE_PLANNED_MAX_LEVEL || minL > maxL) {
    return {
      ok: false,
      registeredLevels: 0,
      error: 'Gelecek bölüm paketleri yalnızca 21–100 aralığına kaydedilebilir.',
    };
  }
  let count = 0;
  for (let lvl = minL; lvl <= maxL; lvl++) {
    const isBoss = pack.bossSpec?.level === lvl;
    const species = isBoss && pack.bossSpec
      ? [pack.bossSpec.kind]
      : pack.ghostSpeciesByLevel[lvl] ?? [];
    if (species.length === 0) {
      continue;
    }
    registeredFutureLevels.set(
      lvl,
      Object.freeze({
        level: lvl,
        available: true as const,
        bandId: pack.bandId,
        bandLabel: pack.bandLabel,
        isBossLevel: isBoss,
        killTarget: isBoss ? BOSS_LEVEL_KILL_TARGET : NORMAL_LEVEL_KILL_TARGET,
        referenceDamage: getReferencePlayerDamage(lvl),
        baseNormalHp: computeNormalGhostHp('normal', lvl, 'normal'),
        baseGhostGold: Math.max(1, pack.baseGhostGold),
        ghostSpecies: Object.freeze([...species]),
        ...(isBoss && pack.bossSpec ? { boss: pack.bossSpec } : {}),
      })
    );
    count += 1;
  }
  return { ok: count > 0, registeredLevels: count };
}

/**
 * Clears dynamically registered future test packs (strictly preserves built-in Levels 1–20).
 */
export function clearRegisteredFutureLevelPacks(): void {
  registeredFutureLevels.clear();
}

/**
 * Looks up content availability & definition for any level 1–100+.
 * Levels 1–20 always resolve to real built-in definitions.
 * Levels 21–100 return `available: false` (`coming_soon`) unless explicitly registered later.
 */
export function getLevelContentDefinition(level: number): LevelContentLookupResult {
  const safeLevel = Math.floor(Number.isFinite(level) ? level : 1);
  if (safeLevel < PLAYABLE_CONTENT_MIN_LEVEL) {
    return {
      level: safeLevel,
      available: false,
      status: 'out_of_range',
      bandIndex: 0,
      message: 'Geçersiz bölüm numarası.',
    };
  }
  const builtin = BUILTIN_LEVEL_REGISTRY.get(safeLevel);
  if (builtin) return builtin;

  const dynamic = registeredFutureLevels.get(safeLevel);
  if (dynamic) return dynamic;

  if (safeLevel <= FUTURE_PLANNED_MAX_LEVEL) {
    return {
      level: safeLevel,
      available: false,
      status: 'coming_soon',
      bandIndex: Math.ceil(safeLevel / 10),
      message: `Bölüm ${safeLevel} yakında gelecek — şu an yalnızca 1–20. bölümler oynanabilir.`,
    };
  }

  return {
    level: safeLevel,
    available: false,
    status: 'out_of_range',
    bandIndex: Math.ceil(safeLevel / 10),
    message: 'Bu bölüm henüz içerik planında yer almıyor.',
  };
}

export function isLevelContentAvailable(level: number): boolean {
  return getLevelContentDefinition(level).available;
}

export function getRegisteredPlayableLevelCount(): number {
  return BUILTIN_LEVEL_REGISTRY.size + registeredFutureLevels.size;
}

export function getHighestAvailableContentLevel(): number {
  let max = PLAYABLE_CONTENT_MAX_LEVEL;
  for (const lvl of registeredFutureLevels.keys()) {
    if (lvl > max) max = lvl;
  }
  return max;
}

export function getLevelKillTarget(level: number): number {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  const entry = getLevelContentDefinition(safeLevel);
  if (entry.available) {
    return entry.killTarget;
  }
  return safeLevel % 10 === 0 ? BOSS_LEVEL_KILL_TARGET : NORMAL_LEVEL_KILL_TARGET;
}

export function getBossContentSpec(bossLevel: number): BossLevelContentSpec | null {
  const entry = getLevelContentDefinition(bossLevel);
  if (entry.available && entry.isBossLevel && entry.boss) {
    return entry.boss;
  }
  return null;
}

export function getAllBuiltinLevels1To20(): readonly LevelContentDefinition[] {
  const list: LevelContentDefinition[] = [];
  for (let lvl = 1; lvl <= PLAYABLE_CONTENT_MAX_LEVEL; lvl++) {
    const def = BUILTIN_LEVEL_REGISTRY.get(lvl);
    if (def) list.push(def);
  }
  return list;
}
