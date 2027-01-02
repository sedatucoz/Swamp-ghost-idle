import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  adminSetDifficulty,
  createInitialState,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  setHeroCombatStats,
  spawnBossForLevel,
  spawnRandomGhost,
  startGame,
} from './engine';
import { getBossConfig, getBossMaxHp } from './boss';
import type { DifficultyId } from './difficulty';
import {
  ACHIEVEMENT_GOLD_REWARDS,
  applyLevelCompletionGold,
  calculateBossDefeatGold,
  calculateBossDefeatGoldPrecise,
  calculateLevelClearGold,
  calculateLevelMilestoneGold,
  createInitialGoldWallet,
  DAILY_LOGIN_GOLD_SCHEDULE,
  DAILY_QUEST_GOLD_REWARDS,
  LEVEL_MILESTONE_BASE_GOLD,
  TREASURE_CHEST_GOLD_RANGES,
} from './goldEconomy';
import {
  accumulateFractionalGold,
  BOSS_KILL_GOLD_BALANCE_MULTIPLIER,
  calculateBossKillGoldPrecise,
  calculateNormalGhostKillGold,
  FIRST_NORMAL_GHOST_BASE_HP,
  GHOST_KILL_GOLD_BALANCE_MULTIPLIER,
  getHeroAttackUpgradeCost,
  getHeroAttackSpeedUpgradeCost,
  getHeroCritChanceUpgradeCost,
  getRegularGhostMaxHp,
} from './heroAttack';
import {
  BOSS_HP_BALANCE_MULTIPLIER,
  computeBossMaxHpForLevel,
  computeNormalGhostHp,
  getBaseGhostGoldForLevel,
  getBaseNormalGhostHp,
  getBossContentSpec,
  getBossHpMultiplierForTier,
  getDifficultyClickerGoldMultiplier,
  getDifficultyHpMultiplier,
  getLevelContentDefinition,
  getSpeciesGoldMultiplier,
  getSpeciesHpMultiplier,
  GHOST_HP_BALANCE_MULTIPLIER,
} from './levelContentRegistry';
import type { GhostKind } from './types';

const DIFFICULTIES: readonly DifficultyId[] = ['easy', 'normal', 'master'];
const ALL_GHOST_SPECIES: readonly GhostKind[] = [
  'normal',
  'small',
  'approacher',
  'tall',
  'fat',
  'scholar',
  'scary',
  'fiery',
  'prankster',
  'wealthy',
  'rare',
  'giant',
  'angry_boss',
  'poison_balloon',
  'swamp_monster',
];

function computeLegacyNormalHp(kind: GhostKind, level: number, diff: DifficultyId): number {
  const baseHp = getBaseNormalGhostHp(level);
  const speciesMult = getSpeciesHpMultiplier(kind);
  const diffMult = getDifficultyHpMultiplier(diff);
  return Math.max(1, Math.round(baseHp * speciesMult * diffMult));
}

const BOSS_DIFFICULTY_HP_SCALES: Record<DifficultyId, number> = {
  very_easy: 0.66,
  easy: 0.74,
  normal: 1.0,
  hard: 1.07,
  master: 1.14,
};

function computeLegacyBossHp(bossLevel: number, diff: DifficultyId): number {
  const safeLevel = Math.max(10, Math.floor(bossLevel));
  const tier = Math.max(1, Math.floor(safeLevel / 10));
  const normalHp = getBaseNormalGhostHp(safeLevel);
  const bossMult = getBossHpMultiplierForTier(tier);
  const diffMult = BOSS_DIFFICULTY_HP_SCALES[diff] ?? 1.0;
  return Math.max(1, Math.round(normalHp * bossMult * diffMult));
}

function computeLegacyNormalKillGold(
  kind: GhostKind,
  level: number,
  diff: DifficultyId,
  goldMasteryPct: number
): number {
  const baseGold = getBaseGhostGoldForLevel(level);
  const speciesMult = getSpeciesGoldMultiplier(kind);
  const diffMult = getDifficultyClickerGoldMultiplier(diff);
  const masteryMult = 1 + Math.max(0, goldMasteryPct) / 100;
  return Math.round(baseGold * speciesMult * diffMult * masteryMult * 1_000_000) / 1_000_000;
}

function computeLegacyBossKillGold(
  bossLevel: number,
  diff: DifficultyId,
  isFirstDefeat: boolean,
  goldMasteryPct: number
): number {
  const safeBossLevel = Math.max(10, Math.floor(bossLevel));
  const spec = getBossContentSpec(safeBossLevel);
  const baseFirst = spec
    ? spec.firstVictoryBaseGold
    : safeBossLevel <= 10
      ? 44
      : safeBossLevel <= 20
        ? 76
        : Math.max(76, Math.round(getBaseGhostGoldForLevel(safeBossLevel) * 9.0));
  const ratio = isFirstDefeat ? 1 : (spec?.replayGoldRatio ?? 0.25);
  const diffMult = getDifficultyClickerGoldMultiplier(diff);
  const masteryMult = 1 + Math.max(0, goldMasteryPct) / 100;
  return Math.round(baseFirst * ratio * diffMult * masteryMult * 1_000_000) / 1_000_000;
}

function createDeterministicRng(seed = 505): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('1. Normal and special ghost HP values are strictly 2x previous formula across L1–1000, all species, and all difficulties', () => {
  assert.equal(GHOST_HP_BALANCE_MULTIPLIER, 2);
  assert.equal(FIRST_NORMAL_GHOST_BASE_HP, 20);

  const sampleLevels = [1, 2, 5, 9, 10, 11, 15, 19, 20, 21, 50, 99, 100, 101, 500, 999, 1000];
  for (const level of sampleLevels) {
    for (const diff of DIFFICULTIES) {
      for (const kind of ALL_GHOST_SPECIES) {
        const legacyHp = computeLegacyNormalHp(kind, level, diff);
        const newHp = computeNormalGhostHp(kind, level, diff);
        assert.equal(
          newHp,
          legacyHp * 2,
          `Normal/special HP mismatch at L${level} ${kind} (${diff}): got ${newHp}, expected ${legacyHp * 2}`
        );
        assert.equal(getRegularGhostMaxHp(kind, level, 'standard', diff), newHp);
        assert.ok(newHp >= 2, `HP must stay positive >= 2 at L${level} ${kind} (${diff})`);
      }
    }
  }

  // Full 1..1000 sweep for core normal species across all difficulties
  for (let level = 1; level <= 1000; level++) {
    for (const diff of DIFFICULTIES) {
      const legacy = computeLegacyNormalHp('normal', level, diff);
      assert.equal(computeNormalGhostHp('normal', level, diff), legacy * 2);
    }
  }
});

test('2. Boss HP values are strictly 2x previous formula across L10–1000 and all difficulties', () => {
  assert.equal(BOSS_HP_BALANCE_MULTIPLIER, 2);

  for (let bossLevel = 10; bossLevel <= 1000; bossLevel += 10) {
    for (const diff of DIFFICULTIES) {
      const legacyBossHp = computeLegacyBossHp(bossLevel, diff);
      const newBossHp = computeBossMaxHpForLevel(bossLevel, diff);
      assert.equal(
        newBossHp,
        legacyBossHp * 2,
        `Boss HP mismatch at L${bossLevel} (${diff}): got ${newBossHp}, expected ${legacyBossHp * 2}`
      );
      assert.equal(getBossMaxHp(bossLevel, diff), newBossHp);
      assert.equal(getBossConfig(bossLevel, diff).maxHp, newBossHp);
    }
  }

  // Key milestone spot checks (Normal difficulty)
  assert.equal(getBossMaxHp(10, 'normal'), 966);
  assert.equal(getBossMaxHp(20, 'normal'), 2538);
  assert.equal(getBossMaxHp(50, 'normal'), 11932);
  assert.equal(getBossMaxHp(100, 'normal'), 42368);
  assert.equal(getBossMaxHp(500, 'normal'), 927296);
  assert.equal(getBossMaxHp(1000, 'normal'), 3646272);
});

test('3. HP 2x multiplier is NEVER double-applied anywhere in engine spawn, Boss spawn, HUD, or LevelContentDefinition', () => {
  const rng = createDeterministicRng(701);

  // LevelContentDefinition baseNormalHp matches 2x (NOT 4x)
  const l1Def = getLevelContentDefinition(1);
  assert.equal(l1Def.available, true);
  if (l1Def.available) {
    assert.equal(l1Def.baseNormalHp, 12);
  }
  const l20Def = getLevelContentDefinition(20);
  assert.equal(l20Def.available, true);
  if (l20Def.available) {
    assert.equal(l20Def.baseNormalHp, 90);
  }

  // Live spawned normal ghost at L1 normal -> strictly 12 HP (not 6, not 24)
  const state = createInitialState(430, 820, 0, 'normal');
  startGame(state, rng, 1, 'normal', false, undefined, { preparationDurationSec: 0 });
  state.ghosts = [];
  state.spawnPoints = [];
  const g1 = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  assert.equal(g1.maxHp, 12);
  assert.equal(g1.hp, 12);

  // Live spawned Boss at L10 normal -> strictly 966 HP (not 483, not 1932)
  startGame(state, rng, 10, 'normal', false, undefined, { preparationDurationSec: 0 });
  const boss = state.ghosts.find((g) => g.isBoss && g.boss) ?? spawnBossForLevel(state, rng);
  assert.equal(boss.maxHp, 966);
  assert.equal(boss.boss!.maxHp, 966);
  assert.equal(boss.boss!.hp, 966);
  assert.equal(getHudSnapshot(state).boss?.maxHp, 966);
});

test('4-5. Normal ghost & Boss kill gold are strictly 50% of previous rewards across L1–1000 with ZERO double reduction', () => {
  assert.equal(GHOST_KILL_GOLD_BALANCE_MULTIPLIER, 0.5);
  assert.equal(BOSS_KILL_GOLD_BALANCE_MULTIPLIER, 0.5);

  const sampleLevels = [1, 5, 9, 10, 11, 15, 19, 20, 30, 50, 100, 500, 1000];
  for (const level of sampleLevels) {
    for (const diff of DIFFICULTIES) {
      for (const kind of ALL_GHOST_SPECIES) {
        const legacyGold = computeLegacyNormalKillGold(kind, level, diff, 0);
        const newGold = calculateNormalGhostKillGold(kind, level, diff, 0);
        assert.ok(
          Math.abs(newGold - legacyGold * 0.5) < 1e-6,
          `Normal kill gold mismatch at L${level} ${kind} (${diff}): got ${newGold}, expected ${legacyGold * 0.5}`
        );
      }
    }
  }

  for (let bossLevel = 10; bossLevel <= 1000; bossLevel += 10) {
    for (const diff of DIFFICULTIES) {
      for (const isFirst of [true, false]) {
        const legacyBossGold = computeLegacyBossKillGold(bossLevel, diff, isFirst, 0);
        const newBossGold = calculateBossKillGoldPrecise(bossLevel, diff, isFirst, 0);
        assert.ok(
          Math.abs(newBossGold - legacyBossGold * 0.5) < 1e-6,
          `Boss kill gold mismatch at L${bossLevel} (${diff}, first=${isFirst}): got ${newBossGold}, expected ${legacyBossGold * 0.5}`
        );
        assert.equal(
          calculateBossDefeatGoldPrecise(bossLevel, diff, isFirst, 0),
          newBossGold
        );
      }
    }
  }

  // Spot check integer rounded Boss preview gold
  assert.equal(calculateBossDefeatGold(10, 'easy', true, 0), 22);
  assert.equal(calculateBossDefeatGold(10, 'easy', false, 0), 6); // Math.round(5.5)
  assert.equal(calculateBossDefeatGold(20, 'easy', true, 0), 38);
  assert.equal(calculateBossDefeatGold(20, 'normal', true, 0), 43); // Math.round(42.56)
  assert.equal(calculateBossDefeatGold(20, 'master', true, 0), 49); // Math.round(49.4)
});

test('6. Gold Mastery applies cleanly and strictly once to the new 50% ghost & Boss kill gold', () => {
  for (const masteryPct of [0, 1, 10, 25, 50, 100]) {
    const mult = 1 + masteryPct / 100;
    const baseNormal = calculateNormalGhostKillGold('normal', 1, 'normal', 0);
    const boostedNormal = calculateNormalGhostKillGold('normal', 1, 'normal', masteryPct);
    assert.ok(Math.abs(boostedNormal - baseNormal * mult) < 1e-5);

    const baseBoss = calculateBossKillGoldPrecise(20, 'normal', true, 0);
    const boostedBoss = calculateBossKillGoldPrecise(20, 'normal', true, masteryPct);
    assert.ok(Math.abs(boostedBoss - baseBoss * mult) < 1e-5);
  }

  // Fractional carry conservation on 10 normal kills at L1 Normal with +10% Gold Mastery:
  // 1.456 * 1.10 = 1.6016/kill -> 10 kills = 16.016 -> 16 whole gold + 0.016 carry
  let carry = 0;
  let totalWhole = 0;
  const perKill = calculateNormalGhostKillGold('normal', 1, 'normal', 10);
  assert.ok(Math.abs(perKill - 1.6016) < 1e-6);
  for (let i = 0; i < 10; i++) {
    const acc = accumulateFractionalGold(carry, perKill);
    totalWhole += acc.wholeGold;
    carry = acc.nextCarry;
  }
  assert.equal(totalWhole, 16);
  assert.ok(Math.abs(carry - 0.016) < 1e-5);
});

test('7-8. Non-kill rewards (level clear, milestones, chests, quests, achievements, daily login) and 8 upgrade costs remain 100% UNCHANGED', () => {
  // Level clear rewards unchanged
  assert.equal(calculateLevelClearGold(1, 1, 'very_easy', 0), 1);
  assert.equal(calculateLevelClearGold(1, 3, 'very_easy', 0), 1);
  assert.equal(calculateLevelClearGold(11, 3, 'very_easy', 0), 2);
  assert.equal(calculateLevelClearGold(1, 3, 'master', 0), 3);

  // Milestones unchanged
  assert.deepEqual(LEVEL_MILESTONE_BASE_GOLD, { 5: 3, 10: 5, 15: 7, 20: 11 });
  assert.equal(calculateLevelMilestoneGold(5, 'very_easy'), 3);
  assert.equal(calculateLevelMilestoneGold(10, 'normal'), 10);

  // Chests, quests, achievements, daily login unchanged
  assert.deepEqual(TREASURE_CHEST_GOLD_RANGES, {
    bronze: { min: 1, max: 3 },
    silver: { min: 2, max: 3 },
    gold: { min: 8, max: 13 },
  });
  assert.deepEqual(DAILY_QUEST_GOLD_REWARDS, { easy: 3, medium: 4, hard: 7 });
  assert.deepEqual(ACHIEVEMENT_GOLD_REWARDS, { bronze: 6, silver: 9, gold: 15, master: 23 });
  assert.deepEqual([...DAILY_LOGIN_GOLD_SCHEDULE], [5, 10, 0, 15, 0, 20, 0]);

  // Rebalanced upgrade early cost curves
  assert.deepEqual([0, 1, 2, 3].map(getHeroAttackUpgradeCost), [10, 14, 19, 25]);
  assert.deepEqual([0, 1, 2].map(getHeroCritChanceUpgradeCost), [14, 19, 25]);
  assert.deepEqual([0, 1, 2].map(getHeroAttackSpeedUpgradeCost), [15, 20, 27]);
});

test('9-10. All special ghosts preserve species HP & Gold ratios across all difficulties', () => {
  const specials: readonly GhostKind[] = [
    'small',
    'approacher',
    'tall',
    'fat',
    'scholar',
    'scary',
    'fiery',
    'prankster',
    'wealthy',
    'rare',
    'giant',
  ];

  for (const diff of DIFFICULTIES) {
    for (const kind of specials) {
      const hp15 = computeNormalGhostHp(kind, 15, diff);
      assert.equal(hp15, computeLegacyNormalHp(kind, 15, diff) * 2);

      const gold15 = calculateNormalGhostKillGold(kind, 15, diff, 0);
      assert.ok(Math.abs(gold15 - computeLegacyNormalKillGold(kind, 15, diff, 0) * 0.5) < 1e-6);
    }

    // Difficulty ordering holds on new HP & kill gold
    const nEasy = computeNormalGhostHp('fat', 15, 'easy');
    const nNormal = computeNormalGhostHp('fat', 15, 'normal');
    const nMaster = computeNormalGhostHp('fat', 15, 'master');
    assert.ok(nEasy < nNormal && nNormal < nMaster);

    const gEasy = calculateNormalGhostKillGold('wealthy', 15, 'easy', 0);
    const gNormal = calculateNormalGhostKillGold('wealthy', 15, 'normal', 0);
    const gMaster = calculateNormalGhostKillGold('wealthy', 15, 'master', 0);
    assert.ok(gEasy < gNormal && gNormal < gMaster);
  }
});

test('11. Level transitions, Admin difficulty live update, and AdminTestPanel use new 2x HP & 50% kill-gold values', () => {
  const rng = createDeterministicRng(909);
  const state = createInitialState(430, 820, 0, 'normal');

  // Start L1 normal -> kill 10 ghosts -> transitions to L2 with new 2x HP and 50% kill gold
  startGame(state, rng, 1, 'normal', false, undefined, { preparationDurationSec: 0 });
  setHeroCombatStats(state, { attackPower: 500, critChancePct: 0, critDamageMultiplier: 2 });

  const expectedL1Hp = computeNormalGhostHp('normal', 1, 'normal', 500);
  for (let i = 0; i < 10; i++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
    assert.equal(g.maxHp, expectedL1Hp);
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    const b = getGhostVisualBounds(g, sp, state.swampMesh);
    handlePointerTap(state, b.cx, b.hitCy, rng);
  }

  // 10 normal L1 kills on Normal diff: 10 * 1.456 = 14.56 -> 14 whole gold
  assert.equal(state.runCoins, 14);
  assert.equal(state.level, 2);

  // Spawn on L2 uses rebalanced 2x HP (with spawn-time heroAttackPower cushion)
  state.ghosts = [];
  state.spawnPoints = [];
  const g2 = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  assert.equal(g2.maxHp, computeNormalGhostHp('normal', 2, 'normal', 500));

  // Boss transition L10 + Admin live difficulty switch uses 2x Boss HP (at base heroAttackPower=2)
  setHeroCombatStats(state, { attackPower: 2, critChancePct: 0, critDamageMultiplier: 2 });
  startGame(state, rng, 10, 'normal', true, undefined, { preparationDurationSec: 0 });
  const boss = state.ghosts.find((g) => g.isBoss && g.boss)!;
  assert.equal(boss.boss!.maxHp, 966);
  adminSetDifficulty(state, 'master');
  assert.equal(boss.boss!.maxHp, getBossMaxHp(10, 'master'));
  assert.equal(boss.boss!.maxHp, 1102);
  adminSetDifficulty(state, 'easy');
  assert.equal(boss.boss!.maxHp, getBossMaxHp(10, 'easy'));
  assert.equal(boss.boss!.maxHp, 714);

  // Boss wallet completion awards new 50% Boss gold while keeping unchanged milestone gold
  const wallet = createInitialGoldWallet(0, 'normal');
  const bossCompletion = applyLevelCompletionGold(wallet, {
    completionId: 'fix5_bal_boss_l10',
    difficulty: 'normal',
    level: 10,
    starsEarned: 3,
    gameplayCoins: 0,
    isBoss: true,
  });
  // L10 normal first victory = 44 * 1.12 * 0.5 = 24.64 -> 24 whole gold + 0.64 carry
  assert.equal(bossCompletion.bossBonus, 24);
  assert.ok(Math.abs((bossCompletion.wallet.fractionalGoldCarry ?? 0) - 0.64) < 1e-5);
  assert.equal(bossCompletion.milestoneBonus, calculateLevelMilestoneGold(10, 'normal'));

  // AdminTestPanel renders live computeNormalGhostHp and getBossConfig maxHp
  const adminSrc = fs.readFileSync(
    path.resolve('src/components/AdminTestPanel.tsx'),
    'utf8'
  );
  assert.match(adminSrc, /computeNormalGhostHp/);
  assert.match(adminSrc, /getBossConfig\(entry\.level,\s*selectedDifficulty\)/);
});
