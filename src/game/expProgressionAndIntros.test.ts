import test from 'node:test';
import assert from 'node:assert/strict';
import { getBossConfig, getBossMaxHp } from './boss';
import { CHARACTER_REGISTRY, getCharacterDefinition } from './characters';
import { getRegularGhostMaxHp, HERO_BASE_ATTACK_POWER } from './heroAttack';
import {
  DIFFICULTY_ORDER,
  DIFFICULTY_PROFILES,
  getComboMultiplierForStreak,
} from './difficulty';
import {
  createDefaultSeenGhostIntros,
  createInitialState,
  dismissNewGhostUnlock,
  formatDynamicGhostTapRequirement,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  setSeenGhostIntros,
  startGame,
  stepGame,
} from './engine';
import { getLevelConfig, getLevelRequiredXp, MAX_GAME_LEVEL } from './levels';
import {
  calculateBossExpGain,
  calculateGhostCatchRewards,
  calculateGhostExpGain,
  GHOST_BASE_XP,
  NEW_GHOST_KINDS,
} from './rewards';
import { ScoreSessionRegistry } from '../server/scoreValidator';

function makeDeterministicRng(seed = 0.42): () => number {
  let s = Math.floor(seed * 100000) || 12345;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function advanceUntilVisibleGhost(state: ReturnType<typeof createInitialState>, rng: () => number) {
  for (let i = 0; i < 240; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, rng);
    const live = state.ghosts.find(
      (g) => !g.caught && !g.ambient && g.lifecycle !== 'bubbling' && g.emergeProgress >= 0.4
    );
    if (live) return live;
  }
  return null;
}

function tapGhostUntilCaught(
  state: ReturnType<typeof createInitialState>,
  ghostId: number,
  rng: () => number
) {
  let lastResult = null;
  for (let i = 0; i < 300; i++) {
    const ghost = state.ghosts.find((g) => g.id === ghostId);
    if (!ghost || ghost.caught) break;
    const spawn = state.spawnPoints.find((sp) => sp.id === ghost.spawnId);
    assert.ok(spawn, 'Expected spawn point for active ghost');
    const bounds = getGhostVisualBounds(ghost, spawn, state.swampMesh);
    lastResult = handlePointerTap(state, bounds.cx, bounds.hitCy, rng);
    state.hitstopTimer = 0;
    if (ghost.caught || lastResult.bossDefeated) break;
  }
  return lastResult;
}

test('1-4. EXP multiplier formula across all 5 difficulties, combo x1..x5, exact 10*3*5=150 sample, and zero double-application', () => {
  // Exact 5 difficulty multipliers preserved
  assert.equal(DIFFICULTY_PROFILES.very_easy.multiplier, 1);
  assert.equal(DIFFICULTY_PROFILES.easy.multiplier, 1.25);
  assert.equal(DIFFICULTY_PROFILES.normal.multiplier, 1.5);
  assert.equal(DIFFICULTY_PROFILES.hard.multiplier, 2);
  assert.equal(DIFFICULTY_PROFILES.master.multiplier, 3);

  // Exact combo tiers: 0-4->x1, 5-9->x2, 10-14->x3, 15-19->x4, 20+->x5
  assert.equal(getComboMultiplierForStreak(0), 1);
  assert.equal(getComboMultiplierForStreak(4), 1);
  assert.equal(getComboMultiplierForStreak(5), 2);
  assert.equal(getComboMultiplierForStreak(9), 2);
  assert.equal(getComboMultiplierForStreak(10), 3);
  assert.equal(getComboMultiplierForStreak(14), 3);
  assert.equal(getComboMultiplierForStreak(15), 4);
  assert.equal(getComboMultiplierForStreak(19), 4);
  assert.equal(getComboMultiplierForStreak(20), 5);
  assert.equal(getComboMultiplierForStreak(50), 5);

  // Exact sample from spec: Base 10 * Usta (x3) * Combo (x5) = 150 EXP
  const masterMaxCombo = calculateGhostExpGain('normal', 'master', 20);
  assert.equal(masterMaxCombo.baseXp, 10);
  assert.equal(masterMaxCombo.difficultyMultiplier, 3);
  assert.equal(masterMaxCombo.comboMultiplier, 5);
  assert.equal(masterMaxCombo.earnedXp, 150);

  // Check every difficulty at combo x1 (streak 1) and combo x3 (streak 10) for Normal Ghost (base 10)
  assert.equal(calculateGhostExpGain('normal', 'very_easy', 1).earnedXp, 10);
  assert.equal(calculateGhostExpGain('normal', 'easy', 1).earnedXp, 13); // Math.round(12.5)
  assert.equal(calculateGhostExpGain('normal', 'normal', 1).earnedXp, 15);
  assert.equal(calculateGhostExpGain('normal', 'hard', 1).earnedXp, 20);
  assert.equal(calculateGhostExpGain('normal', 'master', 1).earnedXp, 30);

  assert.equal(calculateGhostExpGain('normal', 'easy', 10).earnedXp, 38); // Math.round(10 * 1.25 * 3)
  assert.equal(calculateGhostExpGain('scholar', 'master', 20).earnedXp, 900); // 60 * 3 * 5

  // Level EXP targets scale strictly once by each difficulty's xpTargetMultiplier
  for (const level of [1, 2, 5, 11, 25, 49, 50]) {
    for (const diff of DIFFICULTY_ORDER) {
      const expectedTarget = getLevelRequiredXp(level, diff);
      assert.equal(
        getLevelConfig(level, diff).requiredXp,
        expectedTarget,
        `Level ${level} requiredXp must match difficulty-scaled target on ${diff}`
      );
    }
  }

  // Curve is strictly increasing across Levels 1 to 20 (and non-decreasing beyond) across all difficulties
  for (const diff of DIFFICULTY_ORDER) {
    for (let lvl = 1; lvl < 20; lvl++) {
      assert.ok(
        getLevelRequiredXp(lvl + 1, diff) > getLevelRequiredXp(lvl, diff),
        `Level ${lvl + 1} EXP target must exceed Level ${lvl} on ${diff}`
      );
    }
    for (let lvl = 21; lvl < MAX_GAME_LEVEL; lvl++) {
      assert.ok(
        getLevelRequiredXp(lvl + 1, diff) >= getLevelRequiredXp(lvl, diff),
        `Level ${lvl + 1} EXP target must be non-decreasing vs Level ${lvl} on ${diff}`
      );
    }
    assert.ok(getLevelRequiredXp(21, diff) > 0, `Level 21 EXP target must be positive on ${diff}`);
  }
});

test('5. Combo break & escaped ghost NEVER erase earned EXP; empty taps never break combo; partial hits never increment combo', () => {
  const rng = makeDeterministicRng(0.21);
  const state = createInitialState(1280, 720, 0, 'master');
  startGame(state, rng, 4, 'master');

  // Catch 1st ghost (Long Ghost = tall, Clicker RPG HP)
  const ghost = advanceUntilVisibleGhost(state, rng);
  assert.ok(ghost);
  assert.equal(ghost.kind, 'tall');
  const expectedMaxHp = getRegularGhostMaxHp('tall', 4, 'standard', 'master');
  assert.equal(ghost.maxHp, expectedMaxHp);

  const spawn = state.spawnPoints.find((sp) => sp.id === ghost.spawnId)!;
  const bounds = getGhostVisualBounds(ghost, spawn, state.swampMesh);

  // Partial hits: do NOT increment combo, do NOT award EXP
  const totalTaps = Math.ceil(expectedMaxHp / HERO_BASE_ATTACK_POWER);
  for (let t = 1; t < totalTaps; t++) {
    state.hitstopTimer = 0;
    const partial = handlePointerTap(state, bounds.cx, bounds.hitCy, rng);
    assert.equal(partial.partialHit, true);
    assert.equal(state.streak, 0);
    assert.equal(state.runXp, 0);
    assert.equal(state.levelXp, 0);
  }

  // Final hit: increments combo to 1, awards exact EXP (25 * 3 * 1 = 75)
  state.hitstopTimer = 0;
  const kill = handlePointerTap(state, bounds.cx, bounds.hitCy, rng);
  assert.equal(kill.hit, true);
  assert.equal(state.streak, 1);
  assert.equal(state.runXp, 75);
  assert.equal(state.levelXp, 75);

  // Empty tap in empty sky: does NOT break combo, does NOT lose EXP
  const missTap = handlePointerTap(state, 10, 10, rng);
  assert.equal(missTap.hit, false);
  assert.equal(state.streak, 1);
  assert.equal(state.runXp, 75);

  // Force a living ghost to escape (sink fully): breaks combo to 0, NEVER erases earned EXP
  const expBeforeEscape = state.runXp;
  const levelXpBeforeEscape = state.levelXp;
  const nextGhost = advanceUntilVisibleGhost(state, rng);
  assert.ok(nextGhost);
  nextGhost.lifecycle = 'sinking';
  nextGhost.phaseTime = nextGhost.phaseDuration;
  stepGame(state, 0.04, rng);

  assert.equal(state.streak, 0, 'Escaped ghost resets combo streak to 0');
  assert.equal(state.runXp, expBeforeEscape, 'Run EXP must never decrease on escape');
  assert.equal(state.levelXp, levelXpBeforeEscape, 'Level EXP must never decrease on escape');
});

test('6-8. Clicker RPG 10-kill level-up, EXP accumulation, Boss-level stop, and exact 1:1 HUD snapshot sync', () => {
  const rng = makeDeterministicRng(0.37);
  const state = createInitialState(1280, 720, 0, 'master');
  startGame(state, rng, 1, 'master');

  const l1Target = getLevelRequiredXp(1, 'master');
  assert.equal(state.levelKillTarget, 10);

  // On Usta (EXP gain x3): Normal Ghost gives 10 * 3 * 1 = 30 EXP per catch for catches 1..4
  for (let catchIdx = 1; catchIdx <= 4; catchIdx++) {
    state.heroAutoAttack.timer = -999;
    const g = advanceUntilVisibleGhost(state, rng);
    assert.ok(g);
    tapGhostUntilCaught(state, g.id, rng);
    const snap = getHudSnapshot(state);
    assert.equal(snap.level, 1);
    assert.equal(snap.levelCaught, catchIdx);
    assert.equal(snap.levelKillTarget, 10);
    assert.equal(snap.levelXp, catchIdx * 30);
    assert.equal(snap.levelRequiredXp, l1Target);
    assert.equal(snap.lastExpGain?.earnedXp, 30);
    assert.equal(snap.lastExpGain?.difficultyMultiplier, 3);
    assert.equal(snap.lastExpGain?.comboMultiplier, 1);
  }

  // Completing the 10th kill advances to Level 2 while preserving runXp
  state.levelCaught = 9;
  const tenth = advanceUntilVisibleGhost(state, rng);
  assert.ok(tenth);
  const res = tapGhostUntilCaught(state, tenth.id, rng);
  assert.equal(res?.leveledUpTo, 2);
  assert.equal(state.level, 2);
  assert.equal(state.levelCaught, 0);
  assert.ok(state.runXp >= 180, 'Total run EXP preserved without loss');

  const hud2 = getHudSnapshot(state);
  assert.equal(hud2.level, 2);
  assert.equal(hud2.levelRequiredXp, getLevelRequiredXp(2, 'master'));

  // Verify Boss milestone stop: completing Level 9 (10th kill) stops at Level 10 Boss (never skips Boss!)
  const bossStopState = createInitialState(1280, 720, 0, 'master');
  startGame(bossStopState, rng, 9, 'master');
  bossStopState.levelCaught = 9;
  bossStopState.streak = 20;
  const l9Ghost = advanceUntilVisibleGhost(bossStopState, rng);
  assert.ok(l9Ghost);
  const l9Res = tapGhostUntilCaught(bossStopState, l9Ghost.id, rng);
  assert.equal(l9Res?.leveledUpTo, 10, 'Completing Level 9 must stop at Level 10 Boss');
  assert.equal(bossStopState.level, 10);
});

test('9-10. Levels 1-5 ghost intros display dynamic requiredHits and dismiss cleanly', () => {
  const rng = makeDeterministicRng(0.55);
  const expected: Array<{ level: 1 | 2 | 3 | 4 | 5; kind: 'normal' | 'small' | 'approacher' | 'tall' | 'fat' }> = [
    { level: 1, kind: 'normal' },
    { level: 2, kind: 'small' },
    { level: 3, kind: 'approacher' },
    { level: 4, kind: 'tall' },
    { level: 5, kind: 'fat' },
  ];

  for (const item of expected) {
    const state = createInitialState(1280, 720, 0, 'easy');
    startGame(state, rng, item.level, 'easy');
    const snap = getHudSnapshot(state);
    const liveHits = getCharacterDefinition(item.kind).requiredHits;

    assert.equal(snap.levelIntro?.variant, 'ghost_unlock');
    assert.equal(snap.levelIntro?.ghostKind, item.kind);
    assert.equal(snap.levelIntro?.requiredHits, liveHits);
    assert.ok((snap.levelIntro?.message ?? '').length > 10);
    assert.equal(state.seenGhostIntros[item.kind], true);
    assert.ok(formatDynamicGhostTapRequirement(item.kind).length > 0);

    // Dismiss works immediately
    dismissNewGhostUnlock(state);
    assert.equal(getHudSnapshot(state).levelIntro, null);
  }
});

test('11-12. Boss Levels 10/20/30/40/50 show Clicker RPG Boss HP, hero attack damage per tap, zero combo increment on Boss hits, and one-time Boss EXP', () => {
  const rng = makeDeterministicRng(0.61);
  const bossLevels = [10, 20, 30, 40, 50] as const;

  for (const lvl of bossLevels) {
    const state = createInitialState(1280, 720, 0, 'normal');
    startGame(state, rng, lvl, 'normal', lvl > 20);
    const cfg = getBossConfig(lvl, 'normal');
    const snap = getHudSnapshot(state);

    assert.equal(snap.levelIntro?.variant, 'boss_intro');
    assert.equal(snap.levelIntro?.ghostKind, cfg.kind);
    assert.equal(snap.levelIntro?.bossHp, cfg.maxHp);
    assert.equal(snap.levelIntro?.requiredHits, cfg.maxHp);

    // Level 20 is release max for non-admin, Level 50 is absolute max for admin
    assert.equal(snap.isMaxLevel, lvl === 20 || lvl === 50);
  }

  // Test real Level 10 Boss combat: Clicker RPG HP, Hero Attack Power 2 per tap, Boss hits do NOT increment combo streak
  const state10 = createInitialState(1280, 720, 0, 'hard');
  startGame(state10, rng, 10, 'hard');
  state10.streak = 6; // Bring existing x2 combo into Boss
  const boss = advanceUntilVisibleGhost(state10, rng);
  assert.ok(boss && boss.isBoss && boss.boss);
  const expectedBossHp = getBossMaxHp(10, 'hard');
  assert.equal(boss.boss.maxHp, expectedBossHp);

  const spawn = state10.spawnPoints.find((sp) => sp.id === boss.spawnId)!;
  let tapCount = 0;
  const expectedTaps = Math.ceil(expectedBossHp / HERO_BASE_ATTACK_POWER);
  while (!boss.caught && tapCount < expectedTaps + 20) {
    const b = getGhostVisualBounds(boss, spawn, state10.swampMesh);
    const res = handlePointerTap(state10, b.cx, b.hitCy, rng);
    state10.hitstopTimer = 0;
    assert.equal(res.bossHit, true);
    tapCount++;
    assert.equal(state10.streak, 6, 'Boss hits (partial or lethal) must NEVER increment combo streak');
  }
  assert.equal(tapCount, expectedTaps, `Level 10 Boss requires ${expectedTaps} taps at Hero Attack Power ${HERO_BASE_ATTACK_POWER}`);
  assert.equal(boss.caught, true);

  const expectedBossXp = calculateBossExpGain(10, 'hard', 6).earnedXp; // 100 * 2 * 2 = 400
  assert.equal(state10.runXp, expectedBossXp);
  assert.equal(getHudSnapshot(state10).lastExpGain?.earnedXp, expectedBossXp);
});

test('13-14. Level 6 group intro, silent Levels 7-9 & 16-19, and gradual Level 11-15 ghost unlock intros', () => {
  const rng = makeDeterministicRng(0.73);
  const state = createInitialState(1280, 720, 0, 'easy');

  // Level 6 shows group_unlock; Levels 7-9 are silent
  startGame(state, rng, 6, 'easy');
  assert.equal(getHudSnapshot(state).levelIntro?.variant, 'group_unlock');
  for (const lvl of [7, 8, 9]) {
    startGame(state, rng, lvl, 'easy');
    assert.equal(getHudSnapshot(state).levelIntro, null);
  }

  // Levels 11-15 show individual ghost_unlock intros for scholar, scary, fiery, prankster, wealthy
  const l11To15: Array<[number, string]> = [
    [11, 'scholar'],
    [12, 'scary'],
    [13, 'fiery'],
    [14, 'prankster'],
    [15, 'wealthy'],
  ];
  for (const [lvl, kind] of l11To15) {
    startGame(state, rng, lvl, 'easy');
    const snap = getHudSnapshot(state);
    assert.equal(snap.levelIntro?.variant, 'ghost_unlock');
    assert.equal(snap.levelIntro?.ghostKind, kind);
  }

  // Levels 16-19 are silent
  for (let lvl = 16; lvl <= 19; lvl++) {
    startGame(state, rng, lvl, 'easy');
    assert.equal(getHudSnapshot(state).levelIntro, null);
  }
  assert.ok(NEW_GHOST_KINDS.length === 6);
});

test('15. Legacy seenGhostIntros hydration preserves old flags; server ScoreValidator accepts multiplier-scaled EXP and rejects tampered EXP', () => {
  const state = createInitialState(1280, 720, 0, 'normal');
  // Simulate legacy save missing `normal` and `group11`
  setSeenGhostIntros(state, { small: true, approacher: true, tall: false, fat: false });
  assert.deepEqual(state.seenGhostIntros, {
    ...createDefaultSeenGhostIntros(),
    small: true,
    approacher: true,
  });

  // Server validator accepts valid multiplier-scaled EXP (e.g., 10 catches on Usta x3 with combo up to x3 -> 600 EXP)
  const validator = new ScoreSessionRegistry('test-secret-key');
  const started = validator.startSession('master', 1_000_000);
  assert.equal(started.ok, true);
  if (started.ok) {
    const validRun = validator.validateSubmission(
      {
        sessionId: started.session.sessionId,
        sessionToken: started.session.sessionToken,
        difficulty: 'master',
        score: 1200,
        levelReached: 4,
        maxCombo: 10,
        caughtCount: 10,
        durationSec: 25,
        earnedXp: 600,
        earnedCoins: 0,
        newGhostCounts: { giant: 0, scary: 0, scholar: 0, fiery: 0, prankster: 0, wealthy: 0 },
      },
      1_030_000
    );
    assert.equal(validRun.ok, true, 'Valid multiplier-scaled EXP run must pass server validation');
  }

  // Server validator rejects obviously cheated EXP
  const started2 = validator.startSession('very_easy', 2_000_000);
  assert.equal(started2.ok, true);
  if (started2.ok) {
    const cheated = validator.validateSubmission(
      {
        sessionId: started2.session.sessionId,
        sessionToken: started2.session.sessionToken,
        difficulty: 'very_easy',
        score: 100,
        levelReached: 1,
        maxCombo: 5,
        caughtCount: 5,
        durationSec: 15,
        earnedXp: 99999,
        earnedCoins: 0,
      },
      2_020_000
    );
    assert.equal(cheated.ok, false);
    if (!cheated.ok) {
      assert.equal(cheated.code, 'INVALID_XP');
    }
  }

  // Quick check: calculateGhostCatchRewards returns matching expBreakdown
  const rewardCheck = calculateGhostCatchRewards('normal', () => 0.5, 'master', 20);
  assert.equal(rewardCheck.xp, 150);
  assert.equal(rewardCheck.expBreakdown.earnedXp, 150);
  assert.equal(GHOST_BASE_XP.normal, 10);
});
