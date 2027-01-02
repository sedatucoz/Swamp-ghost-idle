import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateAbility,
  adminSetDifficulty,
  confirmArenaStart,
  createInitialState,
  enterLevelCompleteRetreat,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  returnToTitle,
  reviveFromGameOver,
  setActiveHelperCompanion,
  setDefeatedBosses,
  setGameDifficulty,
  setHeroCombatStats,
  spawnBossForLevel,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import { getBossConfig, getBossMaxHp, isBossLevel } from './boss';
import { defaultCharacterManager } from './characters';
import { getBossAttackProfile, type DifficultyId } from './difficulty';
import { computeNormalGhostHp, getLevelKillTarget } from './levelContentRegistry';
import {
  buildLevelGhostIntroEntry,
  loadSeenLevelGhostIntroIds,
  markLevelGhostIntroSeen,
  resolveGhostIntroDisplayChannel,
  type LevelGhostIntroStorageLike,
} from './levelGhostIntros';
import { getLevelConfig } from './levels';
import {
  createInitialDifficultyMapStore,
  getDifficultyMapProgress,
  loadDifficultyMapStore,
  recordLevelCompletionForDifficulty,
  resolvePostLevelContinueAction,
  saveDifficultyMapStore,
} from './mapProgress';
import { shouldShowStartConfirmBetweenLevels } from './startFlow';
import {
  createInitialGoldWallet,
  loadGoldWallet,
  saveGoldWallet,
} from './goldEconomy';
import type { GameState, GhostEntity, GhostKind } from './types';

function createDeterministicRng(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createMemoryStorage(): LevelGhostIntroStorageLike & Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function tapGhostCenter(
  state: GameState,
  ghost: GhostEntity,
  rng: () => number,
  options?: Parameters<typeof handlePointerTap>[4]
) {
  const spawn = state.spawnPoints.find((sp) => sp.id === ghost.spawnId);
  assert.ok(spawn, `Spawn point must exist for ghost ${ghost.id}`);
  const bounds = getGhostVisualBounds(ghost, spawn, state.swampMesh);
  return handlePointerTap(state, bounds.cx, bounds.hitCy, rng, options);
}

function forceGhostHovering(ghost: GhostEntity): void {
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1;
  ghost.phaseTime = 0;
  ghost.phaseDuration = 10;
  if (ghost.kind === 'prankster') {
    ghost.prankStage = 'real';
  }
}

const ACTIVE_DIFFICULTIES: readonly DifficultyId[] = ['easy', 'normal', 'master'];
const BOUNDARY_LEVELS = [1, 9, 10, 11, 19, 20, 21, 99, 100, 101, 999, 1000] as const;

test('1. Boundary levels (1, 9, 10, 11, 19, 20, 21, 99, 100, 101, 999, 1000) & full 1–1000 sweep invariants', () => {
  for (const level of BOUNDARY_LEVELS) {
    const boss = level % 10 === 0;
    assert.equal(isBossLevel(level), boss, `isBossLevel(${level}) mismatch`);
    assert.equal(
      getLevelKillTarget(level),
      boss ? 1 : 10,
      `getLevelKillTarget(${level}) must be ${boss ? 1 : 10}`
    );

    for (const diff of ACTIVE_DIFFICULTIES) {
      const cfg = getLevelConfig(level, diff);
      assert.equal(cfg.level, level);
      assert.equal(cfg.killTarget, boss ? 1 : 10);
      assert.ok(cfg.timeLimitSeconds >= 30, `Level ${level} (${diff}) must have valid positive duration`);

      const normalHp = computeNormalGhostHp('normal', level, diff);
      assert.ok(Number.isInteger(normalHp) && normalHp >= 1, `Normal HP at L${level} (${diff}) must be >= 1`);

      if (boss) {
        const bossCfg = getBossConfig(level, diff);
        const bossHp = getBossMaxHp(level, diff);
        assert.equal(bossCfg.maxHp, bossHp);
        assert.ok(Number.isInteger(bossHp) && bossHp >= 1, `Boss HP at L${level} (${diff}) must be >= 1`);
        assert.ok(bossCfg.baseRewardPoints > 0, `Boss reward points at L${level} must be > 0`);
      } else {
        const weights = defaultCharacterManager.getWeightsForLevel(level);
        const totalWeight = Object.values(weights).reduce((acc, v) => acc + v, 0);
        assert.ok(totalWeight > 0, `Level ${level} must have positive spawn weight pool`);
      }
    }

    // Difficulty HP ordering: easy <= normal <= master (strict for Bosses & high-HP levels)
    const nEasy = computeNormalGhostHp('normal', level, 'easy');
    const nNormal = computeNormalGhostHp('normal', level, 'normal');
    const nMaster = computeNormalGhostHp('normal', level, 'master');
    assert.ok(nEasy <= nNormal && nNormal <= nMaster, `Normal HP ordering broken at L${level}`);
    if (boss) {
      const bEasy = getBossMaxHp(level, 'easy');
      const bNormal = getBossMaxHp(level, 'normal');
      const bMaster = getBossMaxHp(level, 'master');
      assert.ok(bEasy < bNormal && bNormal < bMaster, `Boss HP difficulty scaling broken at L${level}`);
    }
  }

  // Sweep every level 1..1000 for kill target, Boss cadence, positive finite HP
  for (let lvl = 1; lvl <= 1000; lvl++) {
    const boss = lvl % 10 === 0;
    assert.equal(isBossLevel(lvl), boss);
    assert.equal(getLevelKillTarget(lvl), boss ? 1 : 10);
    for (const diff of ACTIVE_DIFFICULTIES) {
      const hp = boss ? getBossMaxHp(lvl, diff) : computeNormalGhostHp('normal', lvl, diff);
      assert.ok(Number.isFinite(hp) && hp >= 1, `HP must be positive finite at L${lvl} (${diff})`);
    }
  }

  // Defensive checks for invalid/zero/fractional inputs to getLevelKillTarget
  assert.equal(getLevelKillTarget(0), 10);
  assert.equal(getLevelKillTarget(-10), 10);
  assert.equal(getLevelKillTarget(Number.NaN), 10);
  assert.equal(getLevelKillTarget(10.7), 1);
});

test('2. Normal level completes strictly on 10th kill and purges leftover bolts/FX/Sets across transitions', () => {
  const rng = createDeterministicRng(101);
  const state = createInitialState(430, 820, 0, 'normal');
  setHeroCombatStats(state, { attackPower: 500, critChancePct: 0, critDamageMultiplier: 2 }); // 1-hit kill on L1
  startGame(state, rng, 1, 'normal', false, undefined, { preparationDurationSec: 0 });
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];

  // Spawn & kill 9 ghosts: must NOT complete level yet
  for (let k = 1; k <= 9; k++) {
    const g = spawnRandomGhost(state, rng, false, 'normal', 'emerge');
    assert.ok(g);
    forceGhostHovering(g);
    const res = tapGhostCenter(state, g, rng);
    assert.equal(res.hit, true);
    assert.equal(res.leveledUpTo, undefined, `Kill ${k}/10 must not complete Level 1`);
    assert.equal(state.level, 1);
    assert.equal(state.levelCaught, k);
  }

  // Queue an in-flight Hero auto-attack bolt and secondary FX right before 10th kill
  const tenth = spawnRandomGhost(state, rng, false, 'normal', 'emerge');
  assert.ok(tenth);
  forceGhostHovering(tenth);
  state.heroAutoAttack.bolts.push({
    id: 999,
    targetGhostId: tenth.id,
    startX: 200,
    startY: 700,
    x: 200,
    y: 500,
    targetX: 200,
    targetY: 300,
    progress: 0.6,
    duration: 0.25,
  });
  state.secondaryAttackFx.push({
    id: 888,
    kind: 'chain',
    fromX: 100,
    fromY: 200,
    toX: 200,
    toY: 300,
    age: 0,
    duration: 0.25,
  });

  // 10th kill completes Level 1 -> Level 2 and cleans up leftover attacks/Sets
  const tenthRes = tapGhostCenter(state, tenth, rng);
  assert.equal(tenthRes.hit, true);
  assert.equal(tenthRes.leveledUpTo, 2);
  assert.equal(state.level, 2);
  assert.equal(state.levelCaught, 0);
  assert.equal(state.heroAutoAttack.bolts.length, 0, 'In-flight bolts must be purged on level completion');
  assert.equal(state.secondaryAttackFx.length, 0, 'Secondary FX must be purged on level completion');
  assert.equal(state.lastCompletedLevelStats?.level, 1);
  assert.equal(state.lastCompletedLevelStats?.isBoss, false);
  // Stale ghost IDs from already-removed ghosts must have been pruned
  assert.ok(
    state.scoredGhostIds.size <= state.ghosts.length,
    'scoredGhostIds must not leak removed ghost IDs across levels'
  );
});

test('3. Boss level spawns strictly 1 Boss, completes strictly once, and shows difficulty-scaled Boss HP', () => {
  const rng = createDeterministicRng(202);
  for (const diff of ACTIVE_DIFFICULTIES) {
    const state = createInitialState(430, 820, 0, diff);
    startGame(state, rng, 10, diff, false, undefined, { preparationDurationSec: 0 });

    const bosses = state.ghosts.filter((g) => g.isBoss && g.boss);
    assert.equal(bosses.length, 1, `Level 10 (${diff}) must spawn strictly 1 Boss`);
    assert.equal(state.ghosts.length, 1, `Level 10 (${diff}) must have zero regular ghosts alongside Boss`);

    const expectedHp = getBossMaxHp(10, diff);
    assert.equal(bosses[0].boss!.maxHp, expectedHp);
    assert.equal(
      state.levelIntroInfo?.bossHp,
      expectedHp,
      `buildBossIntroNotice must reflect ${diff} Boss HP (${expectedHp})`
    );

    const introEntry = buildLevelGhostIntroEntry(10, diff);
    assert.ok(introEntry);
    assert.equal(introEntry.requiredHits, expectedHp);
  }

  // Defeat Boss once and ensure extra hits or in-flight bolts cannot re-trigger completion/rewards
  const state = createInitialState(430, 820, 0, 'normal');
  setHeroCombatStats(state, { attackPower: 5000, critChancePct: 0, critDamageMultiplier: 2 });
  startGame(state, rng, 10, 'normal', false, undefined, { preparationDurationSec: 0 });
  const boss = state.ghosts.find((g) => g.isBoss && g.boss)!;
  boss.lifecycle = 'rising';
  boss.emergeProgress = 0.85;

  const killRes = tapGhostCenter(state, boss, rng);
  assert.equal(killRes.hit, true);
  assert.equal(killRes.bossDefeated, true);
  const scoreAfterKill = state.score;
  const coinsAfterKill = state.runCoins;
  const seqAfterKill = state.levelCompletionSeq;

  // Attempt extra taps & stepping after Boss HP is 0
  const extraTap = tapGhostCenter(state, boss, rng);
  assert.equal(extraTap.hit, false);
  assert.equal(extraTap.bossDefeated, undefined);
  assert.equal(state.score, scoreAfterKill);
  assert.equal(state.runCoins, coinsAfterKill);
  assert.equal(state.levelCompletionSeq, seqAfterKill);
});

test('4. Consecutive level transitions, İleri continue without StartConfirmModal, and Case B new-ghost notice', () => {
  assert.equal(shouldShowStartConfirmBetweenLevels(), false);

  // Regular release L1–19 advance directly via İleri; L20 opens Map 2
  for (let lvl = 1; lvl <= 19; lvl++) {
    const decision = resolvePostLevelContinueAction(lvl, false);
    assert.deepEqual(decision, {
      action: 'start_next_level',
      nextLevel: lvl + 1,
      zoneId: lvl + 1 <= 10 ? 'map1_swamp' : 'map2_village',
    });
  }
  assert.equal(resolvePostLevelContinueAction(20, false).action, 'open_map');
  assert.deepEqual(resolvePostLevelContinueAction(20, true), {
    action: 'start_next_level',
    nextLevel: 21,
    zoneId: 'map2_village',
  });

  // Case B: direct transition via İleri shows new ghost notice at exact unlock levels (L2..5, L10, L11..15, L20)
  const seen: string[] = [];
  const l2Notice = resolveGhostIntroDisplayChannel({
    level: 2,
    seenIds: seen,
    startConfirmOpen: false,
    difficulty: 'master',
  });
  assert.equal(l2Notice.channel, 'in_game_notice');
  assert.equal(l2Notice.entry?.kind, 'small');

  const l10Notice = resolveGhostIntroDisplayChannel({
    level: 10,
    seenIds: seen,
    startConfirmOpen: false,
    difficulty: 'master',
  });
  assert.equal(l10Notice.channel, 'in_game_notice');
  assert.equal(l10Notice.entry?.isBoss, true);
  assert.equal(l10Notice.entry?.requiredHits, getBossMaxHp(10, 'master'));

  // Non-unlock level (L7) never triggers a new ghost notice
  const l7Notice = resolveGhostIntroDisplayChannel({
    level: 7,
    seenIds: seen,
    startConfirmOpen: false,
    difficulty: 'normal',
  });
  assert.equal(l7Notice.channel, 'none');

  // confirmArenaStart after StartConfirmModal queues pendingGuaranteedIntro without duplicating Case A banner
  const rng = createDeterministicRng(303);
  const state = createInitialState(430, 820, 0, 'normal');
  startGame(state, rng, 2, 'normal', false, undefined, { startPausedAwaitingConfirm: true });
  assert.equal(state.phase, 'paused');
  assert.equal(state.pendingGuaranteedIntro, null);

  assert.equal(confirmArenaStart(state, rng, 0), true);
  assert.equal(state.phase, 'playing');
  assert.equal(state.levelIntroInfo, null, 'confirmArenaStart must not duplicate Case A StartConfirmModal notice');
  assert.equal(
    state.ghosts[0]?.kind,
    'small',
    'Level 2 entered via StartConfirmModal must still spawn its newly unlocked Small Ghost first'
  );
});

test('5. All special ghosts spawn, mechanics, death, rewards & cross-species isolation', () => {
  const rng = createDeterministicRng(404);
  const specialKinds: readonly { kind: GhostKind; level: number }[] = [
    { kind: 'small', level: 2 },
    { kind: 'approacher', level: 3 },
    { kind: 'tall', level: 4 },
    { kind: 'fat', level: 5 },
    { kind: 'scholar', level: 11 },
    { kind: 'scary', level: 12 },
    { kind: 'fiery', level: 13 },
    { kind: 'prankster', level: 14 },
    { kind: 'wealthy', level: 15 },
    { kind: 'rare', level: 15 },
  ];

  // Verify every species spawns cleanly, takes damage, dies once, and grants coins/score
  for (const spec of specialKinds) {
    const state = createInitialState(430, 820, 0, 'normal');
    setHeroCombatStats(state, { attackPower: 5000, critChancePct: 0, critDamageMultiplier: 2 });
    if (spec.kind === 'rare') {
      setDefeatedBosses(state, {
        rare: true,
        giant: false,
        angry_boss: false,
        poison_balloon: false,
        swamp_monster: false,
      });
    }
    startGame(state, rng, spec.level, 'normal', false, undefined, { preparationDurationSec: 0 });
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];

    const ghost = spawnRandomGhost(
      state,
      rng,
      false,
      spec.kind,
      spec.kind === 'approacher' ? 'approach' : 'emerge'
    );
    assert.ok(ghost, `Failed to spawn ${spec.kind} at L${spec.level}`);
    assert.ok(ghost.hp >= 1 && ghost.maxHp >= 1, `${spec.kind} HP must start >= 1`);
    forceGhostHovering(ghost);
    if (ghost.movementMode === 'approach' && ghost.approach) {
      ghost.lifecycle = 'rising';
      ghost.approach.progress = 0.45;
    }

    const res = tapGhostCenter(state, ghost, rng);
    assert.equal(res.hit, true, `${spec.kind} must be hittable`);
    assert.equal(ghost.caught, true, `${spec.kind} must die when HP reaches 0`);
    assert.equal(ghost.lifecycle, 'dying');
    assert.ok((res.coinsAwarded ?? 0) >= 0);
    assert.ok(state.score > 0, `${spec.kind} kill must award score`);

    // Double-kill prevention: tapping dying ghost does nothing
    const again = tapGhostCenter(state, ghost, rng);
    assert.equal(again.hit, false, `${spec.kind} dying ghost must not count as a second kill`);
    assert.equal(state.levelCaught, 1);
  }

  // Fiery Ghost mid-dodge immunity against secondary Area/Chain effects AND in-flight Hero auto-attack bolts
  {
    const state = createInitialState(430, 820, 0, 'normal');
    setHeroCombatStats(state, {
      attackPower: 2,
      critChancePct: 0,
      critDamageMultiplier: 2,
      areaDamagePct: 100,
      chainAttackPct: 100,
      doubleStrikeChancePct: 100,
    });
    startGame(state, rng, 13, 'normal', false, undefined, { preparationDurationSec: 0 });
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];

    const fiery = spawnRandomGhost(state, rng, false, 'fiery', 'emerge')!;
    const scholar = spawnRandomGhost(state, rng, false, 'scholar', 'emerge')!;
    forceGhostHovering(fiery);
    forceGhostHovering(scholar);

    // Manual Tap 1 on Fiery triggers escape dash
    const tap1 = tapGhostCenter(state, fiery, rng);
    assert.equal(tap1.hit, true);
    assert.equal(tap1.fieryDodge, true);
    assert.ok((fiery.fieryDodgeTimer ?? 0) > 0);
    const fieryHpMidDodge = fiery.hp;

    // Tapping nearby Scholar with 100% Area/Chain/DoubleStrike must NOT harm dodging Fiery
    tapGhostCenter(state, scholar, rng);
    assert.equal(fiery.hp, fieryHpMidDodge, 'Secondary effects must not damage Fiery Ghost mid-dodge');

    // In-flight Hero auto-attack bolt arriving while Fiery is dodging must NOT deal damage
    const fierySpawn = state.spawnPoints.find((sp) => sp.id === fiery.spawnId)!;
    const fieryBounds = getGhostVisualBounds(fiery, fierySpawn, state.swampMesh);
    state.heroAutoAttack.bolts.push({
      id: 77,
      targetGhostId: fiery.id,
      startX: 215,
      startY: 700,
      x: fieryBounds.cx,
      y: fieryBounds.hitCy,
      targetX: fieryBounds.cx,
      targetY: fieryBounds.hitCy,
      progress: 0.99,
      duration: 0.25,
    });
    stepGame(state, 0.02, rng);
    assert.equal(fiery.hp, fieryHpMidDodge, 'In-flight auto-attack bolt must not hit Fiery Ghost mid-dodge');
  }

  // Prankster Stage 1 fakeout: automated tap does not trigger helper valid-tap, no miss penalty, Stage 2 killable
  {
    const state = createInitialState(430, 820, 0, 'normal');
    setActiveHelperCompanion(state, 'helper_machinist', 1, true);
    startGame(state, rng, 14, 'normal', false, undefined, { preparationDurationSec: 0 });
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];

    const prank = spawnRandomGhost(state, rng, false, 'prankster', 'emerge')!;
    prank.prankStage = 'first_tease';
    prank.lifecycle = 'hovering';
    prank.emergeProgress = 1;
    prank.phaseTime = 0;
    prank.phaseDuration = 2;

    const fakeTap = tapGhostCenter(state, prank, rng, { source: 'hero_auto', targetGhostId: prank.id });
    assert.equal(fakeTap.prankFakeout, true);
    assert.equal(fakeTap.helperAutoCaught, undefined, 'Automated fakeout must not trigger helper valid-tap');
    assert.equal(prank.prankStage, 'fake_sink');
    assert.equal(state.missedCount, 0);

    // Step through fake_sink -> Stage 2 real emergence
    for (let i = 0; i < 40; i++) {
      stepGame(state, 0.05, rng);
      if (prank.prankStage === 'real' && prank.emergeProgress >= 0.4) break;
    }
    assert.equal(prank.prankStage, 'real');
    assert.equal(state.missedCount, 0, 'Prankster fakeout dive must never count as a miss');
  }
});

test('6. Difficulty change & Admin difficulty immediately rescale active Boss and normal ghost HP', () => {
  const rng = createDeterministicRng(505);

  // Admin Boss level: changing normal -> master -> easy updates active Boss HP proportionally
  const bossState = createInitialState(430, 820, 0, 'normal');
  startGame(bossState, rng, 10, 'normal', true, undefined, { preparationDurationSec: 0 });
  const boss = bossState.ghosts.find((g) => g.isBoss && g.boss)!;
  assert.equal(boss.boss!.maxHp, getBossMaxHp(10, 'normal'));
  assert.equal(boss.boss!.hp, getBossMaxHp(10, 'normal'));

  // Deal half HP damage then switch to master and easy
  boss.boss!.hp = Math.round(boss.boss!.maxHp / 2);
  boss.hp = boss.boss!.hp;
  assert.equal(adminSetDifficulty(bossState, 'master'), true);
  assert.equal(boss.boss!.maxHp, getBossMaxHp(10, 'master'));
  assert.ok(boss.boss!.hp >= 1 && boss.boss!.hp <= boss.boss!.maxHp);
  assert.equal(boss.boss!.attackCooldown, getBossAttackProfile('master').cooldownSec);

  assert.equal(adminSetDifficulty(bossState, 'easy'), true);
  assert.equal(boss.boss!.maxHp, getBossMaxHp(10, 'easy'));
  assert.ok(boss.boss!.hp >= 1 && boss.boss!.hp <= boss.boss!.maxHp);
  assert.equal(getHudSnapshot(bossState).boss?.maxHp, getBossMaxHp(10, 'easy'));

  // Admin normal level: active normal/special ghost HP rescales cleanly on difficulty switch
  const normalState = createInitialState(430, 820, 0, 'normal');
  startGame(normalState, rng, 15, 'normal', true, undefined, { preparationDurationSec: 0 });
  const g = spawnRandomGhost(normalState, rng, false, 'scholar', 'emerge')!;
  assert.equal(g.maxHp, computeNormalGhostHp('scholar', 15, 'normal'));
  assert.equal(adminSetDifficulty(normalState, 'master'), true);
  assert.equal(g.maxHp, computeNormalGhostHp('scholar', 15, 'master'));
  assert.equal(g.hp, computeNormalGhostHp('scholar', 15, 'master'));

  // Non-admin title difficulty change works cleanly
  const titleState = createInitialState(430, 820, 0, 'normal');
  assert.equal(setGameDifficulty(titleState, 'easy'), true);
  assert.equal(titleState.difficulty, 'easy');
});

test('7. Timer, ability, projectile & Set cleanup on returnToTitle, reviveFromGameOver, and enterLevelCompleteRetreat', () => {
  const rng = createDeterministicRng(606);
  const state = createInitialState(430, 820, 0, 'normal');
  startGame(state, rng, 5, 'normal', false, undefined, { preparationDurationSec: 0 });
  const g = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  forceGhostHovering(g);

  // Activate Lantern & enqueue bolt + tracking IDs
  activateAbility(state, 'ability_magic_lantern');
  assert.ok(state.abilities.lanternRemaining > 0);
  state.heroAutoAttack.bolts.push({
    id: 1,
    targetGhostId: g.id,
    startX: 200,
    startY: 700,
    x: 200,
    y: 500,
    targetX: 200,
    targetY: 300,
    progress: 0.4,
    duration: 0.25,
  });
  state.scoredGhostIds.add(1001);
  state.rewardedGhostIds.add(1001);
  state.dropRolledGhostIds.add(1001);
  state.collectedDropIds.add(2001);

  // enterLevelCompleteRetreat clears bolts, abilities, target locks
  enterLevelCompleteRetreat(state, 1.5);
  assert.equal(state.heroAutoAttack.bolts.length, 0);
  assert.equal(state.abilities.lanternRemaining, 0);
  assert.equal(state.selectedTargetGhostId, null);

  // returnToTitle purges all timers, bolts, abilities, and tracking Sets
  state.scoredGhostIds.add(1002);
  state.heroAutoAttack.bolts.push({
    id: 2,
    targetGhostId: g.id,
    startX: 200,
    startY: 700,
    x: 200,
    y: 500,
    targetX: 200,
    targetY: 300,
    progress: 0.5,
    duration: 0.25,
  });
  state.abilities.shieldRemaining = 4;
  returnToTitle(state);
  assert.equal(state.phase, 'title');
  assert.equal(state.heroAutoAttack.bolts.length, 0);
  assert.equal(state.abilities.shieldRemaining, 0);
  assert.equal(state.scoredGhostIds.size, 0);
  assert.equal(state.rewardedGhostIds.size, 0);
  assert.equal(state.dropRolledGhostIds.size, 0);
  assert.equal(state.collectedDropIds.size, 0);

  // reviveFromGameOver clears stale bolts, net targeting, and Sets
  startGame(state, rng, 10, 'normal', false, undefined, { preparationDurationSec: 0 });
  state.phase = 'gameover';
  state.gameOverReason = 'escaped_limit';
  state.lives = 0;
  state.abilities.netTargetingActive = true;
  state.abilities.nettedGhostId = 55;
  state.abilities.netRemaining = 3;
  state.scoredGhostIds.add(55);
  state.heroAutoAttack.bolts.push({
    id: 3,
    targetGhostId: 55,
    startX: 200,
    startY: 700,
    x: 200,
    y: 500,
    targetX: 200,
    targetY: 300,
    progress: 0.5,
    duration: 0.25,
  });
  assert.equal(reviveFromGameOver(state, 'ad'), true);
  assert.equal(state.phase, 'playing');
  assert.equal(state.heroAutoAttack.bolts.length, 0);
  assert.equal(state.abilities.netTargetingActive, false);
  assert.equal(state.abilities.nettedGhostId, null);
  assert.equal(state.scoredGhostIds.size, 0);
  // Boss re-spawns cleanly after revive on Boss level
  for (let i = 0; i < 20; i++) {
    stepGame(state, 0.05, rng);
  }
  assert.equal(state.ghosts.filter((gh) => gh.isBoss && gh.boss).length, 1);
  // Also verify spawnBossForLevel still prevents duplicate bosses
  const duplicateBoss = spawnBossForLevel(state, rng);
  assert.ok(duplicateBoss);
  assert.equal(state.ghosts.filter((gh) => gh.isBoss && gh.boss).length, 1);
});

test('8. Close/reopen persistence preserves level progress, Boss unlocks, seen ghost intros, and wallet', () => {
  const storage = createMemoryStorage();

  // Simulate playing and completing Levels 1..10 on Normal
  let store = createInitialDifficultyMapStore();
  for (let lvl = 1; lvl <= 10; lvl++) {
    const res = recordLevelCompletionForDifficulty(store, 'normal', lvl, 1000 * lvl, 3, {
      escapedCount: 0,
      earnedXp: 200,
    });
    store = res.nextStore;
  }
  saveDifficultyMapStore(store, storage);
  markLevelGhostIntroSeen('L1:normal', storage);
  markLevelGhostIntroSeen('L2:small', storage);
  markLevelGhostIntroSeen('L10:rare:boss', storage);

  const wallet = createInitialGoldWallet(750, 'normal');
  saveGoldWallet(wallet, storage);

  // Simulate full close & reopen by reloading strictly from storage
  const reloadedStore = loadDifficultyMapStore(storage);
  const normalProgress = getDifficultyMapProgress(reloadedStore, 'normal');
  assert.equal(normalProgress.highestUnlockedLevel, 11);
  assert.equal(normalProgress.completedLevels[10]?.completed, true);
  assert.equal(normalProgress.completedLevels[10]?.stars, 3);
  assert.equal(normalProgress.map2Unlocked, true);

  const reloadedSeen = loadSeenLevelGhostIntroIds(storage);
  assert.deepEqual(reloadedSeen, ['L1:normal', 'L2:small', 'L10:rare:boss']);

  const reloadedWallet = loadGoldWallet(0, storage, 'normal');
  assert.equal(reloadedWallet.balance, 750);
});
