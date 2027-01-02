import assert from 'node:assert/strict';
import test from 'node:test';
import { CHARACTER_REGISTRY, defaultCharacterManager } from './characters';
import {
  getComboMultiplierForStreak,
  getComboProgress,
} from './difficulty';
import {
  createInitialState,
  finishRound,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  setPointerPosition,
  spawnBossForLevel,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import {
  calculateBossExpGain,
  calculateGhostCatchRewards,
  calculateGhostExpGain,
  computeRunXpBounds,
  GHOST_BASE_XP,
  NEW_GHOST_KINDS,
  NEW_GHOST_UNLOCK_LEVELS,
  WEALTHY_GHOST_COIN_MAX,
  WEALTHY_GHOST_COIN_MIN,
} from './rewards';
import { getRegularGhostMaxHp, HERO_BASE_ATTACK_POWER } from './heroAttack';
import type { GameState, GhostEntity, GhostKind } from './types';
import { ScoreSessionRegistry } from '../server/scoreValidator';

function tapUntilCaught(
  state: GameState,
  ghost: GhostEntity,
  cx: number,
  cy: number,
  rng: () => number = () => 0.5
) {
  let last = handlePointerTap(state, cx, cy, rng);
  for (let i = 0; i < 60 && !ghost.caught; i++) {
    state.hitstopTimer = 0;
    last = handlePointerTap(state, cx, cy, rng);
  }
  return last;
}

function spawnHovering(
  state: GameState,
  kind: GhostKind,
  nx = 0.5
): { ghost: GhostEntity; cx: number; cy: number } {
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;
  const g = spawnRandomGhost(state, () => 0.5, false, kind, 'emerge');
  assert.ok(g, `Failed to spawn ${kind}`);
  g.lifecycle = 'hovering';
  g.phaseTime = 0.2;
  g.phaseDuration = 12;
  g.emergeProgress = 1;
  const sp = state.spawnPoints.find((s) => s.id === g.spawnId);
  assert.ok(sp);
  sp.x = state.width * nx;
  sp.y = state.height * state.swampHorizonRatio + 54;
  sp.nx = nx;
  sp.ny = sp.y / state.height;
  const bounds = getGhostVisualBounds(g, sp, state.swampMesh);
  return { ghost: g, cx: bounds.cx, cy: bounds.hitCy };
}

test('5-step combo thresholds (0-4=x1, 5-9=x2, 10-14=x3, 15-19=x4, 20+=x5) & progress math', () => {
  for (let s = 0; s <= 4; s++) assert.equal(getComboMultiplierForStreak(s), 1);
  for (let s = 5; s <= 9; s++) assert.equal(getComboMultiplierForStreak(s), 2);
  for (let s = 10; s <= 14; s++) assert.equal(getComboMultiplierForStreak(s), 3);
  for (let s = 15; s <= 19; s++) assert.equal(getComboMultiplierForStreak(s), 4);
  for (let s = 20; s <= 35; s++) assert.equal(getComboMultiplierForStreak(s), 5);

  const p0 = getComboProgress(0);
  assert.equal(p0.multiplier, 1);
  assert.equal(p0.nextMultiplier, 2);
  assert.equal(p0.nextThreshold, 5);
  assert.equal(p0.currentStep, 0);
  assert.equal(p0.stepTarget, 5);

  const p7 = getComboProgress(7);
  assert.equal(p7.multiplier, 2);
  assert.equal(p7.nextMultiplier, 3);
  assert.equal(p7.nextThreshold, 10);
  assert.equal(p7.currentStep, 2);

  const p12 = getComboProgress(12);
  assert.equal(p12.multiplier, 3);
  assert.equal(p12.nextMultiplier, 4);
  assert.equal(p12.nextThreshold, 15);

  const p22 = getComboProgress(22);
  assert.equal(p22.multiplier, 5);
  assert.equal(p22.nextMultiplier, null);
  assert.equal(p22.nextThreshold, null);
  assert.equal(p22.currentStep, 5);
});

test('empty-space tap NEVER breaks combo; ONLY a real ghost timeout MISS breaks combo (deduplicated), and Boss partial taps do not increment streak', () => {
  const state = createInitialState(1280, 720, 0, 'normal');
  startGame(state, () => 0.5, 10, 'normal');

  // Catch 12 normal ghosts -> streak=12 (COMBO x3, 12 / 15)
  for (let i = 0; i < 12; i++) {
    const { ghost, cx, cy } = spawnHovering(state, 'normal', 0.5);
    const res = tapUntilCaught(state, ghost, cx, cy);
    assert.equal(res.hit, true);
    assert.equal(ghost.caught, true);
  }
  assert.equal(state.streak, 12);
  const snapBefore = getHudSnapshot(state);
  assert.equal(snapBefore.comboMultiplier, 3);
  assert.equal(snapBefore.comboNextThreshold, 15);
  const scoreBefore = state.score;
  const missedBefore = state.missedCount;

  // Empty-space taps (both sky AND swamp water) MUST NOT break combo, lower streak, or penalize score!
  state.ghosts = [];
  const skyTap = handlePointerTap(state, 40, 40);
  assert.equal(skyTap.hit, false);
  assert.equal(state.streak, 12);
  assert.equal(getHudSnapshot(state).comboMultiplier, 3);
  assert.equal(state.comboBreakTimer, 0);
  assert.equal(state.score, scoreBefore);
  assert.equal(state.missedCount, missedBefore);

  const swampWaterTap = handlePointerTap(state, 200, 620);
  assert.equal(swampWaterTap.hit, false);
  assert.equal(state.streak, 12);
  assert.equal(getHudSnapshot(state).comboMultiplier, 3);
  assert.equal(state.comboBreakTimer, 0);
  assert.equal(state.score, scoreBefore);
  assert.equal(state.missedCount, missedBefore);

  // Real ghost expires uncaught (sinking completes) -> MUST break combo to x1 with break timer & strictly +1 miss
  const { ghost: escaping } = spawnHovering(state, 'normal', 0.5);
  escaping.phaseDuration = 0.05;
  for (let i = 0; i < 80 && state.ghosts.includes(escaping); i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, () => 0.5);
  }
  assert.equal(state.ghosts.includes(escaping), false);
  assert.equal(escaping.missHandled, true);
  assert.equal(state.missedCount, missedBefore + 1);
  assert.equal(state.streak, 0);
  assert.ok(state.comboBreakTimer > 0);
  assert.equal(getHudSnapshot(state).comboMultiplier, 1);
  assert.equal(getHudSnapshot(state).comboBreakActive, true);
  assert.equal(getHudSnapshot(state).comboBreakPrevMultiplier, 3);

  // Duplicate miss guard: re-inserting already missHandled ghost must NOT fire MISS twice
  escaping.lifecycle = 'sinking';
  escaping.phaseTime = 0.99;
  escaping.phaseDuration = 1.0;
  state.ghosts.push(escaping);
  state.heroAutoAttack.timer = -999;
  stepGame(state, 0.05, () => 0.5);
  assert.equal(state.missedCount, missedBefore + 1);

  // Boss partial hits AND Boss final defeat must NOT increment combo streak
  const xpBeforeBoss = state.runXp;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const boss = spawnBossForLevel(state, () => 0.5);
  assert.ok(boss && boss.boss);
  boss.lifecycle = 'hovering';
  boss.emergeProgress = 1;
  boss.boss.approachProgress = 1;
  boss.boss.hp = 5;
  const sp = state.spawnPoints.find((s) => s.id === boss.spawnId)!;
  const bounds = getGhostVisualBounds(boss, sp, state.swampMesh);

  handlePointerTap(state, bounds.cx, bounds.hitCy); // hp 5 -> 3
  assert.equal(state.streak, 0);
  state.hitstopTimer = 0;
  handlePointerTap(state, bounds.cx, bounds.hitCy); // hp 3 -> 1
  assert.equal(state.streak, 0);
  state.hitstopTimer = 0;
  const killRes = handlePointerTap(state, bounds.cx, bounds.hitCy); // hp 1 -> 0
  assert.equal(killRes.bossDefeated, true);
  assert.equal(state.streak, 0, 'Boss defeat must NOT count as a combo catch');
  assert.equal(state.runXp, xpBeforeBoss + calculateBossExpGain(10, 'normal', 1).earnedXp);
});

test('Level 11 Giant Ghost: survives partial Clicker RPG taps (0 score/streak), caught on lethal tap for 60 base pts + Giant XP', () => {
  const state = createInitialState(1280, 720, 0, 'very_easy');
  startGame(state, () => 0.5, 11, 'very_easy');
  const { ghost, cx, cy } = spawnHovering(state, 'giant', 0.5);

  const expectedMaxHp = getRegularGhostMaxHp('giant', 11, 'standard', 'very_easy');
  assert.equal(ghost.maxHp, expectedMaxHp);
  assert.equal(CHARACTER_REGISTRY.giant.points, 300);

  const totalTaps = Math.ceil(expectedMaxHp / HERO_BASE_ATTACK_POWER);
  for (let tap = 1; tap < totalTaps; tap++) {
    state.hitstopTimer = 0;
    const r = handlePointerTap(state, cx, cy);
    assert.equal(r.hit, true);
    assert.equal(r.partialHit, true);
    assert.equal(ghost.hp, expectedMaxHp - tap * HERO_BASE_ATTACK_POWER);
    assert.equal(ghost.caught, false);
    assert.equal(state.score, 0);
    assert.equal(state.streak, 0);
    assert.equal(state.runXp, 0);
  }

  const expectedGiantXp = calculateGhostExpGain('giant', 'very_easy', 1).earnedXp;
  state.hitstopTimer = 0;
  const rFinal = handlePointerTap(state, cx, cy);
  assert.equal(rFinal.hit, true);
  assert.equal(ghost.caught, true);
  assert.equal(state.score, 60); // regular giant score
  assert.equal(state.streak, 1);
  assert.equal(state.caughtCount, 1);
  assert.equal(state.runXp, expectedGiantXp);
  assert.equal(state.newGhostCounts.giant, 1);

  // Double-tap after caught must not award again
  const rAfter = handlePointerTap(state, cx, cy);
  assert.equal(rAfter.hit, false);
  assert.equal(state.score, 60);
  assert.equal(state.runXp, expectedGiantXp);
});

test('Level 12 Scary Ghost: tap 1 triggers non-lethal claw counter-attack, remaining taps catch for 35 base pts', () => {
  const state = createInitialState(1280, 720, 0, 'very_easy');
  startGame(state, () => 0.5, 12, 'very_easy');
  const { ghost, cx, cy } = spawnHovering(state, 'scary', 0.5);
  const initialTime = state.timeRemaining;

  const expectedMaxHp = getRegularGhostMaxHp('scary', 12, 'standard', 'very_easy');
  assert.equal(ghost.maxHp, expectedMaxHp);
  const r1 = handlePointerTap(state, cx, cy);
  assert.equal(r1.hit, true);
  assert.equal(r1.partialHit, true);
  assert.equal(r1.scaryAttack, true);
  assert.equal(ghost.hp, expectedMaxHp - HERO_BASE_ATTACK_POWER);
  assert.ok((ghost.attackTimer ?? 0) > 0);
  assert.equal(state.timeRemaining, initialTime); // never harms player
  assert.equal(state.streak, 0);

  const rFinal = tapUntilCaught(state, ghost, cx, cy);
  assert.equal(rFinal.hit, true);
  assert.equal(ghost.caught, true);
  assert.equal(state.score, 35);
  assert.equal(state.streak, 1);
  assert.equal(state.newGhostCounts.scary, 1);
});

test('Level 13 Scholar Ghost: scales base Scholar EXP with difficulty & combo multiplier once + anti-double-award', () => {
  for (const diff of ['very_easy', 'master'] as const) {
    const state = createInitialState(1280, 720, 0, diff);
    startGame(state, () => 0.5, 13, diff);
    const { ghost, cx, cy } = spawnHovering(state, 'scholar', 0.5);
    const expectedScholarXp = calculateGhostExpGain('scholar', diff, 1).earnedXp;

    const rFinal = tapUntilCaught(state, ghost, cx, cy);
    assert.equal(rFinal.hit, true);
    assert.equal(rFinal.xpAwarded, expectedScholarXp);
    assert.equal(state.runXp, expectedScholarXp);
    assert.ok(state.runCoins > 0, 'Normal ghosts award guaranteed Clicker RPG kill gold');
    assert.equal(state.newGhostCounts.scholar, 1);

    // Second tap on same spot cannot double-award XP
    handlePointerTap(state, cx, cy);
    assert.equal(state.runXp, expectedScholarXp);
  }
});

test('Level 13 Fiery Ghost: Tap 1 triggers smooth clamped lateral dodge, then remains cleanly tappable', () => {
  const state = createInitialState(1280, 720, 0, 'normal');
  startGame(state, () => 0.5, 13, 'normal');
  const { ghost, cx, cy } = spawnHovering(state, 'fiery', 0.5);
  const sp = state.spawnPoints.find((s) => s.id === ghost.spawnId)!;

  // Tap 1 triggers lateral dodge dash (no proximity hover dodge)
  setPointerPosition(state, cx, cy, true);
  const firstTap = handlePointerTap(state, cx, cy, () => 0.75);
  assert.equal(firstTap.hit, true);
  assert.equal(firstTap.fieryDodge, true);
  assert.ok(firstTap.fieryDodgeDir === 1 || firstTap.fieryDodgeDir === -1);

  // Step frames smoothly while dash completes (isolate hero auto-attack)
  for (let i = 0; i < 25; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.02, () => 0.5);
  }
  const afterOffset = ghost.dodgeOffsetX ?? 0;
  assert.ok(Math.abs(afterOffset) > 10, `Expected lateral dodge displacement, got ${afterOffset}`);
  assert.ok(Math.abs(afterOffset) <= 180, 'Dodge must remain bounded');

  // Verify live visual bounds follow dodgeOffsetX and Fiery Ghost remains cleanly tappable until caught
  const newBounds = getGhostVisualBounds(ghost, sp, state.swampMesh);
  assert.ok(newBounds.cx > 40 && newBounds.cx < state.width - 40);

  const hit = tapUntilCaught(state, ghost, newBounds.cx, newBounds.hitCy);
  assert.equal(hit.hit, true);
  assert.equal(ghost.caught, true);
  assert.equal(state.newGhostCounts.fiery, 1);
});

test('Level 15 Prankster Ghost: 1st rise ducks back with ZERO miss/combo break, 2nd emergence catches once', () => {
  const state = createInitialState(1280, 720, 0, 'very_easy');
  startGame(state, () => 0.5, 15, 'very_easy');

  // Build streak of 5 (x2) first
  for (let i = 0; i < 5; i++) {
    const { ghost, cx, cy } = spawnHovering(state, 'normal', 0.5);
    tapUntilCaught(state, ghost, cx, cy);
  }
  assert.equal(state.streak, 5);
  const scoreBefore = state.score;
  const missedBefore = state.missedCount;

  // Spawn Prankster in stage 1 ('first_rise')
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;
  const prank = spawnRandomGhost(state, () => 0.5, false, 'prankster', 'emerge')!;
  assert.equal(prank.prankStage, 'first_rise');
  prank.lifecycle = 'hovering';
  prank.prankStage = 'first_tease';
  prank.emergeProgress = 1;
  const sp = state.spawnPoints.find((s) => s.id === prank.spawnId)!;
  const bounds1 = getGhostVisualBounds(prank, sp, state.swampMesh);

  // Tapping during stage 1 triggers fakeout sink WITHOUT miss or combo break!
  const fakeTap = handlePointerTap(state, bounds1.cx, bounds1.hitCy);
  assert.equal(fakeTap.prankFakeout, true);
  assert.equal(fakeTap.pointsAwarded, 0);
  assert.equal(prank.prankStage, 'fake_sink');
  assert.equal(state.streak, 5);
  assert.equal(state.missedCount, missedBefore);
  assert.equal(state.score, scoreBefore);

  // Step through fake_sink -> fake_wait -> real 2nd emergence (isolate hero auto-attack)
  for (let i = 0; i < 120 && prank.prankStage !== 'real'; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.03, () => 0.5);
  }
  assert.equal(prank.prankStage, 'real');

  // Step until rising/hovering and catch on 2nd real emergence
  for (let i = 0; i < 60 && prank.emergeProgress < 0.7; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.03, () => 0.5);
  }
  const bounds2 = getGhostVisualBounds(prank, sp, state.swampMesh);
  const realTap = tapUntilCaught(state, prank, bounds2.cx, bounds2.hitCy);
  assert.equal(realTap.hit, true);
  assert.equal(prank.caught, true);
  assert.equal(state.streak, 6);
  assert.equal(state.score, scoreBefore + 25 * 2); // 25 base * 1.0 * 2x combo
  assert.equal(state.newGhostCounts.prankster, 1);

  // Verify Stage-2 Prankster expiring uncaught DOES fire a real MISS and break combo!
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const prank2 = spawnRandomGhost(state, () => 0.5, false, 'prankster', 'emerge')!;
  prank2.prankStage = 'real';
  prank2.lifecycle = 'hovering';
  prank2.emergeProgress = 1;
  prank2.phaseTime = 0;
  prank2.phaseDuration = 0.05;
  for (let i = 0; i < 80 && state.ghosts.includes(prank2); i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, () => 0.5);
  }
  assert.equal(state.ghosts.includes(prank2), false);
  assert.equal(state.missedCount, missedBefore + 1);
  assert.equal(state.streak, 0);
  assert.ok(state.comboBreakTimer > 0);
});

test('Level transition displays completedLevel -> next level in ~1.05s via 10-kill target, triggers swamp ripples, and preserves score/combo/EXP/coins', () => {
  const state = createInitialState(1280, 720, 0, 'easy');
  startGame(state, () => 0.5, 1, 'easy');
  state.streak = 11; // COMBO x3
  state.runXp = 55;
  state.runCoins = 12;
  state.levelCaught = state.levelKillTarget - 1;

  const { ghost, cx, cy } = spawnHovering(state, 'normal', 0.5);
  const expectedGain = calculateGhostExpGain('normal', 'easy', 12).earnedXp;
  const res = tapUntilCaught(state, ghost, cx, cy);
  assert.equal(res.hit, true);
  assert.equal(res.leveledUpTo, 2);

  // Score, combo, XP, and coins MUST remain preserved (+ guaranteed kill gold) across level transition
  const coinsAfterKill = state.runCoins;
  assert.equal(state.level, 2);
  assert.equal(state.streak, 12);
  assert.equal(state.runXp, 55 + expectedGain);
  assert.ok(coinsAfterKill >= 12);
  assert.ok(state.levelTransitionTimer >= 0.8 && state.levelTransitionTimer <= 1.2);
  assert.equal(state.levelTransitionInfo?.completedLevel, 1);
  assert.equal(state.levelTransitionInfo?.level, 2);
  // Subtle water ripples emitted on swamp surface during transition
  assert.ok(state.ripples.some((r) => r.active && r.shape === 'water'));

  // Stepping 1.15s completes transition smoothly without breaking combo
  for (let i = 0; i < 30; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, () => 0.5);
  }
  assert.equal(state.levelTransitionTimer, 0);
  assert.equal(state.levelTransitionInfo, null);
  assert.equal(state.streak, 12);
  assert.equal(state.runCoins, coinsAfterKill);
});

test('Level 16 Wealthy Ghost: awards rebalanced gold strictly once & persists in RunSummary', () => {
  // Verify pure range over many deterministic rolls (0..2 rebalanced bonus range)
  for (let step = 0; step < 20; step++) {
    const r = calculateGhostCatchRewards('wealthy', () => step / 20, 'very_easy', 1);
    assert.equal(r.xp, GHOST_BASE_XP.wealthy);
    assert.ok(
      r.coins >= WEALTHY_GHOST_COIN_MIN && r.coins <= WEALTHY_GHOST_COIN_MAX,
      `Expected ${WEALTHY_GHOST_COIN_MIN}..${WEALTHY_GHOST_COIN_MAX} coins, got ${r.coins}`
    );
  }

  const state = createInitialState(1280, 720, 0, 'normal');
  startGame(state, () => 0.5, 16, 'normal');
  const { ghost, cx, cy } = spawnHovering(state, 'wealthy', 0.5);

  const res = tapUntilCaught(state, ghost, cx, cy);
  assert.equal(res.hit, true);
  assert.ok((res.coinsAwarded ?? 0) > 0, 'Wealthy Ghost kill awards positive Clicker RPG gold');
  const coinsAfterFirst = state.runCoins;
  assert.equal(coinsAfterFirst, res.coinsAwarded);
  assert.equal(state.newGhostCounts.wealthy, 1);

  // Extra tap cannot double-award coins
  handlePointerTap(state, cx, cy);
  assert.equal(state.runCoins, coinsAfterFirst);

  finishRound(state);
  assert.equal(state.summary?.earnedCoins, coinsAfterFirst);
  assert.equal(state.summary?.earnedXp, calculateGhostExpGain('wealthy', 'normal', 1).earnedXp);
  assert.equal(state.summary?.newGhostCounts.wealthy, 1);
});

test('Level 1-10 has ZERO new ghosts; Levels 11-15 gradually unlock 1 new ghost per level and giant stays Boss-only', () => {
  // Levels 1-10 must contain ZERO of the 6 new ghosts
  for (let lvl = 1; lvl <= 10; lvl++) {
    const weights = defaultCharacterManager.getWeightsForLevel(lvl);
    for (const kind of NEW_GHOST_KINDS) {
      assert.equal(
        weights[kind] ?? 0,
        0,
        `Level ${lvl} must not spawn new ghost '${kind}'`
      );
    }
  }

  // Gradual 1-per-level unlocks across Levels 11-15
  const expectedUnlocks = {
    scholar: 11,
    scary: 12,
    fiery: 13,
    prankster: 14,
    wealthy: 15,
  } as const;
  for (const [kind, unlockLevel] of Object.entries(expectedUnlocks) as Array<
    [keyof typeof expectedUnlocks, number]
  >) {
    assert.equal(NEW_GHOST_UNLOCK_LEVELS[kind], unlockLevel);
    assert.equal(defaultCharacterManager.getWeightsForLevel(unlockLevel - 1)[kind] ?? 0, 0);
    assert.ok(
      (defaultCharacterManager.getWeightsForLevel(unlockLevel)[kind] ?? 0) > 0,
      `Expected '${kind}' unlocked at Level ${unlockLevel}`
    );
  }

  // Dev Ghost (giant) is strictly Boss-only (never spawns as a regular ghost at any level)
  assert.equal(CHARACTER_REGISTRY.giant.bossOnly, true);
  assert.equal(defaultCharacterManager.getWeightsForLevel(20, { devBossDefeated: true }).giant, 0);
  assert.equal(defaultCharacterManager.getWeightsForLevel(21, { devBossDefeated: true }).giant, 0);
  assert.equal(defaultCharacterManager.getWeightsForLevel(25, { devBossDefeated: true }).giant, 0);

  // Level 16-19 has all 5 regular L11-15 new ghosts active (and zero giant)
  const weights18 = defaultCharacterManager.getWeightsForLevel(18, { devBossDefeated: true });
  for (const kind of Object.keys(expectedUnlocks) as Array<keyof typeof expectedUnlocks>) {
    assert.ok((weights18[kind] ?? 0) > 0);
  }
  assert.equal(weights18.giant, 0);

  // Starting at Level 11 shows Scholar Ghost unlock intro
  const state = createInitialState(1280, 720, 0, 'easy');
  startGame(state, () => 0.5, 11, 'easy');
  const snap = getHudSnapshot(state);
  assert.equal(snap.levelIntro?.variant, 'ghost_unlock');
  assert.equal(snap.levelIntro?.ghostKind, 'scholar');
});

test('ScoreSessionRegistry validates XP, Coins, unlock-level gating, and one-time guest wallet migration', () => {
  const registry = new ScoreSessionRegistry('swamp_test_secret_key_for_rewards_98765');
  const t0 = 1_700_000_000_000;

  // 1. Rejects Wealthy / Coin claims before Level 11
  const s1 = registry.startSession('normal', t0);
  assert.equal(s1.ok, true);
  if (!s1.ok) return;

  const earlyWealthy = registry.validateSubmission(
    {
      sessionId: s1.session.sessionId,
      sessionToken: s1.session.sessionToken,
      difficulty: 'normal',
      score: 180,
      levelReached: 10,
      maxCombo: 4,
      caughtCount: 6,
      durationSec: 40,
      earnedXp: 30,
      earnedCoins: 8,
      newGhostCounts: { wealthy: 1 },
    },
    t0 + 45_000
  );
  assert.equal(earlyWealthy.ok, false);
  assert.equal(earlyWealthy.code, 'UNLOCK_LEVEL_MISMATCH');

  // 2. Rejects tampered XP beyond ceiling
  const badXp = registry.validateSubmission(
    {
      sessionId: s1.session.sessionId,
      sessionToken: s1.session.sessionToken,
      difficulty: 'normal',
      score: 180,
      levelReached: 16,
      maxCombo: 4,
      caughtCount: 6,
      durationSec: 40,
      earnedXp: 9999,
      earnedCoins: 8,
      newGhostCounts: { scholar: 1, wealthy: 1 },
    },
    t0 + 45_000
  );
  assert.equal(badXp.ok, false);
  assert.equal(badXp.code, 'INVALID_XP');

  // 3. Rejects coins outside [5*wealthy, 10*wealthy]
  const validXp6 = computeRunXpBounds(6, 1, 'normal', 16).minXp;
  const badCoins = registry.validateSubmission(
    {
      sessionId: s1.session.sessionId,
      sessionToken: s1.session.sessionToken,
      difficulty: 'normal',
      score: 180,
      levelReached: 16,
      maxCombo: 4,
      caughtCount: 6,
      durationSec: 40,
      earnedXp: validXp6,
      earnedCoins: 25, // impossible for 1 wealthy ghost!
      newGhostCounts: { scholar: 1, wealthy: 1 },
    },
    t0 + 45_000
  );
  assert.equal(badCoins.ok, false);
  assert.equal(badCoins.code, 'INVALID_COINS');

  // 3b. Rejects regular Dev Ghost (giant) claim before its unlock level (25)
  const validXp10 = computeRunXpBounds(10, 2, 'normal', 25).minXp;
  const earlyGiant = registry.validateSubmission(
    {
      sessionId: s1.session.sessionId,
      sessionToken: s1.session.sessionToken,
      difficulty: 'normal',
      score: 420,
      levelReached: 18,
      maxCombo: 6,
      caughtCount: 10,
      durationSec: 40,
      earnedXp: validXp10,
      earnedCoins: 3,
      newGhostCounts: { giant: 1, scary: 1, scholar: 2, fiery: 1, prankster: 1, wealthy: 2 },
    },
    t0 + 45_000
  );
  assert.equal(earlyGiant.ok, false);
  assert.equal(earlyGiant.code, 'UNLOCK_LEVEL_MISMATCH');

  // 4. Accepts mathematically valid Level 25 run with Scholar XP + rebalanced Wealthy Coins + giant
  const okRun = registry.validateSubmission(
    {
      sessionId: s1.session.sessionId,
      sessionToken: s1.session.sessionToken,
      difficulty: 'normal',
      score: 420,
      levelReached: 25,
      maxCombo: 6,
      caughtCount: 10,
      durationSec: 70,
      earnedXp: validXp10,
      earnedCoins: 3, // 2 wealthy * [0..2] -> 3 valid
      newGhostCounts: { giant: 1, scary: 1, scholar: 2, fiery: 1, prankster: 1, wealthy: 2 },
    },
    t0 + 75_000
  );
  assert.equal(okRun.ok, true);
  assert.equal(okRun.validated?.earnedXp, validXp10);
  assert.equal(okRun.validated?.earnedCoins, 3);

  // 5. Wallet migration validates coin/XP consistency and rejects duplicate replay (409)
  const badMig = registry.validateWalletMigration({
    migrationId: 'mig_test_invalid_01',
    xpDelta: 50,
    coinsDelta: 50, // impossible with 0 wealthy
    newGhostCounts: { wealthy: 0 },
  });
  assert.equal(badMig.ok, false);
  assert.equal(badMig.code, 'INVALID_COINS');

  const okMig = registry.validateWalletMigration({
    migrationId: 'mig_test_valid_0001',
    xpDelta: 85, // 1 scholar (30) + 1 wealthy (5) + 10 normal (50) = 85
    coinsDelta: 2,
    newGhostCounts: { scholar: 1, wealthy: 1 },
  });
  assert.equal(okMig.ok, true);
  assert.equal(okMig.validated?.coinsDelta, 2);

  const dupMig = registry.validateWalletMigration({
    migrationId: 'mig_test_valid_0001',
    xpDelta: 85,
    coinsDelta: 2,
    newGhostCounts: { scholar: 1, wealthy: 1 },
  });
  assert.equal(dupMig.ok, false);
  assert.equal(dupMig.status, 409);
  assert.equal(dupMig.code, 'DUPLICATE_MIGRATION');
});
