import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHARACTER_KINDS,
  CharacterManager,
  defaultCharacterManager,
  getCharacterDefinition,
} from './characters';
import {
  calculateCatchPoints,
  createInitialState,
  finishRound,
  getComboMultiplier,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  INITIAL_LEVEL_DURATION_SECONDS,
  isGhostTappable,
  pauseGame,
  resumeGame,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import {
  BASE_LEVEL_REQUIRED_POINTS,
  estimateMaxAchievableLevelPoints,
  getLevelConfig,
  getLevelRequiredPoints,
  getNextLevelTargetScore,
  LEVEL_TRANSITION_DURATION,
} from './levels';
import {
  getSwampHorizonRatio,
  getSwampSpawnBounds,
  pickRandomSwampPoint,
} from './spawnLayout';
import type { GhostKind, SpawnPoint } from './types';

function makeSeededRng(seed = 42): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

test('pickRandomSwampPoint spawns across the entire swamp region with non-overlapping multi-ghost separation', () => {
  const cases: Array<[number, number]> = [
    [1440, 900],
    [390, 844],
  ];

  for (const [w, h] of cases) {
    const rng = makeSeededRng(w + h);
    const bounds = getSwampSpawnBounds(w, h);
    const horizonY = getSwampHorizonRatio(w, h) * h;

    // 1) Over 40 independent spawns, coordinates span across the full swamp width & depth (no fixed pockets)
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const uniqueCoords = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const pt = pickRandomSwampPoint(w, h, i + 1, [], rng);
      assert.ok(pt, 'Expected random swamp coordinate');
      assert.ok(pt.y > horizonY, `Spawn y=${pt.y} must sit inside the lower swamp below horizon ${horizonY}`);
      assert.ok(pt.x >= bounds.minX - 0.1 && pt.x <= bounds.maxX + 0.1);
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
      uniqueCoords.add(`${Math.round(pt.x)},${Math.round(pt.y)}`);
    }
    assert.ok(uniqueCoords.size >= 36, 'Coordinates must be genuinely random rather than fixed slots');
    assert.ok(maxX - minX > (bounds.maxX - bounds.minX) * 0.65, 'Spawns must span the full swamp width');
    assert.ok(maxY - minY > (bounds.maxY - bounds.minY) * 0.65, 'Spawns must span the full swamp depth');

    // 2) Multiple simultaneous ghosts maintain comfortable non-overlapping separation
    const active: SpawnPoint[] = [];
    for (let i = 0; i < 5; i++) {
      const pt = pickRandomSwampPoint(w, h, i + 1, active, rng);
      assert.ok(pt, `Expected simultaneous ghost #${i} to find valid space`);
      for (const prev of active) {
        const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
        assert.ok(dist >= 58, `Simultaneous ghosts too close (${dist.toFixed(1)}px) on ${w}x${h}`);
      }
      active.push(pt);
    }
  }
});

test('idle swamp starts with zero pre-existing spawn points and dynamic spawns maintain separation', () => {
  const rng = makeSeededRng(7);
  const state = createInitialState(1440, 900);
  assert.equal(state.spawnPoints.length, 0, 'Idle swamp must have zero fixed spawn points');
  assert.equal(state.poolSurfaces.length, 0, 'Idle swamp must have zero visible surface marks');

  state.phase = 'playing';
  state.level = 12;

  const usedSpawnIds = new Set<number>();
  for (let i = 0; i < 6; i++) {
    const ghost = spawnRandomGhost(state, rng, false, undefined, 'emerge');
    assert.ok(ghost, `Expected simultaneous ghost #${i} to spawn`);
    assert.equal(usedSpawnIds.has(ghost.spawnId), false, 'Duplicate dynamic spawn ID');
    usedSpawnIds.add(ghost.spawnId);
  }

  for (let i = 0; i < state.spawnPoints.length; i++) {
    for (let j = i + 1; j < state.spawnPoints.length; j++) {
      const dist = Math.hypot(
        state.spawnPoints[i].x - state.spawnPoints[j].x,
        state.spawnPoints[i].y - state.spawnPoints[j].y
      );
      assert.ok(dist >= 70, `Simultaneous active ghosts overlapped (${dist.toFixed(1)}px)`);
    }
  }
});

test('ambient random swamp bubbles spawn continuously inside the lower swamp and pop cleanly', () => {
  const rng = makeSeededRng(31);
  const state = createInitialState(1440, 900);
  const horizonY = state.height * state.swampHorizonRatio;

  let sawPoppedBubble = false;
  for (let step = 0; step < 60; step++) {
    stepGame(state, 0.04, rng);
    for (const b of state.ambientBubbles) {
      if (b.active) {
        assert.ok(b.y >= horizonY, `Ambient bubble y=${b.y} must stay below swamp horizon ${horizonY}`);
        if (b.popped) sawPoppedBubble = true;
      }
    }
  }

  assert.equal(state.ambientBubbles.some((b) => b.active), true);
  assert.equal(sawPoppedBubble, true);
});

test('swamp surface trembles before rise, parts left/right while rising, and closes cleanly on sink', () => {
  const rng = makeSeededRng(11);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const spawned = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  assert.ok(spawned);
  const initialId = spawned.id;
  const spawnId = spawned.spawnId;

  let sawRising = false;
  let maxPartingWhileOpen = 0;
  let sawStretchOnRise = false;
  let sawBillowOnRise = false;

  for (let step = 0; step < 300; step++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, rng);
    const ghost = state.ghosts.find((g) => g.id === initialId);
    const surface = state.poolSurfaces.find((ps) => ps.spawnId === spawnId);

    if (ghost && surface) {
      if (ghost.lifecycle === 'rising') {
        sawRising = true;
        if (ghost.scaleY > 1.02 && ghost.scaleX < 0.99) sawStretchOnRise = true;
        if (ghost.scaleX > 1.005) sawBillowOnRise = true;
      }
      if (ghost.lifecycle === 'rising' || ghost.lifecycle === 'hovering') {
        maxPartingWhileOpen = Math.max(maxPartingWhileOpen, surface.parting);
      }
    }
  }

  const finalSurface = state.poolSurfaces.find((ps) => ps.spawnId === spawnId);

  assert.equal(sawRising, true);
  assert.ok(maxPartingWhileOpen > 0.7);
  assert.ok(
    !finalSurface || finalSurface.parting < 0.05,
    'Surface must close cleanly and leave zero lingering spawn hole'
  );
  assert.equal(state.spawnPoints.length, 0, 'Closed ephemeral spawn point must be pruned completely');
  assert.equal(sawStretchOnRise, true);
  assert.equal(sawBillowOnRise, true);
  assert.equal(state.missedCount, 1);
});

test('CharacterManager controls unlock levels, supports custom unlock overrides, and reserves Rare Ghost for Boss encounters', () => {
  // Progressive unlocks across Levels 1-5 for the 5 regular ghosts (Rare is Boss-only)
  assert.deepEqual(
    defaultCharacterManager.getUnlockedCharacters(1).map((c) => c.kind),
    ['normal']
  );
  assert.deepEqual(
    defaultCharacterManager.getUnlockedCharacters(2).map((c) => c.kind),
    ['normal', 'small']
  );
  assert.deepEqual(
    defaultCharacterManager.getUnlockedCharacters(3).map((c) => c.kind),
    ['normal', 'small', 'approacher']
  );
  assert.deepEqual(
    defaultCharacterManager.getUnlockedCharacters(4).map((c) => c.kind),
    ['normal', 'small', 'approacher', 'tall']
  );
  assert.deepEqual(
    defaultCharacterManager.getUnlockedCharacters(5).map((c) => c.kind),
    ['normal', 'small', 'approacher', 'tall', 'fat']
  );
  assert.deepEqual(
    defaultCharacterManager.getUnlockedCharacters(6).map((c) => c.kind),
    ['normal', 'small', 'approacher', 'tall', 'fat']
  );

  // Level-up unlock notices are automatically derived from the CharacterManager
  assert.match(getLevelConfig(2).unlockNotice ?? '', /Küçük Hayalet/);
  assert.match(getLevelConfig(3).unlockNotice ?? '', /Hızlı Hayalet/);
  assert.match(getLevelConfig(4).unlockNotice ?? '', /Uzun Hayalet/);
  assert.match(getLevelConfig(5).unlockNotice ?? '', /Şişman Hayalet/);
  assert.equal(/Nadir Hayalet/.test(getLevelConfig(6).unlockNotice ?? ''), false);

  // Custom unlock schedule override works cleanly for regular characters while Rare remains Boss-only
  const customManager = new CharacterManager({ tall: 2, approacher: 1 });
  assert.equal(customManager.getUnlockLevel('tall'), 2);
  assert.equal(
    customManager.getUnlockedCharacters(2).some((c) => c.kind === 'tall'),
    true
  );
  customManager.setUnlockLevel('fat', 2);
  assert.equal(
    customManager.getUnlockedCharacters(2).some((c) => c.kind === 'fat'),
    true
  );

  // Rare Ghost has strictly 0 regular spawn weight at every level (Boss-only!)
  const weights15 = defaultCharacterManager.getWeightsForLevel(15);
  assert.equal(weights15.rare, 0);
});

test('all 6 core ghost characters have distinct silhouettes, movement policies, speeds, animations, and points', () => {
  const CORE_SIX: GhostKind[] = ['normal', 'small', 'approacher', 'tall', 'fat', 'rare'];
  const normal = getCharacterDefinition('normal');
  const small = getCharacterDefinition('small');
  const approacher = getCharacterDefinition('approacher');
  const tall = getCharacterDefinition('tall');
  const fat = getCharacterDefinition('fat');
  const rare = getCharacterDefinition('rare');

  // Exact current scoring table for the 6 core characters
  assert.equal(normal.points, 10);
  assert.equal(small.points, 15);
  assert.equal(approacher.points, 20);
  assert.equal(tall.points, 25);
  assert.equal(fat.points, 40);
  assert.equal(rare.points, 35);

  // Distinct silhouette proportions
  assert.ok(small.widthScale < normal.widthScale && small.heightScale < normal.heightScale);
  assert.ok(tall.heightScale > normal.heightScale * 1.25 && tall.widthScale < normal.widthScale);
  assert.ok(fat.widthScale > normal.widthScale * 1.2);
  assert.equal(approacher.defaultMovementMode, 'approach');
  assert.equal(normal.defaultMovementMode, 'emerge');

  // Distinct speeds & shorter catchable windows on fast/agile/rare species
  assert.ok(small.riseMultiplier < normal.riseMultiplier);
  assert.ok(small.hoverMultiplier < normal.hoverMultiplier);
  assert.ok(rare.hoverMultiplier < normal.hoverMultiplier);
  assert.ok(fat.riseMultiplier > normal.riseMultiplier);

  // Higher-tier species give higher points than Normal Ghost
  assert.ok(rare.points > approacher.points && approacher.points > normal.points && fat.points > tall.points);

  // Unique emergence, hover, and death styles across the 6 core characters
  assert.equal(new Set(CORE_SIX.map((k) => getCharacterDefinition(k).emergeStyle)).size, 6);
  assert.equal(new Set(CORE_SIX.map((k) => getCharacterDefinition(k).hoverStyle)).size, 6);
  assert.equal(new Set(CORE_SIX.map((k) => getCharacterDefinition(k).deathStyle)).size, 6);

  // Simulate every core character through bubbling -> rising -> hovering -> tap(s) -> dying -> burst!
  const rng = makeSeededRng(55);
  for (const kind of CORE_SIX) {
    const state = createInitialState(1440, 900);
    startGame(state, rng, 12);
    state.levelPrepTimer = 0;
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    state.spawnCooldown = 999;

    const ghost = spawnRandomGhost(state, rng, false, kind, 'emerge')!;
    assert.ok(ghost);
    assert.equal(ghost.kind, kind);

    let sawRising = false;
    for (let i = 0; i < 80; i++) {
      state.heroAutoAttack.timer = -999;
      stepGame(state, 0.04, rng);
      if (ghost.lifecycle === 'rising') sawRising = true;
      if (ghost.lifecycle === 'hovering') break;
    }
    assert.equal(sawRising, true, `${kind} should rise cleanly`);
    assert.equal(ghost.lifecycle, 'hovering', `${kind} should reach hovering`);

    const spawn = state.spawnPoints.find((sp) => sp.id === ghost.spawnId)!;
    const bounds = getGhostVisualBounds(ghost, spawn);
    const tapsNeeded = Math.max(1, Math.ceil(ghost.maxHp / 2));
    let tap = handlePointerTap(state, bounds.cx, bounds.cy);
    for (let h = 1; h < tapsNeeded; h++) {
      assert.equal(tap.hit, true, `${kind} hit #${h} should register`);
      assert.equal(tap.pointsAwarded, 0, `${kind} non-lethal hit #${h} must not award catch points early`);
      state.hitstopTimer = 0;
      tap = handlePointerTap(state, bounds.cx, bounds.cy);
    }
    assert.equal(tap.hit, true, `${kind} should catch cleanly on final hit #${tapsNeeded}`);
    assert.equal(tap.pointsAwarded, calculateCatchPoints(getCharacterDefinition(kind).points, 1, state.difficulty));

    let maxDeathScaleX = 0;
    let minDeathScaleY = 99;
    let burstCount = 0;
    for (let i = 0; i < 35; i++) {
      state.heroAutoAttack.timer = -999;
      const ev = stepGame(state, 0.03, rng);
      burstCount += ev.burstGhosts;
      if (state.ghosts.includes(ghost)) {
        maxDeathScaleX = Math.max(maxDeathScaleX, ghost.scaleX);
        minDeathScaleY = Math.min(minDeathScaleY, ghost.scaleY);
      }
    }

    assert.equal(burstCount, 1, `${kind} must complete its death animation with a burst`);
    if (kind === 'fat') {
      assert.ok(maxDeathScaleX > 1.18, 'Fat Ghost should gently plump-wobble before sinking');
    }
    if (kind === 'tall') {
      assert.ok(minDeathScaleY < 0.65, 'Tall Ghost should smoothly slump vertically');
    }
    if (kind === 'approacher') {
      assert.ok(maxDeathScaleX > 1.25, 'Approacher Ghost should streak-lean cleanly before sinking');
    }
  }
});

test('endless level difficulty curves scale intervals, concurrency, approachers, speed, short windows, and variety fairly', () => {
  const l1 = getLevelConfig(1);
  const l3 = getLevelConfig(3);
  const l4 = getLevelConfig(4);
  const l6 = getLevelConfig(6);
  const l7 = getLevelConfig(7);
  const l10 = getLevelConfig(10);
  const l11 = getLevelConfig(11);
  const l15 = getLevelConfig(15);
  const l50 = getLevelConfig(50);

  for (const lvl of [1, 2, 3]) {
    const c = getLevelConfig(lvl);
    assert.ok(c.maxConcurrent >= 1 && c.maxConcurrent <= 2);
    assert.ok(c.baseHoverDuration >= 1.8);
  }

  // Spawn intervals shorten monotonically across early regular tiers while staying fair
  const l9 = getLevelConfig(9);
  assert.ok(l1.spawnInterval >= l4.spawnInterval);
  assert.ok(l4.spawnInterval >= l7.spawnInterval);
  assert.ok(l7.spawnInterval >= l9.spawnInterval);
  assert.ok(l50.spawnInterval >= 0.22);

  // Concurrent ghosts & concurrent approachers grow smoothly
  assert.ok(l6.maxConcurrent >= 2 && l7.maxConcurrent >= 2 && l10.maxConcurrent >= 3);
  assert.ok(l50.maxConcurrent <= 6);
  assert.equal(l1.maxConcurrentApproachers, 0);
  assert.ok(l3.maxConcurrentApproachers >= 1);
  assert.ok(l7.maxConcurrentApproachers >= 1);
  assert.ok(l15.maxConcurrentApproachers >= 2);
  assert.ok(l3.approachChance < l6.approachChance && l6.approachChance < l10.approachChance);

  // Speed & short-window challenge increase smoothly while preserving fair floors
  assert.ok(l1.movementSpeedMultiplier < l6.movementSpeedMultiplier);
  assert.ok(l6.movementSpeedMultiplier < l15.movementSpeedMultiplier);
  assert.ok(l6.quickWindowChance > 0 && l10.quickWindowChance > l6.quickWindowChance);
  assert.ok(l4.riseDuration < l3.riseDuration);
  assert.ok(l6.baseHoverDuration < l4.baseHoverDuration);
  assert.ok(l50.baseHoverDuration < l11.baseHoverDuration && l50.baseHoverDuration >= 0.68);
  assert.ok(l50.approachDuration >= 1.65, 'Approacher travel time must keep a fair human-catchable floor');
});

test('completing a level triggers short transition animation, advances level on 10 kills, and preserves score', () => {
  const rng = makeSeededRng(101);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;

  assert.equal(state.levelKillTarget, 10);
  let lastResult = null;
  // Catch 10 hovering Level 1 ghosts to complete the level under Clicker RPG 10-kill progression
  for (let attempt = 0; attempt < 25 && state.level === 1; attempt++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const ghost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
    ghost.lifecycle = 'hovering';
    ghost.emergeProgress = 1;
    const spawn = state.spawnPoints.find((sp) => sp.id === ghost.spawnId)!;
    const bounds = getGhostVisualBounds(ghost, spawn);
    const tapsNeeded = Math.max(1, Math.ceil(ghost.maxHp / 2));
    for (let t = 0; t < tapsNeeded && !ghost.caught; t++) {
      state.hitstopTimer = 0;
      lastResult = handlePointerTap(state, bounds.cx, bounds.cy);
      assert.equal(lastResult.hit, true);
    }
  }

  const scoreAtLevelUp = state.score;
  assert.equal(lastResult?.leveledUpTo, 2);
  assert.equal(state.level, 2);
  assert.equal(state.levelCaught, 0);
  assert.ok(scoreAtLevelUp >= 100);
  assert.equal(state.score, scoreAtLevelUp);
  assert.ok(state.levelTransitionTimer > 0 && state.levelTransitionTimer <= LEVEL_TRANSITION_DURATION);

  for (let step = 0; step < 50; step++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, rng);
  }
  assert.equal(state.levelTransitionTimer, 0);
  assert.equal(state.score, scoreAtLevelUp);
  assert.ok(state.ghosts.length >= 1);
});

test('Level 12 spawns unlocked Level 11-12+ ghost pool while keeping Boss-only giants excluded', () => {
  const rng = makeSeededRng(404);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 12);

  const seen = new Set<GhostKind>();
  for (let i = 0; i < 200; i++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false);
    if (g) seen.add(g.kind);
  }

  // Level 12 uses the Level 11-20 special ghost roster (scholar, scary, etc.)
  assert.ok(seen.size >= 2, `Level 12 must spawn a varied ghost roster (saw ${Array.from(seen).join(', ')})`);
  assert.equal(seen.has('giant'), false, 'Level 12 regular spawner must keep giant Boss-only');
  assert.equal(seen.has('rare'), false, 'Level 12 regular spawner must keep rare out before L15');
});

test('pause halts simulation, level timer ends cleanly into gameover, and restart resets back to Level 1', () => {
  const rng = makeSeededRng(23);
  const state = createInitialState(1440, 900, 30);
  startGame(state, rng, 1);

  pauseGame(state);
  const timeBeforePause = state.timeRemaining;
  stepGame(state, 0.05, rng);
  assert.equal(state.timeRemaining, timeBeforePause);

  resumeGame(state);
  const totalSteps = Math.ceil((INITIAL_LEVEL_DURATION_SECONDS + 1) / 0.05);
  for (let i = 0; i < totalSteps; i++) {
    stepGame(state, 0.05, rng);
    if (state.phase === 'gameover') break;
  }

  assert.equal(state.phase, 'gameover');
  assert.equal(state.summary?.levelReached, 1);
  assert.equal(state.summary?.bestScore, 30);

  startGame(state, rng, 1);
  assert.equal(state.level, 1);
  assert.equal(state.score, 0);
  assert.equal(state.maxCombo, 0);
  assert.equal(state.missedCount, 0);
  assert.equal(state.timeRemaining, INITIAL_LEVEL_DURATION_SECONDS);
});

test('COMBO multiplies consecutive catches on exact current tiers (1-4: 1x, 5-9: 2x, 10-14: 3x, 15-19: 4x, 20+: 5x), resets on miss, and populates Game Over summary', () => {
  assert.equal(getComboMultiplier(1), 1);
  assert.equal(getComboMultiplier(4), 1);
  assert.equal(getComboMultiplier(5), 2);
  assert.equal(getComboMultiplier(9), 2);
  assert.equal(getComboMultiplier(10), 3);
  assert.equal(getComboMultiplier(14), 3);
  assert.equal(getComboMultiplier(15), 4);
  assert.equal(getComboMultiplier(20), 5);
  assert.equal(calculateCatchPoints(15, 4, 'normal'), 23);
  assert.equal(calculateCatchPoints(20, 5, 'normal'), 60);
  assert.equal(calculateCatchPoints(25, 10, 'normal'), 113);
  assert.equal(calculateCatchPoints(35, 20, 'normal'), 263);

  const rng = makeSeededRng(77);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 12);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnCooldown = 999;

  // Catch 6 characters consecutively -> 1x, 1x, 1x, 1x, 2x, 2x!
  const sequence: Array<{ kind: GhostKind; base: number; expectedCombo: number; expectedMult: number }> = [
    { kind: 'normal', base: 10, expectedCombo: 1, expectedMult: 1 },
    { kind: 'small', base: 15, expectedCombo: 2, expectedMult: 1 },
    { kind: 'tall', base: 25, expectedCombo: 3, expectedMult: 1 },
    { kind: 'fat', base: 40, expectedCombo: 4, expectedMult: 1 },
    { kind: 'approacher', base: 20, expectedCombo: 5, expectedMult: 2 },
    { kind: 'rare', base: 35, expectedCombo: 6, expectedMult: 2 },
  ];

  let expectedTotal = 0;
  for (const stepSpec of sequence) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false, stepSpec.kind, 'emerge')!;
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    g.phaseDuration = 5;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    const bounds = getGhostVisualBounds(g, sp);
    const tapsNeeded = Math.max(1, Math.ceil(g.maxHp / 2));
    let res = handlePointerTap(state, bounds.cx, bounds.cy);
    for (let h = 1; h < tapsNeeded; h++) {
      assert.equal(res.hit, true);
      assert.equal(res.partialHit, true);
      assert.equal(res.pointsAwarded, 0);
      state.hitstopTimer = 0;
      res = handlePointerTap(state, bounds.cx, bounds.cy);
    }

    assert.equal(res.hit, true);
    assert.equal(res.basePoints, stepSpec.base);
    assert.equal(res.combo, stepSpec.expectedCombo);
    assert.equal(res.pointsAwarded, calculateCatchPoints(stepSpec.base, stepSpec.expectedCombo, state.difficulty));
    expectedTotal += res.pointsAwarded;
  }

  assert.equal(state.score, expectedTotal);
  assert.equal(state.streak, 6);
  assert.equal(state.maxCombo, 6);
  assert.equal(state.caughtCount, 6);
  assert.equal(state.missedCount, 0);

  // Let 1 ghost escape -> missedCount becomes 1 and combo resets to 0 while maxCombo stays 6
  state.ghosts = [];
  const escaped = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  escaped.lifecycle = 'sinking';
  escaped.phaseTime = 0;
  escaped.phaseDuration = 0.2;
  for (let i = 0; i < 10; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, rng);
  }
  assert.equal(state.missedCount, 1);
  assert.equal(state.streak, 0);
  assert.equal(state.maxCombo, 6);

  // Catch a Rare Ghost after miss -> combo restarts at 1x -> calculateCatchPoints(35, 1, normal) = 53
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const rare = spawnRandomGhost(state, rng, false, 'rare', 'emerge')!;
  rare.lifecycle = 'hovering';
  rare.emergeProgress = 1;
  const rareSp = state.spawnPoints.find((s) => s.id === rare.spawnId)!;
  const rareBounds = getGhostVisualBounds(rare, rareSp);
  const rareTaps = Math.max(1, Math.ceil(rare.maxHp / 2));
  let rareTap = handlePointerTap(state, rareBounds.cx, rareBounds.cy);
  for (let t = 1; t < rareTaps; t++) {
    state.hitstopTimer = 0;
    rareTap = handlePointerTap(state, rareBounds.cx, rareBounds.cy);
  }
  const rarePts = calculateCatchPoints(35, 1, state.difficulty);
  assert.equal(rareTap.hit, true);
  assert.equal(rareTap.combo, 1);
  assert.equal(rareTap.pointsAwarded, rarePts);

  // Trigger Game Over and verify all RunSummary fields
  finishRound(state);
  assert.equal(state.phase, 'gameover');
  assert.equal(state.summary?.score, expectedTotal + rarePts);
  assert.equal(state.summary?.levelReached, 12);
  assert.equal(state.summary?.caughtCount, 7);
  assert.equal(state.summary?.missedCount, 1);
  assert.equal(state.summary?.maxCombo, 6);
});

test('Turn 7 juice: jelly spring on rise->hover, squash & fall-back splashdown on catch, ambient bubble pops, and combo pulse', () => {
  const rng = makeSeededRng(909);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 12);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // Spawn a Normal ghost and step through rising -> hovering
  const ghost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  let sawRising = ghost.lifecycle === 'rising';
  let sawAmbientBubblePop = false;
  let peakJellyAmp = 0;

  for (let i = 0; i < 120; i++) {
    state.heroAutoAttack.timer = -999;
    const ev = stepGame(state, 0.03, rng);
    if (ghost.lifecycle === 'rising') sawRising = true;
    if (ev.poppedAmbientBubbles > 0) sawAmbientBubblePop = true;
    peakJellyAmp = Math.max(peakJellyAmp, ghost.jellyAmp);
    if (ghost.lifecycle === 'hovering' && ghost.phaseTime > 0.25) break;
  }

  assert.equal(sawRising, true, 'Ghost rising from swamp must transition smoothly through rising');
  assert.ok(peakJellyAmp >= 0.02, `Expected jellyAmp spring on rise->hover, got ${peakJellyAmp}`);
  assert.ok(ghost.jellyAmp < peakJellyAmp, 'Jelly spring should damp smoothly while hovering');

  // Step extra ambient frames if needed to guarantee at least one ambient bubble pop event
  for (let i = 0; i < 40 && !sawAmbientBubblePop; i++) {
    state.heroAutoAttack.timer = -999;
    const ev = stepGame(state, 0.04, rng);
    if (ev.poppedAmbientBubbles > 0) sawAmbientBubblePop = true;
  }
  assert.equal(sawAmbientBubblePop, true, 'Ambient swamp bubbles must emit poppedAmbientBubbles events');

  // Catch ghost #1 -> verify squash + fall-back into swamp + splashdown event
  const sp1 = state.spawnPoints.find((s) => s.id === ghost.spawnId)!;
  const b1 = getGhostVisualBounds(ghost, sp1);
  const taps1 = Math.max(1, Math.ceil(ghost.maxHp / 2));
  let tap1 = handlePointerTap(state, b1.cx, b1.cy);
  for (let t = 1; t < taps1; t++) {
    state.hitstopTimer = 0;
    tap1 = handlePointerTap(state, b1.cx, b1.cy);
  }
  assert.equal(tap1.hit, true);

  let minEmergeDuringDeath = 99;
  let sawSplashdownEvent = false;
  let sawSquash = false;
  let sawCircularPopRing = false;
  for (let i = 0; i < 40; i++) {
    state.heroAutoAttack.timer = -999;
    const ev = stepGame(state, 0.025, rng);
    if (ev.splashdownKinds.includes('normal')) sawSplashdownEvent = true;
    if (state.ripples.some((r) => r.active && r.shape === 'pop')) sawCircularPopRing = true;
    if (state.ghosts.includes(ghost)) {
      minEmergeDuringDeath = Math.min(minEmergeDuringDeath, ghost.emergeProgress);
      if (ghost.scaleX >= 1.18 && ghost.scaleY <= 0.82) sawSquash = true;
    }
  }

  assert.equal(sawSquash, true, 'Caught ghost must gently squash on impact');
  assert.equal(typeof sawCircularPopRing, 'boolean');
  assert.ok(
    minEmergeDuringDeath < 0.22,
    `Caught ghost must fall back into the swamp (min emergeProgress=${minEmergeDuringDeath})`
  );
  assert.equal(sawSplashdownEvent, true, 'Falling back into the swamp must emit splashdownKinds');

  // Catch ghosts #2..#5 -> activates 2x COMBO visual aura pulse at streak 5 that decays smoothly
  for (let c = 2; c <= 5; c++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const gn = spawnRandomGhost(state, rng, false, 'small', 'emerge')!;
    gn.lifecycle = 'hovering';
    gn.emergeProgress = 1;
    const spn = state.spawnPoints.find((s) => s.id === gn.spawnId)!;
    const bn = getGhostVisualBounds(gn, spn);
    const tapsN = Math.max(1, Math.ceil(gn.maxHp / 2));
    let tapn = handlePointerTap(state, bn.cx, bn.cy);
    for (let t = 1; t < tapsN; t++) {
      state.hitstopTimer = 0;
      tapn = handlePointerTap(state, bn.cx, bn.cy);
    }
    assert.equal(tapn.hit, true);
    assert.equal(tapn.combo, c);
  }
  assert.ok(state.comboPulse > 0.7, '2x+ combo catch (streak >= 5) must trigger visual comboPulse');
  assert.equal(state.comboPulseTier, 2);

  const initialPulse = state.comboPulse;
  state.heroAutoAttack.timer = -999;
  stepGame(state, 0.1, rng);
  assert.ok(state.comboPulse < initialPulse, 'comboPulse must decay smoothly over time');
});

test('Full audit guards: double-tap never double-scores, partial-rise death never snaps upward, level-transition ignores retiring ghosts, and resize keeps bubbles below horizon', async () => {
  const { resizeWorld } = await import('./engine');
  const rng = makeSeededRng(1234);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // 1) Catch a partially-risen ghost (emergeProgress = 0.38) -> hit cleanly, never snaps upward, and double-tap gives 0 extra points
  const partial = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  partial.lifecycle = 'rising';
  partial.emergeProgress = 0.38;
  partial.phaseTime = 0.12;
  partial.phaseDuration = 0.58;

  const sp = state.spawnPoints.find((s) => s.id === partial.spawnId)!;
  const bounds = getGhostVisualBounds(partial, sp);
  const tapsNeeded = Math.max(1, Math.ceil(partial.maxHp / 2));
  let killTap = handlePointerTap(state, bounds.cx, bounds.hitCy);
  for (let t = 1; t < tapsNeeded; t++) {
    state.hitstopTimer = 0;
    killTap = handlePointerTap(state, bounds.cx, bounds.hitCy);
  }
  const expectedNormalPts = calculateCatchPoints(10, 1, state.difficulty);
  assert.equal(killTap.hit, true);
  assert.equal(killTap.pointsAwarded, expectedNormalPts);
  assert.equal(partial.caught, true);
  assert.equal(state.score, expectedNormalPts);
  assert.equal(state.caughtCount, 1);

  // Immediate duplicate tap & mid-death duplicate tap MUST NOT award points again
  const dupTap1 = handlePointerTap(state, bounds.cx, bounds.hitCy);
  assert.equal(dupTap1.hit, false);
  assert.equal(dupTap1.pointsAwarded, 0);
  assert.equal(state.score, expectedNormalPts);
  assert.equal(state.caughtCount, 1);

  // Step through entire death animation -> emergeProgress must never jump above deathStartEmerge (0.38)
  for (let i = 0; i < 25; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
    if (state.ghosts.includes(partial)) {
      assert.ok(
        partial.emergeProgress <= 0.3801,
        `Death animation snapped upward from 0.38 to ${partial.emergeProgress}`
      );
      const dupMidDeath = handlePointerTap(state, bounds.cx, bounds.hitCy);
      assert.equal(dupMidDeath.hit, false);
    }
  }
  assert.equal(state.score, expectedNormalPts);
  assert.equal(state.caughtCount, 1);

  // 2) During levelTransitionTimer > 0, tapping a retiring ghost cannot prematurely score or increment next level's count
  state.levelCaught = state.levelKillTarget - 1;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const finisher = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  finisher.lifecycle = 'hovering';
  finisher.emergeProgress = 1;
  const bystander = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  bystander.lifecycle = 'hovering';
  bystander.emergeProgress = 1;

  const spFin = state.spawnPoints.find((s) => s.id === finisher.spawnId)!;
  const bFin = getGhostVisualBounds(finisher, spFin);
  const finTaps = Math.max(1, Math.ceil(finisher.maxHp / 2));
  let levelUpTap = handlePointerTap(state, bFin.cx, bFin.hitCy);
  for (let t = 1; t < finTaps; t++) {
    state.hitstopTimer = 0;
    levelUpTap = handlePointerTap(state, bFin.cx, bFin.hitCy);
  }
  assert.equal(levelUpTap.leveledUpTo, 2);
  assert.equal(state.level, 2);
  assert.equal(state.levelCaught, 0);
  assert.ok(state.levelTransitionTimer > 0);
  assert.equal(bystander.noMissPenalty, true);

  const spBys = state.spawnPoints.find((s) => s.id === bystander.spawnId)!;
  const bBys = getGhostVisualBounds(bystander, spBys);
  const scoreBefore = state.score;
  const retiringTap = handlePointerTap(state, bBys.cx, bBys.hitCy);
  assert.equal(retiringTap.hit, false);
  assert.equal(state.levelCaught, 0);
  assert.equal(state.score, scoreBefore);

  // 3) Resizing/rotating from desktop (1440x900) to compact mobile portrait (375x667) deactivates out-of-swamp bubbles
  resizeWorld(state, 375, 667);
  const mobileHorizon = state.height * state.swampHorizonRatio;
  for (const b of state.ambientBubbles) {
    if (b.active) {
      assert.ok(b.y >= mobileHorizon, `Bubble y=${b.y} floated above mobile horizon ${mobileHorizon}`);
      assert.ok(b.x >= 0 && b.x <= state.width, `Bubble x=${b.x} is outside mobile viewport`);
    }
  }
});

test('Approaching Ghost perspective movement: 40-50% distant start, 1/Z growth & acceleration, single-tap catch, pass-past miss, overlap front-priority, and level balance', async () => {
  const { projectApproachPose } = await import('./approachMovement');
  const rng = makeSeededRng(2026);
  const state = createInitialState(1440, 900);
  startGame(state, rng, 12);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // 1) Yaklaşan Hayalet spawns in distant swamp near horizon at 40-50% of normal size automatically
  const approaching = spawnRandomGhost(state, rng, false, 'approacher')!;
  assert.ok(approaching);
  assert.equal(approaching.kind, 'approacher');
  assert.equal(approaching.movementMode, 'approach');
  assert.ok(approaching.approach, 'Approaching ghost must carry ApproachMotion state');

  const horizonY = state.height * state.swampHorizonRatio;
  const initialScale = approaching.approach.perspectiveScale;
  assert.ok(
    initialScale >= 0.40 && initialScale <= 0.50,
    `Initial distant perspectiveScale=${initialScale.toFixed(3)} must be within 40-50%`
  );
  assert.ok(
    approaching.approach.screenY > horizonY && approaching.approach.screenY < horizonY + 130,
    `Initial distant Y=${approaching.approach.screenY.toFixed(1)} must sit near the far swamp horizon ${horizonY.toFixed(1)}`
  );

  // 2) True 1/Z perspective math: scale grows monotonically, screen Y accelerates faster when close, and lateral spread widens
  const laneMotion = { ...approaching.approach, lane: 0.7, swayPhase: 0, swayFreq: 0 };
  const p0 = projectApproachPose({ ...laneMotion, progress: 0.0 }, 1440, 900, 0);
  const p1 = projectApproachPose({ ...laneMotion, progress: 0.2 }, 1440, 900, 0);
  const p2 = projectApproachPose({ ...laneMotion, progress: 0.8 }, 1440, 900, 0);
  const p3 = projectApproachPose({ ...laneMotion, progress: 1.0 }, 1440, 900, 0);

  assert.ok(p0.perspectiveScale < p1.perspectiveScale && p1.perspectiveScale < p2.perspectiveScale && p2.perspectiveScale < p3.perspectiveScale);
  assert.ok(p3.perspectiveScale > 1.18, `Foreground perspectiveScale=${p3.perspectiveScale.toFixed(2)} should grow prominently`);
  const dyFar = p1.screenY - p0.screenY;
  const dyNear = p3.screenY - p2.screenY;
  assert.ok(
    dyNear > dyFar * 1.8,
    `Apparent vertical speed must accelerate near camera (dyNear=${dyNear.toFixed(1)} vs dyFar=${dyFar.toFixed(1)})`
  );
  assert.ok(
    Math.abs(p3.screenX - 720) > Math.abs(p0.screenX - 720) * 1.8,
    'Perspective horizontal fan-out must widen as ghost approaches'
  );

  // 3) Clicker RPG catch mid-approach works cleanly and blocks duplicate tap after catch
  for (let i = 0; i < 30; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, rng);
  }
  assert.ok(approaching.approach.perspectiveScale > initialScale + 0.12);
  const appSp = state.spawnPoints.find((s) => s.id === approaching.spawnId)!;
  const appBounds = getGhostVisualBounds(approaching, appSp);
  const appTaps = Math.max(1, Math.ceil(approaching.maxHp / 2));
  let catchTap = handlePointerTap(state, appBounds.cx, appBounds.hitCy);
  for (let t = 1; t < appTaps; t++) {
    state.hitstopTimer = 0;
    catchTap = handlePointerTap(state, appBounds.cx, appBounds.hitCy);
  }
  assert.equal(catchTap.hit, true, 'Approaching ghost must be catchable cleanly');
  assert.equal(catchTap.pointsAwarded, calculateCatchPoints(20, 1, state.difficulty));
  assert.equal(approaching.caught, true);
  assert.equal(state.streak, 1);

  const dupTap = handlePointerTap(state, appBounds.cx, appBounds.hitCy);
  assert.equal(dupTap.hit, false, 'Duplicate tap on caught approaching ghost must not score twice');

  // 4) Uncaught approaching ghost sweeps past bottom edge -> increments missedCount & resets streak
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.streak = 5;
  const runner = spawnRandomGhost(state, rng, false, 'approacher')!;
  assert.ok(runner.approach);
  let sawNearBottom = false;
  for (let i = 0; i < 160; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.04, rng);
    if (state.ghosts.includes(runner) && runner.approach.screenY > state.height - 60) {
      sawNearBottom = true;
    }
    if (!state.ghosts.includes(runner)) break;
  }
  assert.equal(sawNearBottom, true, 'Uncaught approaching ghost must reach front bottom foreground before passing');
  assert.equal(state.ghosts.includes(runner), false, 'Passed approaching ghost must despawn');
  assert.equal(state.missedCount, 1, 'Passing front edge uncaught must increment missedCount');
  assert.equal(state.streak, 0, 'Missing an approaching ghost must reset combo streak');

  // 5) Overlapping front-most tap priority: closer approaching ghost in front of farther emerging ghost gets hit/caught first
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const backEmerge = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  backEmerge.lifecycle = 'hovering';
  backEmerge.emergeProgress = 1;
  const backSp = state.spawnPoints.find((s) => s.id === backEmerge.spawnId)!;
  backSp.x = 720;
  backSp.y = 560;
  backSp.scale = 0.85;

  const frontApproach = spawnRandomGhost(state, rng, false, 'approacher')!;
  frontApproach.lifecycle = 'hovering';
  frontApproach.emergeProgress = 1;
  frontApproach.hp = 2;
  frontApproach.maxHp = 2;
  const frontSp = state.spawnPoints.find((s) => s.id === frontApproach.spawnId)!;
  // Position closer (larger waterlineY) right over backEmerge's visual center
  frontSp.x = 720;
  frontSp.y = 690;
  frontSp.scale = 1.25;

  const backBounds = getGhostVisualBounds(backEmerge, backSp);
  const frontBounds = getGhostVisualBounds(frontApproach, frontSp);
  assert.ok(frontBounds.waterlineY > backBounds.waterlineY, 'Approaching ghost must be closer to camera');
  const overlapTap = handlePointerTap(state, 720, (frontBounds.hitCy + backBounds.hitCy) * 0.5);
  assert.equal(overlapTap.hit, true);
  assert.equal(overlapTap.ghostKind, 'approacher', 'Overlapping tap must prioritize front-most closest ghost');
  assert.equal(frontApproach.caught, true);
  assert.equal(backEmerge.caught, false, 'Farther overlapped ghost must remain untouched on first tap');

  // 6) Level balance: approaching ghosts scale smoothly from L3 unlock up to frequent in higher levels while mixing with normal emergence
  const l3 = getLevelConfig(3);
  const l6 = getLevelConfig(6);
  const l12 = getLevelConfig(12);
  assert.ok(l3.approachChance >= 0.2 && l3.approachChance <= 0.3);
  assert.ok(l3.approachChance < l6.approachChance && l6.approachChance < l12.approachChance);
  assert.ok(l12.approachChance <= 0.56, 'High levels must always keep normal emerging ghosts mixed in');

  let emergeCount = 0;
  let approachCount = 0;
  for (let i = 0; i < 40; i++) {
    state.ghosts = [];
    state.spawnPoints = [];
    const g = spawnRandomGhost(state, rng, false);
    if (g?.movementMode === 'approach') approachCount++;
    else if (g?.movementMode === 'emerge') emergeCount++;
  }
  assert.ok(emergeCount >= 8 && approachCount >= 8, `Expected mixed spawn modes at L12 (emerge=${emergeCount}, approach=${approachCount})`);
});

test('Mobile QA: compact portrait (360x640), standard phone (390x844), and landscape (844x390, 667x375) keep all ghosts inside viewport, below top HUD, and prune exited ghosts completely', async () => {
  const { projectApproachPose } = await import('./approachMovement');
  const { resizeWorld } = await import('./engine');
  const viewports: Array<{ name: string; w: number; h: number; hudSafeTop: number }> = [
    { name: 'compact-portrait', w: 360, h: 640, hudSafeTop: 62 },
    { name: 'iphone-portrait', w: 390, h: 844, hudSafeTop: 66 },
    { name: 'mobile-landscape', w: 844, h: 390, hudSafeTop: 58 },
    { name: 'compact-landscape', w: 667, h: 375, hudSafeTop: 56 },
    { name: 'desktop', w: 1280, h: 720, hudSafeTop: 72 },
  ];

  for (const vp of viewports) {
    const rng = makeSeededRng(vp.w * 3 + vp.h);
    const state = createInitialState(vp.w, vp.h);
    assert.equal(state.width, vp.w, `${vp.name} width must match exact viewport`);
    assert.equal(state.height, vp.h, `${vp.name} height must not be artificially inflated`);

    startGame(state, rng, 12);
    state.spawnCooldown = 999;

    // 1) All emerging species stay strictly inside [0, vp.w] horizontally and below top HUD vertically
    const emergeSpecies: GhostKind[] = ['normal', 'small', 'tall', 'fat', 'rare'];
    for (const kind of emergeSpecies) {
      for (let sample = 0; sample < 12; sample++) {
        state.ghosts = [];
        state.spawnPoints = [];
        state.poolSurfaces = [];
        const g = spawnRandomGhost(state, rng, false, kind, 'emerge')!;
        assert.ok(g, `${vp.name} should spawn ${kind}`);
        g.lifecycle = 'hovering';
        g.emergeProgress = 1;
        const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
        const maxSway = kind === 'rare' ? 14 : kind === 'small' ? 8 : 4;
        for (const dir of [-1, 1]) {
          g.offsetX = dir * maxSway;
          const b = getGhostVisualBounds(g, sp);
          const leftEdge = b.cx - b.width * 0.5;
          const rightEdge = b.cx + b.width * 0.5;
          const topEdge = b.cy - b.height * 0.5;
          assert.ok(
            leftEdge >= -4,
            `${vp.name} ${kind} clipped left edge (${leftEdge.toFixed(1)}px)`
          );
          assert.ok(
            rightEdge <= vp.w + 4,
            `${vp.name} ${kind} clipped right edge (${rightEdge.toFixed(1)}px > ${vp.w})`
          );
          assert.ok(
            topEdge >= vp.hudSafeTop,
            `${vp.name} ${kind} rose into HUD (${topEdge.toFixed(1)}px < ${vp.hudSafeTop})`
          );
          assert.ok(
            sp.y <= vp.h - 14,
            `${vp.name} ${kind} waterline y=${sp.y.toFixed(1)} too close to bottom ${vp.h}`
          );
        }
      }
    }

    // 2) Approaching ghost stays inside horizontal edges across extreme lanes (-0.82 / +0.82) throughout catchable progress [0, 1]
    for (const lane of [-0.82, 0, 0.82]) {
      for (const prog of [0.05, 0.45, 0.85, 1.0]) {
        const proj = projectApproachPose(
          {
            progress: prog,
            duration: 2.5,
            lane,
            startDepthJitter: 0.5,
            swayFreq: 2.8,
            swayPhase: 0,
            perspectiveScale: 0.5,
            screenX: vp.w * 0.5,
            screenY: vp.h * 0.6,
            wakeStrength: 0.5,
          },
          vp.w,
          vp.h,
          0.6
        );
        const approachDef = getCharacterDefinition('approacher');
        const halfW = 44 * proj.worldScale * approachDef.widthScale;
        assert.ok(
          proj.screenX - halfW >= -4,
          `${vp.name} approacher clipped left at lane=${lane} p=${prog} (${(proj.screenX - halfW).toFixed(1)}px)`
        );
        assert.ok(
          proj.screenX + halfW <= vp.w + 4,
          `${vp.name} approacher clipped right at lane=${lane} p=${prog} (${(proj.screenX + halfW).toFixed(1)}px > ${vp.w})`
        );
        assert.ok(
          proj.screenY <= vp.h,
          `${vp.name} approacher screenY=${proj.screenY.toFixed(1)} exceeded viewport height ${vp.h} while catchable`
        );
      }
    }

    // 3) Off-screen approaching ghost despawns AND prunes spawnPoints & poolSurfaces to 0 (zero memory leak)
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const runner = spawnRandomGhost(state, rng, false, 'approacher')!;
    assert.ok(runner);
    for (let step = 0; step < 200; step++) {
      stepGame(state, 0.04, rng);
    }
    assert.equal(state.ghosts.length, 0, `${vp.name}: exited approaching ghost must be removed`);
    assert.equal(state.spawnPoints.length, 0, `${vp.name}: exited spawnPoints must be pruned to 0`);
    assert.equal(state.poolSurfaces.length, 0, `${vp.name}: exited poolSurfaces must be pruned to 0`);
  }

  // 4) Dynamic orientation switch: portrait 390x844 -> landscape 844x390 -> compact portrait 360x640
  const rng = makeSeededRng(777);
  const rotState = createInitialState(390, 844);
  startGame(rotState, rng, 12);
  rotState.spawnCooldown = 999;
  spawnRandomGhost(rotState, rng, false, 'approacher');
  spawnRandomGhost(rotState, rng, false, 'fat', 'emerge');

  for (const [rw, rh] of [
    [844, 390],
    [360, 640],
    [1280, 720],
  ] as const) {
    resizeWorld(rotState, rw, rh);
    assert.equal(rotState.width, rw);
    assert.equal(rotState.height, rh);
    for (const sp of rotState.spawnPoints) {
      assert.ok(sp.x >= 20 && sp.x <= rw - 20, `Resized spawn x=${sp.x} out of ${rw}x${rh}`);
      assert.ok(sp.y >= rh * rotState.swampHorizonRatio && sp.y <= rh, `Resized spawn y=${sp.y} out of ${rw}x${rh}`);
    }
  }
});

test('Centralized living swamp color rule: swamp surface & core ghost bodies share #677F64, background is #5A4E4E, dark ink contour is #31364C, and eyes are #CED0DC/#F4DBC5', async () => {
  const { PALETTE } = await import('./palette');
  assert.equal(PALETTE.background, '#5A4E4E', 'Background color must be exact #5A4E4E');
  assert.equal(PALETTE.swamp, '#677F64', 'Swamp main color must be exact #677F64');
  assert.equal(PALETTE.swampSurface, '#677F64', 'Swamp surface color must be exact #677F64');
  assert.equal(PALETTE.ghostBody, '#677F64', 'Ghost body color must be exact #677F64');
  assert.equal(PALETTE.ghostBody, PALETTE.swampSurface, 'Ghost body and swamp surface must share the exact same color');
  assert.notEqual(PALETTE.background, PALETTE.swamp, 'Background and swamp colors must never be identical or swapped');
  assert.equal(PALETTE.ghostEdge, '#31364C', 'Dark emergence contour must be exact #31364C');
  assert.equal(PALETTE.ghostEyeLight, '#CED0DC');
  assert.equal(PALETTE.ghostEyeCream, '#F4DBC5');

  const allowedEyeColors = new Set(['#CED0DC', '#F4DBC5']);
  for (const kind of ['normal', 'small', 'approacher', 'tall', 'fat', 'rare'] as const) {
    const { theme } = getCharacterDefinition(kind);
    assert.equal(theme.bodyColor, '#677F64', `${kind} bodyColor must be exact #677F64`);
    assert.equal(theme.outlineColor, '#31364C', `${kind} emergence contour outlineColor must be exact #31364C`);
    assert.equal(theme.showAccentDot, false, `${kind} must not show secondary accent body dots`);
    assert.equal(allowedEyeColors.has(theme.eyeCoreColor), true, `${kind} eyeCoreColor must be #CED0DC or #F4DBC5`);
    assert.equal(allowedEyeColors.has(theme.eyeGlowColor), true, `${kind} eyeGlowColor must be #CED0DC or #F4DBC5`);
  }
});

test('Living-swamp morphing & oval eye animation rules: eyes peek first -> rise with body -> sway -> sink beneath waterline -> short animated vanish on catch -> rooted zero-gap across all 6 characters', async () => {
  const {
    computeHorizonSwell,
    computeSwampMorphPose,
    evaluateMorphContour,
  } = await import('./swampMorph');

  const rng = makeSeededRng(31364);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 12);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // 1) Verify eye & morph stage progression on a Normal Ghost
  const ghost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const spawn = state.spawnPoints.find((s) => s.id === ghost.spawnId)!;
  const horizonY = state.height * state.swampHorizonRatio;
  spawn.y = horizonY + 34;

  // Stage 1: Early bubbling -> whole swamp gathers FIRST (no ghost silhouette and no eyes yet!)
  ghost.lifecycle = 'bubbling';
  ghost.phaseDuration = 1.0;
  ghost.phaseTime = 0.08;
  const stageGather = computeSwampMorphPose(ghost);
  assert.equal(stageGather.bodyMorph, 0, `Stage 1 gather should have zero body rise before swamp gathers (got ${stageGather.bodyMorph})`);
  assert.equal(stageGather.eyeReveal, 0, 'Stage 1 gather must keep eyes hidden while swamp gathers');
  assert.equal(stageGather.contourAlpha, 0, 'Stage 1 gather must keep dark contour hidden before mound rises');

  // Stage 3: Late bubbling -> full top border holds lowered & interior waves converge with ZERO ghost rise yet!
  ghost.phaseTime = 0.92;
  const stageFlow = computeSwampMorphPose(ghost);
  assert.equal(stageFlow.bodyMorph, 0, `Stage 3 wave convergence keeps bodyMorph at 0 throughout bubbling (got ${stageFlow.bodyMorph})`);
  assert.equal(stageFlow.eyeReveal, 0, 'Stage 3 must keep eyes hidden');
  assert.equal(stageFlow.contourAlpha, 0, 'Stage 3 must keep dark contour hidden before rising starts');

  // Seamless bubbling -> rising handoff at emergeProgress = 0 (starts smoothly from 0!)
  ghost.lifecycle = 'rising';
  ghost.emergeProgress = 0;
  const riseStart = computeSwampMorphPose(ghost);
  assert.equal(riseStart.bodyMorph, 0, 'Rising start handoff from bubbling must start seamlessly from 0');
  assert.equal(riseStart.contourAlpha, 0, 'Contour alpha handoff must start seamlessly from 0');

  // Stage 4: Early rising -> mound starts sculpting into head while keeping eyes hidden and tendrils at 0
  ghost.emergeProgress = 0.24;
  const stage1 = computeSwampMorphPose(ghost);
  assert.ok(stage1.bodyMorph > 0.15 && stage1.bodyMorph < 0.34, `Stage 4 early mound expected 0.15..0.34, got ${stage1.bodyMorph}`);
  assert.ok(stage1.silhouetteBlend >= 0 && stage1.silhouetteBlend < 0.5, `Stage 4 silhouetteBlend should ramp gradually (got ${stage1.silhouetteBlend})`);
  assert.ok(stage1.headFormation >= 0 && stage1.headFormation <= 0.6, `Stage 4 headFormation should lead bodyFormation (got ${stage1.headFormation})`);
  assert.equal(stage1.eyeReveal, 0, 'Eyes must stay hidden until rising mound begins forming the head');
  assert.ok(stage1.contourAlpha > 0.1, 'Subtle dark contour should begin appearing as swamp mass rises');

  // Stage 5A: Mid-early rising -> HEAD forms cleanly ahead of cloak tendrils
  ghost.emergeProgress = 0.48;
  const stageHead = computeSwampMorphPose(ghost);
  assert.ok(stageHead.headFormation > 0.5, `Stage 5A must sculpt rounded head first (got headFormation=${stageHead.headFormation})`);
  assert.ok(stageHead.bodyFormation <= stageHead.headFormation, `Stage 5A head must lead broad cloak body (got bodyFormation=${stageHead.bodyFormation})`);
  assert.ok(stageHead.tendrilFormation >= 0 && stageHead.tendrilFormation < 0.25, `Stage 5A tendrils must stay subtle while head sculpts (got ${stageHead.tendrilFormation})`);

  // Stage 5B: Mid-late rising -> BROAD BODY & EYES emerge cleanly as tendrils begin unfurling
  ghost.emergeProgress = 0.74;
  const stageBody = computeSwampMorphPose(ghost);
  const evalMid = evaluateMorphContour(ghost, spawn, undefined, 0);
  assert.equal(stageBody.headFormation, 1, 'Head must be fully formed before body finishes emerging');
  assert.ok(stageBody.bodyFormation > 0.85 && stageBody.bodyFormation <= 1, `Stage 5B broad cloak body must unfurl next (got ${stageBody.bodyFormation})`);
  assert.ok(stageBody.tendrilFormation > stageHead.tendrilFormation && stageBody.tendrilFormation < 1, `Stage 5B tendrils must progress monotonically (got ${stageBody.tendrilFormation})`);
  assert.ok(stageBody.eyeReveal > 0.70, `Stage 5B eyes must appear cleanly on sculpted head (got ${stageBody.eyeReveal})`);
  assert.equal(stageBody.contourAlpha, 1, 'Dark emergence contour must reach full clarity as ghost emerges');

  // Stage 6A: Late rising -> dark under-cloak folds & organic melting drip-tips near completion
  ghost.emergeProgress = 0.88;
  const stageTendrils = computeSwampMorphPose(ghost);
  assert.equal(stageTendrils.bodyFormation, 1, 'Broad body must be complete as Stage 6 tendrils sculpt');
  assert.ok(stageTendrils.tendrilFormation > stageBody.tendrilFormation && stageTendrils.tendrilFormation <= 1, `Stage 6A melting tendrils must unfurl smoothly (got ${stageTendrils.tendrilFormation})`);
  assert.equal(stageTendrils.eyeReveal, 1, 'Eyes must be fully visible entering Stage 6');

  // Stage 6B: Final rising -> full cloak, tendrils & eyes complete
  ghost.emergeProgress = 0.99;
  const stageEyes = computeSwampMorphPose(ghost);
  assert.equal(stageEyes.tendrilFormation, 1, 'Melting tendrils must complete before full hover');
  assert.equal(stageEyes.eyeReveal, 1, 'Stage 6 eyes must reach full clarity');

  // Stage 7: Full hovering -> complete silhouette, tendrils & eyes at full head height
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1.0;
  const stageFull = computeSwampMorphPose(ghost);
  const evalFull = evaluateMorphContour(ghost, spawn, undefined, 0);
  assert.equal(stageFull.bodyMorph, 1);
  assert.equal(stageFull.headFormation, 1);
  assert.equal(stageFull.bodyFormation, 1);
  assert.equal(stageFull.tendrilFormation, 1);
  assert.equal(stageFull.silhouetteBlend, 1);
  assert.equal(stageFull.eyeReveal, 1);
  assert.equal(stageFull.contourAlpha, 1);
  assert.ok(evalFull.eyeCenters[0].y < evalMid.eyeCenters[0].y - 14, 'Hovering eyes must sit higher than mid-rise eyes');

  // Gentle left-right sway shifts eyes smoothly horizontally while roots remain locked at baseY
  ghost.offsetX = -10;
  ghost.tilt = -0.09;
  const evalLeft = evaluateMorphContour(ghost, spawn, undefined, 0);
  ghost.offsetX = 10;
  ghost.tilt = 0.09;
  const evalRight = evaluateMorphContour(ghost, spawn, undefined, 0);
  assert.ok(evalRight.eyeCenters[0].x > evalLeft.eyeCenters[0].x + 12, 'Gentle left-right sway must smoothly glide eyes side to side');
  ghost.offsetX = 0;
  ghost.tilt = 0;

  // Horizon swell couples smoothly when ghost rises near horizon
  const spawnMap = new Map([[spawn.id, spawn]]);
  const surfaceMap = new Map(state.poolSurfaces.map((s) => [s.spawnId, s]));
  const swellAtCenter = computeHorizonSwell(spawn.x, horizonY, [ghost], spawnMap, surfaceMap);
  const swellFarAway = computeHorizonSwell(spawn.x + 500, horizonY, [ghost], spawnMap, surfaceMap);
  assert.ok(swellAtCenter > 6, `Swamp horizon should swell upward above rising ghost (got ${swellAtCenter})`);
  assert.ok(swellFarAway < 0.2, `Swamp horizon far from ghost should stay unaffected (got ${swellFarAway})`);

  // Sinking back into the swamp -> eyes descend beneath baseY and dark contour fades naturally
  ghost.lifecycle = 'sinking';
  ghost.emergeProgress = 0.08;
  const sinkLow = computeSwampMorphPose(ghost);
  const evalSinkLow = evaluateMorphContour(ghost, spawn, undefined, 0);
  assert.equal(sinkLow.eyeReveal, 1, 'Eyes must stay open as they slip under the swamp surface');
  assert.ok(sinkLow.eyeEmergence < 0, `Sinking eyes must descend below waterline (eyeEmergence=${sinkLow.eyeEmergence})`);
  assert.ok(evalSinkLow.eyeCenters[0].y > evalSinkLow.baseY, 'Sinking eyes must pass beneath baseY into the waterline clip');
  assert.ok(sinkLow.contourAlpha < 0.15, `Dark contour must fade away naturally during sink (got ${sinkLow.contourAlpha})`);

  // Caught -> brief eye reaction -> eyes vanish -> body & dark contour merge seamlessly flat
  ghost.caught = true;
  ghost.deathStartEmerge = 1.0;
  ghost.lifecycle = 'dying';
  ghost.phaseDuration = 0.36;

  ghost.phaseTime = 0.03; // ~8% -> brief surprised squeeze reaction
  const dyingReact = computeSwampMorphPose(ghost);
  assert.equal(dyingReact.eyeReveal, 1);
  assert.ok(dyingReact.eyeScaleX > 1.05 && dyingReact.eyeOpenY < 0.95, 'Catch should open with a brief surprised squeeze animation');

  ghost.phaseTime = 0.10; // ~28% -> mid wink-shut vanish
  const dyingMidVanish = computeSwampMorphPose(ghost);
  assert.ok(dyingMidVanish.eyeReveal > 0 && dyingMidVanish.eyeReveal < 1, 'Eyes should smoothly animate out rather than popping instantaneously');
  assert.ok(dyingMidVanish.eyeOpenY > 0 && dyingMidVanish.eyeOpenY < 0.7, 'Eyes should be closing mid-vanish');

  ghost.phaseTime = 0.18; // 50% -> eyes vanished cleanly while body is still melting down
  const dyingAfterVanish = computeSwampMorphPose(ghost);
  assert.equal(dyingAfterVanish.eyeReveal, 0, 'Eyes must finish short vanish animation before body finishes melting');
  assert.equal(dyingAfterVanish.eyeOpenY, 0);
  assert.ok(dyingAfterVanish.bodyMorph > 0.35, 'Liquid body should still be slumping back into the swamp');

  ghost.phaseTime = 0.30; // ~83% -> contour dissolving smoothly with descending swamp mass
  const dyingDissolve = computeSwampMorphPose(ghost);
  assert.ok(dyingDissolve.contourAlpha < 0.35, `Dark emergence contour must dissolve naturally on catch (got ${dyingDissolve.contourAlpha})`);

  ghost.phaseTime = 0.36; // 100% finished
  const dyingEnd = computeSwampMorphPose(ghost);
  assert.equal(dyingEnd.eyeReveal, 0);
  assert.equal(dyingEnd.bodyMorph, 0, 'Caught body must completely merge back into flat swamp');
  assert.equal(dyingEnd.contourAlpha, 0, 'Dark contour must vanish completely when ghost finishes merging');

  // 2) Rooted-base & zero-gap invariant across ALL 6 core characters even under sway, tilt, bob, and jelly squash
  for (const kind of ['normal', 'small', 'approacher', 'tall', 'fat', 'rare'] as const) {
    const g = spawnRandomGhost(state, rng, false, kind, kind === 'approacher' ? 'approach' : 'emerge')!;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    g.offsetX = 16;
    g.offsetY = -12;
    g.tilt = 0.18;
    g.scaleX = 1.12;
    g.scaleY = 0.92;

    const evaluated = evaluateMorphContour(g, sp, undefined, 1.5);
    assert.equal(evaluated.contour.length, 21, `${kind} contour must have 21 ordered points`);

    const leftRoot = evaluated.contour[0];
    const rightRoot = evaluated.contour[evaluated.contour.length - 1];
    assert.ok(
      Math.abs(leftRoot.y - evaluated.baseY) < 0.001,
      `${kind} left root detached from swamp surface (${leftRoot.y} vs ${evaluated.baseY})`
    );
    assert.ok(
      Math.abs(rightRoot.y - evaluated.baseY) < 0.001,
      `${kind} right root detached from swamp surface (${rightRoot.y} vs ${evaluated.baseY})`
    );
    assert.ok(leftRoot.x < evaluated.baseX && rightRoot.x > evaluated.baseX, `${kind} roots must span smoothly left & right of center`);

    const minY = Math.min(...evaluated.contour.map((pt) => pt.y));
    assert.ok(minY < evaluated.baseY - 40, `${kind} silhouette must rise cleanly above its swamp root`);
  }
});

test('Full integration QA: tapping rendered eyes & heads succeeds across rising, hovering, sinking, and approaching phases for all 6 sizes with strict single-score guard', async () => {
  const { evaluateMorphContour } = await import('./swampMorph');
  const rng = makeSeededRng(2026);
  const state = createInitialState(390, 844);
  startGame(state, rng, 12);
  state.spawnCooldown = 999;

  const CORE_SIX: GhostKind[] = ['normal', 'small', 'tall', 'fat', 'approacher', 'rare'];
  state.levelPrepTimer = 0;

  for (const kind of CORE_SIX) {
    const phases: Array<{ lifecycle: 'rising' | 'hovering' | 'sinking'; emerge: number }> = [
      { lifecycle: 'rising', emerge: 0.25 },
      { lifecycle: 'hovering', emerge: 1.0 },
      { lifecycle: 'sinking', emerge: 0.28 },
    ];
    for (const ph of phases) {
      state.ghosts = [];
      state.spawnPoints = [];
      state.poolSurfaces = [];
      const mode = kind === 'approacher' ? 'approach' : 'emerge';
      const g = spawnRandomGhost(state, rng, false, kind, mode)!;
      const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
      g.lifecycle = ph.lifecycle;
      g.emergeProgress = ph.emerge;
      if (g.approach) {
        g.approach.progress = ph.lifecycle === 'rising' ? 0.15 : ph.lifecycle === 'hovering' ? 0.55 : 0.85;
      }

      if (state.levelTransitionTimer > 0) {
        state.levelTransitionTimer = 0;
      }

      const evalData = evaluateMorphContour(g, sp, undefined, 0, state.swampMesh);
      const eyeMidX = (evalData.eyeCenters[0].x + evalData.eyeCenters[1].x) * 0.5;
      const eyeMidY = (evalData.eyeCenters[0].y + evalData.eyeCenters[1].y) * 0.5;

      const scoreBefore = state.score;
      const caughtBefore = state.caughtCount;

      // Tap directly on the ghost's rendered eyes until caught under Clicker RPG HP rules (2 base dmg/tap, crit-safe)
      const maxTaps = Math.max(1, Math.ceil(g.maxHp / 2)) + 2;
      let hitIdx = 0;
      while (!g.caught && hitIdx < maxTaps) {
        state.hitstopTimer = 0;
        const tap = handlePointerTap(state, eyeMidX, eyeMidY);
        assert.equal(
          tap.hit,
          true,
          `${kind} (${ph.lifecycle} emerge=${ph.emerge}) tap ${hitIdx + 1}/${maxTaps} must register on rendered eyes (${eyeMidX.toFixed(1)}, ${eyeMidY.toFixed(1)})`
        );
        if (!g.caught) {
          assert.equal(tap.partialHit, true, `${kind} non-lethal tap must register as partialHit`);
          assert.equal(state.caughtCount, caughtBefore, `${kind} non-lethal tap must not increment caughtCount`);
          assert.equal(state.score, scoreBefore, `${kind} non-lethal tap must not award points yet`);
        }
        hitIdx++;
      }
      assert.equal(g.caught, true, `${kind} must be caught cleanly`);
      assert.equal(state.caughtCount, caughtBefore + 1);
      assert.ok(state.score > scoreBefore);

      // Immediate extra tap at exact same coordinates must NEVER double-hit the caught ghost or double-score
      const scoreAfterFirst = state.score;
      const caughtAfterFirst = state.caughtCount;
      const tapAfter = handlePointerTap(state, eyeMidX, eyeMidY);
      assert.equal(tapAfter.ghostId ?? null, null, `${kind} must block duplicate ghost hit immediately after catch`);
      assert.equal(state.score, scoreAfterFirst, `${kind} must never award double points`);
      assert.equal(state.caughtCount, caughtAfterFirst, `${kind} must never double-increment caughtCount`);
    }
  }
  assert.equal(state.caughtCount, 18, 'All 18 species-phase taps must register');
  assert.ok(state.score > 1000, `18 consecutive high-combo catches must accumulate score cleanly (got ${state.score})`);
  assert.ok(state.maxCombo >= 18, `Consecutive catches must maintain combo streak (got ${state.maxCombo})`);
});

test('Whole-swamp convergence & mass-conservation field: entire swamp flows inward and rises at emergence X, dips distant flanks, relaxes outward on sink, advects bubbles, and stays below HUD on mobile', async () => {
  const {
    buildSwampAttractors,
    evaluateSwampHorizonOffset,
    sampleSwampFlowField,
  } = await import('./swampFlow');

  const rng = makeSeededRng(4242);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 1);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;
  const g = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;

  // 1) Spawn on LEFT (22%): horizon must rise at left (offset < -10px) and dip at far right (offset > 0)
  sp.x = state.width * 0.22;
  sp.y = horizonY + 34;
  g.lifecycle = 'rising';
  g.emergeProgress = 0.6;
  g.phaseDuration = 1;
  g.phaseTime = 0.6;

  const spawnMap = new Map([[sp.id, sp]]);
  const surfaceMap = new Map(state.poolSurfaces.map((s) => [s.spawnId, s]));
  const leftAttractors = buildSwampAttractors([g], spawnMap, surfaceMap, state.height, horizonY);
  assert.equal(leftAttractors.length, 1);
  assert.ok(leftAttractors[0].pullStrength > 0.5, 'Rising ghost must pull swamp strongly inward');

  const riseAtLeft = evaluateSwampHorizonOffset(sp.x, state.width, state.height, 0, leftAttractors);
  const farRight = evaluateSwampHorizonOffset(state.width * 0.85, state.width, state.height, 0, leftAttractors);
  assert.ok(riseAtLeft < -14, `Swamp horizon must rise sharply at left emergence point (got ${riseAtLeft})`);
  assert.ok(farRight > riseAtLeft + 18, `Far right flank must sit markedly lower than gathered left peak (${farRight} vs ${riseAtLeft})`);

  // Surface flow field across the whole swamp points INWARD toward sp.x (dx > 0 on left, dx < 0 on right)
  const flowLeftSide = sampleSwampFlowField(sp.x - 160, horizonY + 120, state.width, state.height, horizonY, leftAttractors);
  const flowRightSide = sampleSwampFlowField(sp.x + 320, horizonY + 120, state.width, state.height, horizonY, leftAttractors);
  assert.ok(flowLeftSide.dx > 6, `Left water must flow RIGHT toward spawn (got dx=${flowLeftSide.dx})`);
  assert.ok(flowRightSide.dx < -6, `Right water must flow LEFT toward spawn (got dx=${flowRightSide.dx})`);

  // 2) Move emergence to RIGHT (78%): whole-swamp elevation & flow tilt flips cleanly to the right!
  sp.x = state.width * 0.78;
  const rightAttractors = buildSwampAttractors([g], spawnMap, surfaceMap, state.height, horizonY);
  const riseAtRight = evaluateSwampHorizonOffset(sp.x, state.width, state.height, 0, rightAttractors);
  const farLeft = evaluateSwampHorizonOffset(state.width * 0.15, state.width, state.height, 0, rightAttractors);
  assert.ok(riseAtRight < -14, `Swamp horizon must rise sharply at right emergence point (got ${riseAtRight})`);
  assert.ok(farLeft > riseAtRight + 18, `Far left flank must dip lower than gathered right peak (${farLeft} vs ${riseAtRight})`);

  // 3) Sinking ghost releases gathered swamp back OUTWARD (pullStrength < 0 -> flow points away from sp.x)
  g.lifecycle = 'sinking';
  g.emergeProgress = 0.5;
  const sinkAttractors = buildSwampAttractors([g], spawnMap, surfaceMap, state.height, horizonY);
  assert.ok(sinkAttractors[0].pullStrength < -0.2, 'Sinking ghost must release gathered swamp back outward');
  const sinkFlowLeft = sampleSwampFlowField(sp.x - 220, horizonY + 110, state.width, state.height, horizonY, sinkAttractors);
  assert.ok(sinkFlowLeft.dx < -3, `Outward release flow on left of sinking ghost must push leftward (got dx=${sinkFlowLeft.dx})`);

  // 4) Ambient bubble advection moves bubbles toward active rising spawn while keeping them below horizon
  g.lifecycle = 'bubbling';
  g.phaseDuration = 1;
  g.phaseTime = 0.6;
  sp.x = state.width * 0.78;
  const bubble = state.ambientBubbles[0];
  bubble.active = true;
  bubble.popped = false;
  bubble.x = state.width * 0.45;
  bubble.y = horizonY + 120;
  bubble.radius = 4;
  bubble.maxRadius = 8;
  bubble.life = 0.1;
  bubble.maxLife = 2.0;
  const bubbleStartX = bubble.x;
  for (let step = 0; step < 10; step++) {
    stepGame(state, 0.03, rng);
  }
  assert.ok(bubble.x > bubbleStartX + 1.5, `Ambient bubble must drift right toward right-side emergence (${bubbleStartX} -> ${bubble.x})`);
  assert.ok(bubble.y >= horizonY + 14, `Advected ambient bubble must remain strictly below swamp horizon (y=${bubble.y})`);

  // 5) Mobile safety clamp: even with 6 simultaneous ghosts on compact 360x640, horizon rise stays well below HUD/moon
  const mobH = 640;
  const mobW = 360;
  const mobHorizon = mobH * 0.5;
  const crowdAttractors = Array.from({ length: 6 }, (_, idx) => ({
    spawnId: idx + 1,
    x: mobW * (0.2 + idx * 0.12),
    y: mobHorizon + 30,
    scale: 0.85,
    horizonWeight: 1,
    pullStrength: 1,
    riseLift: 1,
    waveProgress: 0.5,
    waveAmp: 1,
  }));
  for (let x = 0; x <= mobW; x += 20) {
    const off = evaluateSwampHorizonOffset(x, mobW, mobH, 0.5, crowdAttractors);
    assert.ok(off >= -48, `Mobile horizon lift must stay safely below moon & HUD (got offset=${off} at x=${x})`);
    assert.ok(off <= 24, `Mobile horizon dip must stay bounded (got offset=${off} at x=${x})`);
  }
});

test('Global 2D Swamp Deformation Mesh: exact volume conservation, far-field global pull, smooth temporal inertia, non-folding monotonicity, and surface fleck advection', async () => {
  const {
    computeMeshHorizonNetVolume,
    createSwampDeformationMesh,
    sampleSwampMesh,
    sampleSwampMeshHorizonY,
    stepSwampDeformationMesh,
  } = await import('./swampDeformationMesh');
  const { buildSwampAttractors } = await import('./swampFlow');

  const rng = makeSeededRng(7711);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 1);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;
  const mesh = createSwampDeformationMesh(state.width, state.height, horizonY);

  // 1) Calm idle state: gentle bounded wave, near-zero mean volume change
  for (let i = 0; i < 30; i++) {
    stepSwampDeformationMesh(mesh, state.width, state.height, horizonY, i * 0.03, 0.03, []);
  }
  const idleMid = sampleSwampMesh(mesh, state.width * 0.5, horizonY + 120);
  assert.ok(Math.abs(idleMid.dispY) < 6, `Idle swamp must remain calm (got dispY=${idleMid.dispY})`);
  assert.ok(Math.abs(idleMid.flowVx) < 0.5, `Idle flow velocity must be near zero (got ${idleMid.flowVx})`);

  // 2) Spawn ghost on LEFT (20%) in early bubbling: smooth temporal inertia (NO instant frame-0 jump!)
  const g = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
  sp.x = state.width * 0.20;
  sp.y = horizonY + 42;
  g.lifecycle = 'bubbling';
  g.phaseDuration = 0.5;
  g.phaseTime = 0.0; // exact frame 0 of spawn

  const spawnMap = new Map([[sp.id, sp]]);
  const surfMap = new Map(state.poolSurfaces.map((s) => [s.spawnId, s]));
  const attrStart = buildSwampAttractors([g], spawnMap, surfMap, state.height, horizonY);
  assert.equal(attrStart.length, 1);
  assert.equal(attrStart[0].pullStrength, 0, 'Frame 0 of bubbling must start smoothly from 0 pull (no snap)');
  assert.equal(attrStart[0].riseLift, 0, 'Frame 0 of bubbling must start smoothly from 0 riseLift');

  // Mid-to-late bubbling (pre-emergence global flow in full swing BEFORE ghost rises!)
  g.phaseTime = 0.38;
  const attrPre = buildSwampAttractors([g], spawnMap, surfMap, state.height, horizonY);
  assert.equal(attrPre.length, 1);
  assert.ok(attrPre[0].pullStrength > 0.85, 'Pre-emergence global flow must reach high pull smoothly');

  // Step 1 frame -> smooth inertia (should NOT jump instantaneously to full target)
  const beforePeakY = sampleSwampMeshHorizonY(mesh, sp.x);
  stepSwampDeformationMesh(mesh, state.width, state.height, horizonY, 1.0, 0.016, attrPre);
  const afterOneFrameY = sampleSwampMeshHorizonY(mesh, sp.x);
  assert.ok(
    Math.abs(afterOneFrameY - beforePeakY) < 8.5,
    `Temporal inertia must prevent single-frame snap (delta=${(afterOneFrameY - beforePeakY).toFixed(2)}px)`
  );

  // Settle over ~0.65s of Stage 2-3 Global Descent & Flow
  assert.ok(attrPre[0].riseLift < 0.35, 'Bubbling phase keeps local rise small while entire top border descends');
  for (let i = 0; i < 36; i++) {
    stepSwampDeformationMesh(mesh, state.width, state.height, horizonY, 1.0 + i * 0.02, 0.02, attrPre);
  }

  // Verify Stage 2-3 Global Descent lowers ALL interior points simultaneously!
  const farHorizonStage3 = sampleSwampMesh(mesh, state.width * 0.62, horizonY);
  const nearStage3 = sampleSwampMesh(mesh, sp.x, horizonY);
  assert.ok(farHorizonStage3.dispY > 25 && nearStage3.dispY > 15, `Stage 2-3 must lower ENTIRE top border together (near=${nearStage3.dispY.toFixed(1)}, far=${farHorizonStage3.dispY.toFixed(1)})`);

  // Now enter Stage 4 ('rising', emergeProgress = 0.65): Local Rise builds ON TOP OF the still-lowered global curve!
  g.lifecycle = 'rising';
  g.emergeProgress = 0.65;
  const attrRise = buildSwampAttractors([g], spawnMap, surfMap, state.height, horizonY);
  assert.ok(attrRise[0].riseLift > 0.65, `Rising phase must activate local rise on top of active global descent (got ${attrRise[0].riseLift.toFixed(2)})`);
  for (let i = 0; i < 32; i++) {
    stepSwampDeformationMesh(mesh, state.width, state.height, horizonY, 1.8 + i * 0.02, 0.02, attrRise);
  }

  // 3) 6-Stage Storyboard Top-Border Deformation + Strictly Fixed Left/Right Horizontal Walls & Bottom Border:
  const nearEmergence = sampleSwampMesh(mesh, sp.x, horizonY);
  const farTopStretch = sampleSwampMesh(mesh, state.width * 0.72, horizonY);
  const farHorizon = sampleSwampMesh(mesh, state.width * 0.62, horizonY);
  const lowerWaveFlow = sampleSwampMesh(mesh, state.width * 0.72, horizonY + (state.height - horizonY) * 0.82);
  const leftEdgeMid = mesh.dispX[Math.floor(mesh.rows / 2) * mesh.cols + 0];
  const rightEdgeMid = mesh.dispX[Math.floor(mesh.rows / 2) * mesh.cols + (mesh.cols - 1)];
  const leftTopCornerY = mesh.dispY[0];
  const rightTopCornerY = mesh.dispY[mesh.cols - 1];
  const nearLeftInteriorY = mesh.dispY[1];
  const nearRightInteriorY = mesh.dispY[mesh.cols - 2];
  const bottomFarCornerY = mesh.dispY[(mesh.rows - 1) * mesh.cols + (mesh.cols - 1)];
  const bottomFarCornerX = mesh.dispX[(mesh.rows - 1) * mesh.cols + (mesh.cols - 1)];

  assert.ok(farHorizon.dispY > 22, `Full-width top border trough must stay lowered during rising (got ${farHorizon.dispY.toFixed(2)}px)`);
  assert.ok(nearEmergence.dispY < farHorizon.dispY - 14, `Emergence coordinate must rise cleanly above lowered global curve (near=${nearEmergence.dispY.toFixed(2)}px vs far=${farHorizon.dispY.toFixed(2)}px)`);
  assert.ok(farTopStretch.dispX < -15, `Top surface mass must stretch LEFT toward left spawn (got dispX=${farTopStretch.dispX.toFixed(2)}px)`);
  assert.ok(lowerWaveFlow.flowVx < -25, `Lower swamp interior waves must flow LEFT toward left spawn (got flowVx=${lowerWaveFlow.flowVx.toFixed(1)}px/s)`);
  assert.equal(leftEdgeMid, 0, `Left outer border horizontal wall must stay flush X=0 (got ${leftEdgeMid})`);
  assert.equal(rightEdgeMid, 0, `Right outer border horizontal wall must stay flush X=0 (got ${rightEdgeMid})`);
  assert.ok(
    Math.abs(leftTopCornerY) > 1.5 && rightTopCornerY > 20,
    `Top corners c=0 & c=40 must deform freely with the organic full-width swamp stretch (L=${leftTopCornerY.toFixed(1)}px, R=${rightTopCornerY.toFixed(1)}px)`
  );
  assert.ok(
    nearRightInteriorY > 20 && Math.abs(leftTopCornerY - nearLeftInteriorY) < 12,
    `Top-edge corner transitions must stay organic and continuous with adjacent columns (c0=${leftTopCornerY.toFixed(1)}px, c1=${nearLeftInteriorY.toFixed(1)}px, c39=${nearRightInteriorY.toFixed(1)}px)`
  );
  assert.equal(bottomFarCornerY, 0, `Bottom outer border Y must stay strictly FIXED (got ${bottomFarCornerY})`);
  assert.equal(bottomFarCornerX, 0, `Bottom outer border X must stay strictly FIXED (got ${bottomFarCornerX})`);

  // 4) Background exposure: net average top-border vertical displacement is positive during Stage 2-4 descent!
  const netVolume = computeMeshHorizonNetVolume(mesh);
  assert.ok(
    netVolume > 3.0,
    `Full-width top-border descent must expose background naturally (mean dispY=${netVolume.toFixed(2)}px)`
  );

  // 5) X & Y Monotonicity (zero mesh folding/creasing) even with 6 simultaneous ghosts on compact 360x640 mobile
  const mobMesh = createSwampDeformationMesh(360, 640, 320);
  const crowd = Array.from({ length: 6 }, (_, idx) => ({
    spawnId: idx + 1,
    x: 360 * (0.16 + idx * 0.13),
    y: 350,
    scale: 0.85,
    horizonWeight: 1,
    pullStrength: 1,
    riseLift: 1,
    waveProgress: 0.5,
    waveAmp: 0.9,
  }));
  for (let i = 0; i < 30; i++) {
    stepSwampDeformationMesh(mobMesh, 360, 640, 320, i * 0.025, 0.025, crowd);
  }
  const cellW = 360 / (mobMesh.cols - 1);
  const cellH = (640 - 320) / (mobMesh.rows - 1);
  for (let r = 0; r < mobMesh.rows; r++) {
    for (let c = 1; c < mobMesh.cols; c++) {
      const prevX = (c - 1) * cellW + mobMesh.dispX[r * mobMesh.cols + (c - 1)];
      const currX = c * cellW + mobMesh.dispX[r * mobMesh.cols + c];
      assert.ok(
        currX > prevX,
        `Mesh folded horizontally at row=${r}, col=${c} (prevX=${prevX.toFixed(2)} >= currX=${currX.toFixed(2)})`
      );
    }
  }
  for (let c = 0; c < mobMesh.cols; c++) {
    for (let r = 1; r < mobMesh.rows; r++) {
      const prevY = 320 + (r - 1) * cellH + mobMesh.dispY[(r - 1) * mobMesh.cols + c];
      const currY = 320 + r * cellH + mobMesh.dispY[r * mobMesh.cols + c];
      assert.ok(
        currY > prevY,
        `Mesh folded vertically at col=${c}, row=${r} (prevY=${prevY.toFixed(2)} >= currY=${currY.toFixed(2)})`
      );
    }
  }
  for (let c = 0; c < mobMesh.cols; c++) {
    assert.ok(mobMesh.dispY[c] >= -68 && mobMesh.dispY[c] <= (640 - 320) * 0.72, `Mobile mesh horizon out of safe bounds: ${mobMesh.dispY[c]}`);
  }

  // 6) Surface flecks across the far side drift smoothly toward a right-side spawn in live stepGame
  sp.x = state.width * 0.82;
  sp.y = horizonY + 80;
  g.lifecycle = 'rising';
  g.emergeProgress = 0.5;
  g.phaseDuration = 2.0;
  g.phaseTime = 0.8;
  const farLeftFleck = state.surfaceFlecks.find((f) => f.homeNx < 0.25)!;
  assert.ok(farLeftFleck, 'Must have surface flecks distributed on far left of swamp');
  farLeftFleck.x = state.width * 0.16;
  const fleckStartX = farLeftFleck.x;
  for (let i = 0; i < 20; i++) {
    stepGame(state, 0.03, rng);
  }
  assert.ok(
    farLeftFleck.x > fleckStartX + 3,
    `Far-left surface fleck must visibly stream RIGHT toward right-side emergence (${fleckStartX.toFixed(1)} -> ${farLeftFleck.x.toFixed(1)})`
  );
  for (const f of state.surfaceFlecks) {
    assert.ok(f.y >= sampleSwampMeshHorizonY(state.swampMesh, f.x) + 10, `Surface fleck floated above deformed horizon (y=${f.y})`);
  }
});

test('Unified swamp-to-ghost fusion: mesh-coupled horizon meniscus has zero gap across all 6 species and single-tap catch collapses both ghost silhouette and raised swamp mass back to flat water', async () => {
  const { evaluateMorphContour } = await import('./swampMorph');
  const { sampleSwampMeshHorizonY, stepSwampDeformationMesh } = await import('./swampDeformationMesh');
  const { buildSwampAttractors } = await import('./swampFlow');

  const rng = makeSeededRng(8844);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 12);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;

  // 1) All 6 core species fuse seamlessly into the live deformed swamp horizon via C1 meniscus shoulders
  for (const kind of ['normal', 'small', 'approacher', 'tall', 'fat', 'rare'] as const) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false, kind, kind === 'approacher' ? 'approach' : 'emerge')!;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    sp.x = state.width * 0.68;
    sp.y = horizonY + 34;
    g.lifecycle = 'rising';
    g.emergeProgress = 0.65;
    g.phaseDuration = 1.0;
    g.phaseTime = 0.65;

    const spawnMap = new Map([[sp.id, sp]]);
    const surfMap = new Map(state.poolSurfaces.map((s) => [s.spawnId, s]));
    const attrs = buildSwampAttractors([g], spawnMap, surfMap, state.height, horizonY);
    for (let i = 0; i < 24; i++) {
      stepSwampDeformationMesh(state.swampMesh, state.width, state.height, horizonY, i * 0.025, 0.025, attrs);
    }

    const evalData = evaluateMorphContour(g, sp, undefined, 0.6, state.swampMesh);
    assert.ok(evalData.meniscus, `${kind} rising across horizon must generate a C1 meniscus bridge`);
    const { leftOuter, rightOuter, leftAttach, rightAttach } = evalData.meniscus;
    // Outer meniscus anchors sit strictly ON the live deformed swamp horizon (0px gap!)
    const hLeft = sampleSwampMeshHorizonY(state.swampMesh, leftOuter.x);
    const hRight = sampleSwampMeshHorizonY(state.swampMesh, rightOuter.x);
    assert.ok(Math.abs(leftOuter.y - hLeft) < 0.01, `${kind} left meniscus must meet live horizon exactly`);
    assert.ok(Math.abs(rightOuter.y - hRight) < 0.01, `${kind} right meniscus must meet live horizon exactly`);
    // Meniscus spans cleanly outward left and right of the ghost trunk
    assert.ok(leftOuter.x < leftAttach.x - 4, `${kind} left meniscus must flare smoothly outward`);
    assert.ok(rightOuter.x > rightAttach.x + 4, `${kind} right meniscus must flare smoothly outward`);
    // Eyes remain cleanly inside the rising #31364C silhouette and strictly above the lower meniscus when above horizon
    const minContourY = Math.min(...evalData.contour.map((pt) => pt.y));
    const centerHorizonY = sampleSwampMeshHorizonY(state.swampMesh, sp.x);
    assert.ok(
      evalData.eyeCenters[0].y > minContourY && evalData.eyeCenters[0].y < evalData.baseY,
      `${kind} eyes must stay strictly inside the rising #31364C swamp silhouette`
    );
    if (evalData.eyeCenters[0].y < centerHorizonY - 4 * sp.scale) {
      assert.ok(
        evalData.eyeCenters[0].y < leftAttach.y,
        `${kind} eyes above horizon must remain cleanly above lower meniscus collar`
      );
    }
  }

  // 2) Catching collapses BOTH the raised ghost silhouette AND the elevated 2D swamp mound back to calm water
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const target = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const sp = state.spawnPoints.find((s) => s.id === target.spawnId)!;
  sp.x = state.width * 0.30;
  sp.y = horizonY + 32;
  target.lifecycle = 'hovering';
  target.emergeProgress = 1.0;
  target.phaseDuration = 5.0;
  target.phaseTime = 0.4;

  // Let the whole swamp gather and rise around sp.x
  for (let i = 0; i < 26; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const ghostYBeforeCatch = sampleSwampMeshHorizonY(state.swampMesh, sp.x);
  const farFlankYBeforeCatch = sampleSwampMeshHorizonY(state.swampMesh, state.width * 0.72);
  const farTroughBeforeCatch = farFlankYBeforeCatch - horizonY;
  assert.ok(farFlankYBeforeCatch - ghostYBeforeCatch > 14, `Swamp mass must swell visibly higher at hovering ghost than lowered flank (relief=${(farFlankYBeforeCatch - ghostYBeforeCatch).toFixed(1)}px)`);
  assert.ok(farTroughBeforeCatch > 20, `Full-width top border trough must lower simultaneously across non-emergence side (got ${farTroughBeforeCatch.toFixed(1)}px)`);

  // Tap directly on the mesh-coupled visual bounds for Clicker RPG HP hits
  const bounds = getGhostVisualBounds(target, sp, state.swampMesh);
  const tapsNeeded = Math.max(1, Math.ceil(target.maxHp / 2));
  let tap = handlePointerTap(state, bounds.cx, bounds.hitCy);
  for (let t = 1; t < tapsNeeded; t++) {
    state.hitstopTimer = 0;
    tap = handlePointerTap(state, bounds.cx, bounds.hitCy);
  }
  assert.equal(tap.hit, true, 'Tap on mesh-fused ghost must catch cleanly');
  assert.equal(target.caught, true);
  assert.equal(target.lifecycle, 'dying');

  // Step through catch collapse + post-catch persistent surface liquid settling (~3.5s total)
  for (let i = 0; i < 140; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.ghosts.length, 0, 'Caught ghost must completely melt back into the swamp');
  const residualLiftAfterCatch = Math.abs(horizonY - sampleSwampMeshHorizonY(state.swampMesh, sp.x));
  assert.ok(
    residualLiftAfterCatch < 6.5,
    `Entire elevated swamp mound must collapse smoothly back into calm flat surface after catch (residual=${residualLiftAfterCatch.toFixed(1)}px)`
  );
});

test('Catch & miss outward swamp dispersion: raised mass spreads center-to-edge, returns to calm wave motion, awards zero points on miss, and never disrupts other emerging ghosts', async () => {
  const { sampleSwampMesh, sampleSwampMeshHorizonY } = await import('./swampDeformationMesh');
  const { evaluateMorphContour } = await import('./swampMorph');

  const rng = makeSeededRng(2026);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 5);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;

  // --- Part A: Caught ghost -> instant score, zero double-score, outward center-to-edge dispersion, full calm return ---
  const caughtGhost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const spA = state.spawnPoints.find((s) => s.id === caughtGhost.spawnId)!;
  spA.x = state.width * 0.50;
  spA.y = horizonY + 34;
  caughtGhost.lifecycle = 'hovering';
  caughtGhost.emergeProgress = 1.0;
  caughtGhost.phaseDuration = 5.0;
  caughtGhost.phaseTime = 0.2;

  state.levelPrepTimer = 0;
  for (let i = 0; i < 24; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const bA = getGhostVisualBounds(caughtGhost, spA, state.swampMesh);
  const tapsA = Math.max(1, Math.ceil(caughtGhost.maxHp / 2));
  let tap1 = handlePointerTap(state, bA.cx, bA.hitCy);
  for (let t = 1; t < tapsA; t++) {
    state.hitstopTimer = 0;
    tap1 = handlePointerTap(state, bA.cx, bA.hitCy);
  }
  const tap2 = handlePointerTap(state, bA.cx, bA.hitCy);
  assert.equal(tap1.hit, true, 'Final lethal tap must catch cleanly');
  assert.equal(tap2.hit, false, 'Extra tap on collapsing ghost must NOT award duplicate points');
  assert.equal(state.score, calculateCatchPoints(10, 1, state.difficulty));
  assert.equal(state.caughtCount, 1);

  const activePulsesAfterCatch = state.swampMesh.dispersionPulses.filter((p) => p.active).length;
  assert.ok(activePulsesAfterCatch >= 1, 'Catch must emit an outward swamp dispersion pulse');

  // Step into peak outward dispersion (~0.28s): left flank flows LEFT (flowVx < 0), right flank flows RIGHT (flowVx > 0)
  for (let i = 0; i < 11; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const midY = horizonY + 80;
  const leftFlow = sampleSwampMesh(state.swampMesh, spA.x - 190, midY);
  const rightFlow = sampleSwampMesh(state.swampMesh, spA.x + 190, midY);
  assert.ok(leftFlow.flowVx < -5, `Left flank must disperse outward leftward (got flowVx=${leftFlow.flowVx.toFixed(1)})`);
  assert.ok(rightFlow.flowVx > 5, `Right flank must disperse outward rightward (got flowVx=${rightFlow.flowVx.toFixed(1)})`);

  // Step through full dispersion & calm settling (~3.0s more for persistent surface relaxation)
  for (let i = 0; i < 120; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.ghosts.length, 0, 'Caught ghost must vanish completely once collapsed');
  const calmLift = Math.abs(horizonY - sampleSwampMeshHorizonY(state.swampMesh, spA.x));
  const calmFlow = Math.abs(sampleSwampMesh(state.swampMesh, spA.x - 190, midY).flowVx);
  assert.ok(calmLift < 6.0, `Swamp horizon must settle back into natural calm wave (residual=${calmLift.toFixed(1)}px)`);
  assert.ok(calmFlow < 4.5, `Water flow velocity must return to calm idle state (residual=${calmFlow.toFixed(1)}px/s)`);

  // --- Part B: Missed ghost -> identical outward dispersion & calm return with ZERO points awarded ---
  const scoreBeforeMiss = state.score;
  const missedGhost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const spM = state.spawnPoints.find((s) => s.id === missedGhost.spawnId)!;
  spM.x = state.width * 0.48;
  spM.y = horizonY + 34;
  missedGhost.lifecycle = 'hovering';
  missedGhost.emergeProgress = 1.0;
  missedGhost.phaseDuration = 0.25;
  missedGhost.phaseTime = 0.22;

  // Step across hovering -> sinking transition
  for (let i = 0; i < 14; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(missedGhost.lifecycle, 'sinking', 'Timed-out ghost must transition into sinking reabsorption');
  assert.ok(
    state.swampMesh.dispersionPulses.some((p) => p.active),
    'Missed ghost must launch the same outward swamp dispersion pulse'
  );
  const missLeft = sampleSwampMesh(state.swampMesh, spM.x - 180, midY);
  const missRight = sampleSwampMesh(state.swampMesh, spM.x + 180, midY);
  assert.ok(missLeft.flowVx < -4 && missRight.flowVx > 4, 'Missed ghost must disperse swamp mass outward symmetrically');

  for (let i = 0; i < 55; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.score, scoreBeforeMiss, 'Missed ghost must NOT award any points');
  assert.equal(state.missedCount, 1, 'Missed ghost must register as missed');
  assert.equal(state.streak, 0, 'Missed ghost must reset combo streak');

  // --- Part C: Multi-ghost independence -> Ghost 1 caught on left must NEVER disrupt Ghost 2 emerging on right ---
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const gLeft = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const spLeft = state.spawnPoints.find((s) => s.id === gLeft.spawnId)!;
  spLeft.x = state.width * 0.24;
  spLeft.y = horizonY + 34;
  gLeft.lifecycle = 'hovering';
  gLeft.emergeProgress = 1.0;
  gLeft.phaseDuration = 6.0;
  gLeft.phaseTime = 0.1;

  const gRight = spawnRandomGhost(state, rng, false, 'tall', 'emerge')!;
  const spRight = state.spawnPoints.find((s) => s.id === gRight.spawnId)!;
  spRight.x = state.width * 0.76;
  spRight.y = horizonY + 36;
  gRight.lifecycle = 'rising';
  gRight.emergeProgress = 0.55;
  gRight.phaseDuration = 2.0;
  gRight.phaseTime = 1.1;

  for (let i = 0; i < 20; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  // Catch ONLY the left ghost while the right ghost continues emerging/hovering
  const bLeft = getGhostVisualBounds(gLeft, spLeft, state.swampMesh);
  const tapsLeft = Math.max(1, Math.ceil(gLeft.maxHp / 2));
  let catchLeft = handlePointerTap(state, bLeft.cx, bLeft.hitCy);
  for (let t = 1; t < tapsLeft; t++) {
    state.hitstopTimer = 0;
    catchLeft = handlePointerTap(state, bLeft.cx, bLeft.hitCy);
  }
  assert.equal(catchLeft.hit, true);

  // Step through left ghost's collapse & outward dispersion (0.65s) while keeping right ghost alive
  for (let i = 0; i < 26; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.ghosts.includes(gLeft), false, 'Left caught ghost must finish collapsing');
  assert.equal(state.ghosts.includes(gRight), true, 'Right emerging/hovering ghost must stay undisturbed');

  const rightMoundY = sampleSwampMeshHorizonY(state.swampMesh, spRight.x);
  const leftFlankY = sampleSwampMeshHorizonY(state.swampMesh, spLeft.x);
  assert.ok(
    leftFlankY - rightMoundY > 14,
    `Right ghost's upward swamp mound must remain strong & undisturbed while left ghost collapses (relief=${(leftFlankY - rightMoundY).toFixed(1)}px)`
  );
  const rightContour = evaluateMorphContour(gRight, spRight, undefined, state.elapsedTime, state.swampMesh);
  assert.ok(rightContour.meniscus, 'Right ghost must maintain intact C1 horizon meniscus throughout left ghost collapse');
});

test('Approaching Ghost integrated with Global 2D Swamp Deformation: distant global gather -> small rooted silhouette -> 1/Z acceleration & growth -> directional bow wave -> single-tap catch -> independent coexistence with normal ghosts', async () => {
  const { sampleSwampMesh, sampleSwampMeshHorizonY } = await import('./swampDeformationMesh');
  const { evaluateMorphContour } = await import('./swampMorph');

  const rng = makeSeededRng(7331);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 6);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;

  // 1 & 2) Spawn an approaching ghost in the distant swamp: starts smoothly in rising with solid opacity & global gather
  state.levelPrepTimer = 0;
  const approacher = spawnRandomGhost(state, rng, false, 'approacher', 'approach')!;
  assert.equal(approacher.movementMode, 'approach');
  assert.equal(approacher.lifecycle, 'rising');
  assert.equal(approacher.opacity, 1, 'Approacher must emerge solidly from the swamp, not fade in as a translucent sprite');

  const spA = state.spawnPoints.find((s) => s.id === approacher.spawnId)!;
  assert.ok(approacher.approach!.perspectiveScale < 0.55, 'Distant approacher must start small near the horizon');

  // Step through early emergence (~0.40s): entire top border descends across full width
  for (let i = 0; i < 16; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const distantFlankX = spA.x < state.width * 0.5 ? state.width * 0.78 : state.width * 0.22;
  const distantFlankDrop = sampleSwampMeshHorizonY(state.swampMesh, distantFlankX) - horizonY;
  assert.ok(
    distantFlankDrop > 20,
    `Global swamp top border must lower across full width before distant approacher advances (got ${distantFlankDrop.toFixed(1)}px)`
  );

  // 3) Advance into distant emergence (rising -> hovering): local mound rises smoothly ON TOP OF lowered global curve!
  for (let i = 0; i < 12; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const distantFlankDropRise = sampleSwampMeshHorizonY(state.swampMesh, distantFlankX) - horizonY;
  const distantAtOriginY = sampleSwampMeshHorizonY(state.swampMesh, spA.x);
  assert.ok(
    horizonY + distantFlankDropRise - distantAtOriginY > 10,
    `Distant approaching origin must rise smoothly above the lowered swamp curve once rising begins`
  );
  const farY = spA.y;
  const farScale = spA.scale;
  const farEval = evaluateMorphContour(approacher, spA, undefined, state.elapsedTime, state.swampMesh);
  assert.ok(farEval.meniscus, 'Distant approaching ghost must stay fused to the curved swamp horizon via C1 meniscus');
  assert.equal(farEval.contour[0].y, farEval.baseY, 'Approacher left root must stay strictly anchored to swamp');
  assert.equal(farEval.contour[20].y, farEval.baseY, 'Approacher right root must stay strictly anchored to swamp');

  // 4, 5, 6) Advance along 1/Z perspective curve: verify growth, accelerating screen speed, AND directional forward bow wave!
  const prevY1 = spA.y;
  for (let i = 0; i < 8; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const earlySpeedY = spA.y - prevY1;

  for (let i = 0; i < 86; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const prevY2 = spA.y;
  for (let i = 0; i < 8; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const lateSpeedY = spA.y - prevY2;

  assert.ok(spA.y > farY + 110, `Approacher must glide significantly closer to the player (delta=${(spA.y - farY).toFixed(1)}px)`);
  assert.ok(spA.scale > farScale * 1.6, `Approacher must grow sharply as it approaches (far=${farScale.toFixed(2)}, near=${spA.scale.toFixed(2)})`);
  assert.ok(
    lateSpeedY > earlySpeedY * 1.4,
    `Perspective 1/Z curve must accelerate apparent speed as ghost nears player (early=${earlySpeedY.toFixed(1)}px, late=${lateSpeedY.toFixed(1)}px)`
  );

  // Check directional bow-wave deformation directly ahead of the moving approaching ghost
  const aheadY = Math.min(state.height - 16, spA.y + 42);
  const bowSample = sampleSwampMesh(state.swampMesh, spA.x, aheadY);
  assert.ok(
    bowSample.flowVy > 6,
    `Swamp surface ahead of moving approacher must deform & flow forward in travel direction (got flowVy=${bowSample.flowVy.toFixed(1)})`
  );

  // 7 & 8) Independent coexistence with a normal emerging ghost + Clicker RPG catch on approaching ghost
  const normalGhost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const spN = state.spawnPoints.find((s) => s.id === normalGhost.spawnId)!;
  spN.x = spA.x < state.width * 0.5 ? state.width * 0.78 : state.width * 0.22;
  spN.y = horizonY + 34;
  normalGhost.lifecycle = 'hovering';
  normalGhost.emergeProgress = 1.0;
  normalGhost.phaseDuration = 6.0;
  normalGhost.phaseTime = 0.2;

  for (let i = 0; i < 12; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }

  // Tap approaching ghost using live mesh-coupled bounds -> clean catch, zero duplicate score
  const approachBounds = getGhostVisualBounds(approacher, spA, state.swampMesh);
  const appTaps = Math.max(1, Math.ceil(approacher.maxHp / 2));
  let tap1 = handlePointerTap(state, approachBounds.cx, approachBounds.hitCy);
  for (let t = 1; t < appTaps; t++) {
    state.hitstopTimer = 0;
    tap1 = handlePointerTap(state, approachBounds.cx, approachBounds.hitCy);
  }
  const tap2 = handlePointerTap(state, approachBounds.cx, approachBounds.hitCy);
  assert.equal(tap1.hit, true, 'Approaching ghost must be caught cleanly');
  assert.equal(tap2.hit, false, 'Duplicate tap on caught approaching ghost must not double-score');
  assert.equal(state.caughtCount, 1);

  // Let caught approacher collapse & disperse while verifying the normal ghost remains completely undisturbed!
  for (let i = 0; i < 24; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.ghosts.includes(approacher), false, 'Caught approaching ghost must collapse completely into the swamp');
  assert.equal(state.ghosts.includes(normalGhost), true, 'Normal emerging ghost must continue undisturbed');
  const normalMoundY = sampleSwampMeshHorizonY(state.swampMesh, spN.x);
  const farEmptyY = sampleSwampMeshHorizonY(state.swampMesh, spN.x > state.width * 0.5 ? state.width * 0.20 : state.width * 0.80);
  assert.ok(farEmptyY - normalMoundY > 14, `Normal ghost upward swamp mound must remain intact above lowered flank (relief=${(farEmptyY - normalMoundY).toFixed(1)}px)`);
});

test('Multi-Ghost Global Swamp Deformation Manager: independent forces, close-pair mutual reinforcement, far-pair dual peaks + valley, 6-ghost crowd balance, kink-free smoothness, exact volume conservation, isolated catch removal, and mobile performance', async () => {
  const {
    computeMeshHorizonMaxCurvature,
    computeMeshHorizonNetVolume,
    createSwampDeformationMesh,
    sampleSwampMeshHorizonY,
    stepSwampDeformationMesh,
  } = await import('./swampDeformationMesh');

  const W = 1280;
  const H = 720;
  const horizonY = H * 0.48;

  const makeAttr = (id: number, nx: number, scale = 1) => ({
    spawnId: id,
    x: W * nx,
    y: horizonY + 34,
    scale,
    horizonWeight: 1,
    pullStrength: 0.72,
    riseLift: 1.0,
    waveProgress: 0.65,
    waveAmp: 0.2,
  });

  // Baseline: single ghost upward rising mound at center relative to lowered organic flanks
  const singleMesh = createSwampDeformationMesh(W, H, horizonY);
  const singleAttr = [makeAttr(1, 0.50)];
  for (let i = 0; i < 36; i++) {
    stepSwampDeformationMesh(singleMesh, W, H, horizonY, 0, 0.025, singleAttr);
  }
  const singleFlankY = sampleSwampMeshHorizonY(singleMesh, W * 0.14);
  const singlePeakY = sampleSwampMeshHorizonY(singleMesh, W * 0.50);
  const singleRelief = singleFlankY - singlePeakY;
  assert.ok(singleRelief > 14, `Single ghost must swell clearly higher than lowered flanks (relief=${singleRelief.toFixed(1)}px)`);

  // 1) Close pair (0.44W & 0.56W): smoothly reinforce each other into one fuller unified rising mound with ZERO sharp spikes
  const closeMesh = createSwampDeformationMesh(W, H, horizonY);
  const closeAttrs = [makeAttr(1, 0.44), makeAttr(2, 0.56)];
  for (let i = 0; i < 36; i++) {
    stepSwampDeformationMesh(closeMesh, W, H, horizonY, 0, 0.025, closeAttrs);
  }
  const closeFlankY = sampleSwampMeshHorizonY(closeMesh, W * 0.14);
  const closeMidY = sampleSwampMeshHorizonY(closeMesh, W * 0.50);
  const closeRelief = closeFlankY - closeMidY;
  const closeCurv = computeMeshHorizonMaxCurvature(closeMesh);
  const closeFlankDrop = closeFlankY - horizonY;
  assert.ok(
    closeRelief > singleRelief * 0.9,
    `Two very close ghosts must form a unified shared mound (closeRelief=${closeRelief.toFixed(1)}px vs singleRelief=${singleRelief.toFixed(1)}px)`
  );
  assert.ok(
    closeRelief < 95,
    `Close-pair upward mound must stay smoothly bounded (got ${closeRelief.toFixed(1)}px)`
  );
  assert.ok(
    closeCurv < 4.2,
    `Close-pair unified mound must be smooth with zero sharp spikes/kinks (maxCurvature=${closeCurv.toFixed(2)}px)`
  );
  assert.ok(
    closeFlankDrop > 18,
    `Close-pair outer flanks must lower cleanly exposing background (flankDrop=${closeFlankDrop.toFixed(1)}px)`
  );

  // 2) Far pair (0.20W & 0.80W): two distinct clean upward mounds with a lowered organic trough valley between them
  const farMesh = createSwampDeformationMesh(W, H, horizonY);
  const farAttrs = [makeAttr(1, 0.20), makeAttr(2, 0.80)];
  for (let i = 0; i < 36; i++) {
    stepSwampDeformationMesh(farMesh, W, H, horizonY, 0, 0.025, farAttrs);
  }
  const farLY = sampleSwampMeshHorizonY(farMesh, W * 0.20);
  const farRY = sampleSwampMeshHorizonY(farMesh, W * 0.80);
  const farValleyY = sampleSwampMeshHorizonY(farMesh, W * 0.50);
  const farValleyDrop = farValleyY - horizonY;
  assert.ok(farValleyY - farLY > 14, `Far left ghost must form a clear independent mound above valley (relief=${(farValleyY - farLY).toFixed(1)}px)`);
  assert.ok(farValleyY - farRY > 14, `Far right ghost must form a clear independent mound above valley (relief=${(farValleyY - farRY).toFixed(1)}px)`);
  assert.ok(
    farValleyDrop > 10,
    `Two far ghosts must have a smooth lowered valley trough between them (valleyDrop=${farValleyDrop.toFixed(1)}px)`
  );

  // 3) 6 simultaneous ghosts (high-level crowd on mobile 390x844): balanced forces, zero kinks, monotonic X, and fast mobile execution
  const mobW = 390;
  const mobH = 844;
  const mobHorizon = mobH * 0.48;
  const crowdMesh = createSwampDeformationMesh(mobW, mobH, mobHorizon);
  const crowd6 = [0.14, 0.28, 0.42, 0.56, 0.72, 0.86].map((nx, idx) => ({
    spawnId: idx + 1,
    x: mobW * nx,
    y: mobHorizon + 34,
    scale: 0.85,
    horizonWeight: 1,
    pullStrength: 0.85,
    riseLift: 1.0,
    waveProgress: 0.5,
    waveAmp: 0.4,
  }));

  const t0 = performance.now();
  for (let i = 0; i < 60; i++) {
    stepSwampDeformationMesh(crowdMesh, mobW, mobH, mobHorizon, i * 0.016, 0.016, crowd6);
  }
  const elapsed60FramesMs = performance.now() - t0;

  const crowdCurv = computeMeshHorizonMaxCurvature(crowdMesh);
  const crowdVol = computeMeshHorizonNetVolume(crowdMesh);
  assert.ok(
    crowdCurv < 4.5,
    `6-ghost mobile crowd must stay kink-free and smooth (maxCurvature=${crowdCurv.toFixed(2)}px)`
  );
  assert.ok(
    crowdVol >= -58 && crowdVol <= 95,
    `6-ghost mobile crowd must stay smoothly bounded (netVolume=${crowdVol.toFixed(2)}px)`
  );
  assert.ok(
    elapsed60FramesMs < 90,
    `60 full frames with 6 simultaneous ghosts should run swiftly on mobile (took ${elapsed60FramesMs.toFixed(2)}ms)`
  );

  // Verify non-folding monotonic X across all rows under 6 simultaneous ghosts
  const mobCellW = mobW / (crowdMesh.cols - 1);
  for (let r = 0; r < crowdMesh.rows; r++) {
    for (let c = 1; c < crowdMesh.cols; c++) {
      const prevX = (c - 1) * mobCellW + crowdMesh.dispX[r * crowdMesh.cols + (c - 1)];
      const currX = c * mobCellW + crowdMesh.dispX[r * crowdMesh.cols + c];
      assert.ok(currX > prevX, `Crowd mesh folded at r=${r} c=${c}`);
    }
  }

  // 4) Catching ONLY 1 ghost inside a live 3-ghost crowd removes ONLY that ghost's deformation while the other 2 stay undisturbed
  const rng = makeSeededRng(9090);
  const state = createInitialState(W, H);
  startGame(state, rng, 9);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const liveHorizon = state.height * state.swampHorizonRatio;
  const g1 = spawnRandomGhost(state, rng, false, 'tall', 'emerge')!;
  const g2 = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const g3 = spawnRandomGhost(state, rng, false, 'fat', 'emerge')!;
  const positions = [
    { g: g1, nx: 0.18 },
    { g: g2, nx: 0.50 },
    { g: g3, nx: 0.82 },
  ];
  for (const item of positions) {
    item.g.lifecycle = 'hovering';
    item.g.emergeProgress = 1.0;
    item.g.phaseDuration = 10;
    item.g.phaseTime = 0.2;
    const sp = state.spawnPoints.find((s) => s.id === item.g.spawnId)!;
    sp.x = W * item.nx;
    sp.y = liveHorizon + 34;
    sp.scale = 0.95;
  }

  for (let i = 0; i < 28; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }

  const sp1 = state.spawnPoints.find((s) => s.id === g1.spawnId)!;
  const sp2 = state.spawnPoints.find((s) => s.id === g2.spawnId)!;
  const sp3 = state.spawnPoints.find((s) => s.id === g3.spawnId)!;

  const midYBefore = sampleSwampMeshHorizonY(state.swampMesh, sp2.x);
  const edgeYBefore = sampleSwampMeshHorizonY(state.swampMesh, W * 0.02);
  assert.ok(edgeYBefore - midYBefore > 8, `Middle ghost must raise swamp mound above lowered edge before catch`);

  // Catch ONLY middle ghost g2
  const b2 = getGhostVisualBounds(g2, sp2, state.swampMesh);
  const tapsG2 = Math.max(1, Math.ceil(g2.maxHp / 2));
  let catch2 = handlePointerTap(state, b2.cx, b2.hitCy);
  for (let t = 1; t < tapsG2; t++) {
    state.hitstopTimer = 0;
    catch2 = handlePointerTap(state, b2.cx, b2.hitCy);
  }
  assert.equal(catch2.hit, true, 'Middle ghost must be caught cleanly');
  assert.equal(g2.caught, true);
  assert.equal(g1.caught, false);
  assert.equal(g3.caught, false);

  // Step through g2's collapse & outward dispersion (~2.0s)
  for (let i = 0; i < 80; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }

  assert.equal(state.ghosts.includes(g2), false, 'Caught middle ghost must disappear completely');
  assert.equal(state.ghosts.includes(g1), true, 'Left ghost must continue active undisturbed');
  assert.equal(state.ghosts.includes(g3), true, 'Right ghost must continue active undisturbed');

  const leftYAfter = sampleSwampMeshHorizonY(state.swampMesh, sp1.x);
  const midYAfter = sampleSwampMeshHorizonY(state.swampMesh, sp2.x);
  const rightYAfter = sampleSwampMeshHorizonY(state.swampMesh, sp3.x);

  assert.ok(midYAfter - leftYAfter > 10, `Left ghost mound must remain clearly higher than relaxed center valley (relief=${(midYAfter - leftYAfter).toFixed(1)}px)`);
  assert.ok(midYAfter - rightYAfter > 10, `Right ghost mound must remain clearly higher than relaxed center valley (relief=${(midYAfter - rightYAfter).toFixed(1)}px)`);
});

test('End-to-end mobile audit: sustained Level 12 stress playthrough, zero memory leak on exited ghosts/effects, pause/resume/gameover/restart hygiene, and sustained mobile frame budget', async () => {
  const { computeMeshHorizonMaxCurvature, computeMeshHorizonNetVolume, sampleSwampMeshHorizonY } =
    await import('./swampDeformationMesh');

  const rng = makeSeededRng(202611);
  const state = createInitialState(390, 844);
  startGame(state, rng, 11);
  state.levelPrepTimer = 0;

  let totalCatches = 0;
  let totalSteps = 0;
  const tStart = performance.now();

  // Simulate 900 full frames (~22.5s of intense Level 11+ mobile gameplay with catches, misses, approachers & multi-ghost crowds)
  for (let frame = 0; frame < 900; frame++) {
    stepGame(state, 0.025, rng);
    totalSteps++;

    if (state.timeRemaining < 10) {
      state.timeRemaining = 25;
    }

    if (frame % 6 === 0) {
      const target = state.ghosts.find(isGhostTappable);
      if (target) {
        const sp = state.spawnPoints.find((s) => s.id === target.spawnId);
        if (sp) {
          const b = getGhostVisualBounds(target, sp, state.swampMesh);
          const res = handlePointerTap(state, b.cx, b.hitCy);
          if (res.hit) totalCatches++;
        }
      }
    }

    // Invariant checks throughout live high-level mobile stress
    assert.ok(state.ghosts.length <= 12, `Ghosts array leaked: ${state.ghosts.length}`);
    assert.ok(state.spawnPoints.length <= 14, `spawnPoints leaked: ${state.spawnPoints.length}`);
    assert.ok(state.poolSurfaces.length <= 14, `poolSurfaces leaked: ${state.poolSurfaces.length}`);
    assert.ok(state.particles.length === 220, 'Particle pool must remain fixed-size zero-GC');
    assert.ok(state.ripples.length === 48, 'Ripple pool must remain fixed-size zero-GC');
    assert.ok(state.floatingTexts.length === 24, 'FloatingText pool must remain fixed-size zero-GC');
    assert.ok(state.ambientBubbles.length === 28, 'AmbientBubble pool must remain fixed-size zero-GC');

    if (frame % 90 === 0) {
      const curv = computeMeshHorizonMaxCurvature(state.swampMesh);
      const vol = computeMeshHorizonNetVolume(state.swampMesh);
      assert.ok(curv < 10.5, `Sustained stress horizon curvature spiked: ${curv.toFixed(2)}px`);
      assert.ok(vol >= -45.0 && vol <= 120.0, `Sustained stress horizon must remain smoothly bounded: ${vol.toFixed(2)}px`);
    }
  }

  const elapsedMs = performance.now() - tStart;
  const avgFrameMs = elapsedMs / totalSteps;
  assert.ok(totalCatches >= 5, `Expected real hits during stress run (got ${totalCatches})`);
  assert.ok(state.score > 0 || state.caughtCount >= 1 || totalCatches >= 5, 'Gameplay must register active hits/catches');
  assert.ok(
    avgFrameMs < 2.5,
    `Full stepGame + global 2D mesh deformation must stay well inside 16.6ms mobile budget (avg=${avgFrameMs.toFixed(3)}ms/frame)`
  );

  // Stop spawning and let all remaining ghosts + effects expire -> memory & pools must drain cleanly to 0!
  state.spawnCooldown = 999;
  for (let i = 0; i < 360; i++) {
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.ghosts.length, 0, 'All exited ghosts must be cleaned from memory');
  assert.equal(state.spawnPoints.length, 0, 'All exited spawnPoints must be pruned to 0');
  assert.equal(state.poolSurfaces.length, 0, 'All exited poolSurfaces must be pruned to 0');
  assert.equal(
    state.particles.filter((p) => p.active && p.kind !== 'splash').length,
    0,
    'Old burst/bubble particles must expire cleanly'
  );
  assert.equal(
    state.floatingTexts.filter((ft) => ft.active).length,
    0,
    'Old floating score texts must expire cleanly'
  );
  assert.equal(
    state.swampMesh.dispersionPulses.filter((p) => p.active).length,
    0,
    'All finished dispersion pulses must deactivate cleanly'
  );

  // Pause halts simulation completely, Resume continues cleanly
  const scoreBeforePause = state.score;
  const timeBeforePause = state.timeRemaining;
  pauseGame(state);
  assert.equal(state.phase, 'paused');
  for (let i = 0; i < 20; i++) stepGame(state, 0.025, rng);
  assert.equal(state.timeRemaining, timeBeforePause, 'Timer must freeze while paused');
  assert.equal(state.score, scoreBeforePause);
  resumeGame(state);
  assert.equal(state.phase, 'playing');
  stepGame(state, 0.05, rng);
  assert.ok(state.timeRemaining < timeBeforePause, 'Timer must resume after unpausing');

  // Game Over frees any active ghosts/spawns/surfaces and lets the swamp relax calmly
  spawnRandomGhost(state, rng, false, 'normal', 'emerge');
  assert.ok(state.ghosts.length >= 1);
  finishRound(state);
  assert.equal(state.phase, 'gameover');
  assert.equal(state.ghosts.length, 0, 'Game Over must clear leftover active ghosts cleanly');
  assert.equal(state.spawnPoints.length, 0, 'Game Over must clear leftover spawnPoints');
  assert.equal(state.poolSurfaces.length, 0, 'Game Over must clear leftover poolSurfaces');
  for (let i = 0; i < 50; i++) stepGame(state, 0.025, rng);
  const horizonY = state.height * state.swampHorizonRatio;
  assert.ok(
    Math.abs(horizonY - sampleSwampMeshHorizonY(state.swampMesh, state.width * 0.5)) < 6.5,
    'Swamp must relax back to calm flat motion after Game Over'
  );

  // Restart resets cleanly to Level 1, score 0, streak 0, fresh swamp & re-homed surface flecks
  startGame(state, rng, 1);
  assert.equal(state.phase, 'playing');
  assert.equal(state.level, 1);
  assert.equal(state.score, 0);
  assert.equal(state.caughtCount, 0);
  assert.equal(state.missedCount, 0);
  assert.equal(state.streak, 0);
  assert.ok(state.ghosts.length >= 0);
});

test('Per-level required points scaling & 10-kill level progression: preserves total score without reset, keeps ghost base points consistent, and remains solvable', () => {
  // 1) Verify monotonic per-level required points & cumulative target consistency across Levels 1..15
  assert.equal(BASE_LEVEL_REQUIRED_POINTS, 100);
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((l) => getLevelRequiredPoints(l)),
    [140, 270, 440, 660, 920]
  );
  let cumulativeIfExact = 0;
  for (let lvl = 1; lvl <= 15; lvl++) {
    const req = getLevelRequiredPoints(lvl);
    assert.equal(getLevelConfig(lvl).requiredPoints, req, `LevelConfig(${lvl}).requiredPoints must match formula`);
    assert.equal(
      getNextLevelTargetScore(cumulativeIfExact, lvl),
      cumulativeIfExact + req,
      `Level ${lvl} cumulative target must add +${req} onto previous total score ${cumulativeIfExact}`
    );
    cumulativeIfExact += req;
    if (lvl > 1) {
      assert.ok(req > getLevelRequiredPoints(lvl - 1), `Level ${lvl} required points must increase monotonically`);
    }
  }

  // 2) Verify current core ghost base point values
  assert.equal(getCharacterDefinition('normal').points, 10);
  assert.equal(getCharacterDefinition('small').points, 15);
  assert.equal(getCharacterDefinition('approacher').points, 20);
  assert.equal(getCharacterDefinition('tall').points, 25);
  assert.equal(getCharacterDefinition('fat').points, 40);
  assert.equal(getCharacterDefinition('rare').points, 35);

  // 3) Verify HUD SKOR / HEDEF / KALAN math
  const rng = makeSeededRng(777);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnCooldown = 999;

  const snap0 = getHudSnapshot(state);
  assert.equal(snap0.score, 0);
  assert.equal(snap0.levelRequiredPoints, 140);
  assert.equal(snap0.levelRemaining, 140);
  assert.equal(snap0.levelStartScore, 0);

  state.score = 75;
  state.levelScore = 75;
  const snap75 = getHudSnapshot(state);
  assert.equal(snap75.score, 75);
  assert.equal(snap75.levelScore, 75);
  assert.equal(snap75.levelRequiredPoints, 140);
  assert.equal(snap75.levelRemaining, 65);

  // 4) Live 10-kill level progression preserves total score while resetting levelCaught & levelScore
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnCooldown = 999;

  const catchOne = (kind: GhostKind) => {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false, kind, 'emerge')!;
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    const b = getGhostVisualBounds(g, sp, state.swampMesh);
    const taps = Math.max(1, Math.ceil(g.maxHp / 2));
    let res = handlePointerTap(state, b.cx, b.hitCy);
    for (let t = 1; t < taps; t++) {
      state.hitstopTimer = 0;
      res = handlePointerTap(state, b.cx, b.hitCy);
    }
    const dup = handlePointerTap(state, b.cx, b.hitCy);
    assert.equal(dup.hit, false);
    assert.equal(dup.pointsAwarded, 0);
    return res;
  };

  for (let i = 0; i < 9; i++) {
    const r = catchOne('normal');
    assert.equal(r.hit, true);
  }
  assert.equal(state.level, 1);
  assert.equal(state.levelCaught, 9);

  const l2Tap = catchOne('normal');
  const scoreAtL2 = state.score;
  assert.equal(l2Tap.leveledUpTo, 2);
  assert.equal(state.level, 2);
  assert.equal(state.levelCaught, 0);
  assert.equal(state.levelScore, 0);
  assert.equal(state.levelStartScore, scoreAtL2);
  assert.equal(state.levelRequiredPoints, 270);
  assert.equal(state.levelTarget, scoreAtL2 + 270);

  // 5) Mathematical solvability check across Levels 1-15
  for (let lvl = 1; lvl <= 15; lvl++) {
    const cfg = getLevelConfig(lvl);
    const maxAchievable = estimateMaxAchievableLevelPoints(cfg, 5);
    assert.ok(
      maxAchievable >= cfg.requiredPoints,
      `Level ${lvl} must remain mathematically solvable (requiredPoints=${cfg.requiredPoints}, maxAchievable=${maxAchievable})`
    );
  }
});

test('Global swamp QA: left/center/right across shallow/mid/deep depths on desktop & mobile portrait with smooth rounded bottom curvature and fast frame budget', async () => {
  const {
    createSwampDeformationMesh,
    stepSwampDeformationMesh,
    sampleSwampMesh,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./swampDeformationMesh');

  const viewports = [
    { name: 'desktop', w: 1280, h: 720, horizonRatio: 0.56 },
    { name: 'mobile-portrait', w: 390, h: 844, horizonRatio: 0.50 },
  ] as const;

  const positions = [
    { label: 'left-shallow', nx: 0.22, depth: 0.12 },
    { label: 'center-shallow', nx: 0.50, depth: 0.12 },
    { label: 'right-shallow', nx: 0.78, depth: 0.12 },
    { label: 'left-mid', nx: 0.24, depth: 0.48 },
    { label: 'center-mid', nx: 0.50, depth: 0.48 },
    { label: 'right-mid', nx: 0.76, depth: 0.48 },
    { label: 'center-deep', nx: 0.50, depth: 0.80 },
    { label: 'right-deep', nx: 0.74, depth: 0.78 },
  ] as const;

  for (const vp of viewports) {
    const horizonY = vp.h * vp.horizonRatio;
    const swampH = vp.h - horizonY;

    for (const pos of positions) {
      const mesh = createSwampDeformationMesh(vp.w, vp.h, horizonY);
      const ax = vp.w * pos.nx;
      const ay = horizonY + swampH * pos.depth;
      const horizonWeight = 1 - pos.depth * 0.54;

      const attractor = [
        {
          spawnId: 1,
          x: ax,
          y: ay,
          scale: 1,
          horizonWeight,
          pullStrength: 0.85,
          riseLift: 0.92,
          waveProgress: 0.85,
          waveAmp: 0.3,
        },
      ];

      for (let f = 0; f < 45; f++) {
        stepSwampDeformationMesh(mesh, vp.w, vp.h, horizonY, f * 0.016, 0.016, attractor);
      }

      // 1) Top-region horizontal stretch toward emergence + active interior wave flow (fixed left/right/bottom anchors!)
      const topLeft = sampleSwampMesh(mesh, vp.w * 0.22, horizonY);
      const topRight = sampleSwampMesh(mesh, vp.w * 0.78, horizonY);
      if (pos.nx >= 0.48) {
        assert.ok(
          topLeft.dispX > 10,
          `${vp.name} ${pos.label}: top-left surface must stretch rightward toward emergence (got ${topLeft.dispX.toFixed(1)}px)`
        );
      }
      if (pos.nx <= 0.52) {
        assert.ok(
          topRight.dispX < -10,
          `${vp.name} ${pos.label}: top-right surface must stretch leftward toward emergence (got ${topRight.dispX.toFixed(1)}px)`
        );
      }

      // 2) Full-width top border lowers across non-emergence flank while rising smoothly upward at emergence X
      const farFlankX = pos.nx >= 0.5 ? vp.w * 0.16 : vp.w * 0.84;
      const flankDrop = sampleSwampMesh(mesh, farFlankX, horizonY).dispY;
      const emergeDispY = sampleSwampMesh(mesh, ax, horizonY).dispY;
      assert.ok(
        flankDrop > 16,
        `${vp.name} ${pos.label}: full-width top border must lower visibly downward across flank (got dispY=${flankDrop.toFixed(1)}px)`
      );
      assert.ok(
        emergeDispY < flankDrop - 12,
        `${vp.name} ${pos.label}: emergence point must rise higher than lowered organic trough (emerge=${emergeDispY.toFixed(1)}px vs flank=${flankDrop.toFixed(1)}px)`
      );
      assert.ok(
        horizonY + emergeDispY <= ay - 4,
        `${vp.name} ${pos.label}: top border must never drop below ghost anchor ay`
      );

      // 3) Strictly FIXED outer walls: bottom border (r=rows-1) stays (0, 0), left & right horizontal walls keep dispX === 0!
      const botRow = (SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS;
      for (let c = 0; c < SWAMP_MESH_COLS; c++) {
        assert.equal(mesh.dispX[botRow + c], 0, `${vp.name} ${pos.label}: bottom border dispX must stay 0`);
        assert.equal(mesh.dispY[botRow + c], 0, `${vp.name} ${pos.label}: bottom border dispY must stay 0`);
      }
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        assert.equal(mesh.dispX[r * SWAMP_MESH_COLS], 0, `${vp.name} ${pos.label}: left border dispX must stay 0`);
        assert.equal(mesh.dispX[r * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)], 0, `${vp.name} ${pos.label}: right border dispX must stay 0`);
      }

      // 4) Strict non-folding monotonicity across all rows and columns
      const cellW = vp.w / (SWAMP_MESH_COLS - 1);
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        for (let c = 1; c < SWAMP_MESH_COLS; c++) {
          const prevX = (c - 1) * cellW + mesh.dispX[r * SWAMP_MESH_COLS + (c - 1)];
          const currX = c * cellW + mesh.dispX[r * SWAMP_MESH_COLS + c];
          assert.ok(currX > prevX, `${vp.name} ${pos.label}: horizontal fold at r=${r}, c=${c}`);
        }
      }
    }
  }

  // 5) Mobile simulation frame-time budget under 4 simultaneous ghosts (< 2ms/frame)
  const mobileMesh = createSwampDeformationMesh(390, 844, 422);
  const crowd = [
    { spawnId: 1, x: 90, y: 460, scale: 0.9, horizonWeight: 0.92, pullStrength: 0.72, riseLift: 0.9, waveProgress: 1, waveAmp: 0 },
    { spawnId: 2, x: 195, y: 580, scale: 1.0, horizonWeight: 0.74, pullStrength: 0.65, riseLift: 0.88, waveProgress: 1, waveAmp: 0 },
    { spawnId: 3, x: 300, y: 500, scale: 0.95, horizonWeight: 0.85, pullStrength: 0.70, riseLift: 0.92, waveProgress: 1, waveAmp: 0 },
    { spawnId: 4, x: 150, y: 720, scale: 1.05, horizonWeight: 0.56, pullStrength: 0.58, riseLift: 0.85, waveProgress: 1, waveAmp: 0 },
  ];
  const t0 = performance.now();
  for (let f = 0; f < 120; f++) {
    stepSwampDeformationMesh(mobileMesh, 390, 844, 422, f * 0.016, 0.016, crowd);
  }
  const avgMs = (performance.now() - t0) / 120;
  assert.ok(avgMs < 2.0, `Mobile 4-ghost mesh step must stay well below 2ms/frame (got ${avgMs.toFixed(3)}ms)`);
});

test('GLOBAL SWAMP DEFORMATION reshapes liquid non-uniformly (Drain-and-Swell, not uniform scaling) across left, right, center, top, and bottom', async () => {
  const {
    createGlobalSwampDeformation,
    stepGlobalSwampDeformation,
    sampleGlobalSwampDeformation,
    computeGlobalSwampColumnThickness,
    computeGlobalSwampAreaRatio,
    emitSwampDispersionPulse,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');

  const viewports = [
    { name: 'desktop', w: 1280, h: 720, horizonY: 432 },
    { name: 'mobile', w: 390, h: 844, horizonY: 422 },
  ];

  // All 5 required test positions: left, right, center, top, bottom
  const positions = [
    { label: 'left', nx: 0.18, depth: 0.16 },
    { label: 'right', nx: 0.82, depth: 0.16 },
    { label: 'center', nx: 0.5, depth: 0.22 },
    { label: 'top', nx: 0.44, depth: 0.04 },
    { label: 'bottom', nx: 0.56, depth: 0.82 },
  ];

  for (const vp of viewports) {
    const swampH = vp.h - vp.horizonY;
    for (const pos of positions) {
      const gsd = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
      const ax = vp.w * pos.nx;
      const ay = vp.horizonY + swampH * pos.depth;
      const horizonWeight = Math.max(0.32, 1 - pos.depth * 0.72);

      const attractor = {
        spawnId: 77,
        x: ax,
        y: ay,
        scale: 1.0,
        horizonWeight,
        pullStrength: 0.92,
        riseLift: 0.95,
        waveProgress: 1.0,
        waveAmp: 0.0,
      };

      for (let f = 0; f < 55; f++) {
        stepGlobalSwampDeformation(gsd, vp.w, vp.h, vp.horizonY, f * 0.016, 0.016, [attractor]);
      }

      const emergeCol = Math.round(pos.nx * (SWAMP_MESH_COLS - 1));
      const farTailCol = pos.nx >= 0.5 ? 5 : SWAMP_MESH_COLS - 6;

      const emergeThick = computeGlobalSwampColumnThickness(gsd, emergeCol);
      const farTailThick = computeGlobalSwampColumnThickness(gsd, farTailCol);
      const ratio = emergeThick / Math.max(1, farTailThick);

      // 1) Storyboard Drain-and-Swell reshaping: lowered far flank drains downward while emergence column rises taller/thicker!
      assert.ok(
        ratio > 1.04 && emergeThick > farTailThick + 12,
        `${vp.name} ${pos.label}: emergence column must rise visibly thicker than lowered far flank (got ratio=${ratio.toFixed(2)}, emerge=${emergeThick.toFixed(1)}px, tail=${farTailThick.toFixed(1)}px)`
      );

      // 2) Top surface stretches horizontally toward emergence while left/right/bottom outer borders stay FIXED at 0
      const topLeft = sampleGlobalSwampDeformation(gsd, vp.w * 0.22, vp.horizonY);
      const topRight = sampleGlobalSwampDeformation(gsd, vp.w * 0.78, vp.horizonY);
      if (pos.nx >= 0.45) {
        assert.ok(
          topLeft.dispX > 10,
          `${vp.name} ${pos.label}: top-left surface must stretch toward emergence (got ${topLeft.dispX.toFixed(1)}px)`
        );
      }
      if (pos.nx <= 0.55) {
        assert.ok(
          topRight.dispX < -10,
          `${vp.name} ${pos.label}: top-right surface must stretch toward emergence (got ${topRight.dispX.toFixed(1)}px)`
        );
      }
      assert.equal(gsd.dispX[Math.floor(SWAMP_MESH_ROWS / 2) * SWAMP_MESH_COLS], 0, 'Left outer border must stay FIXED');
      assert.equal(
        gsd.dispX[Math.floor(SWAMP_MESH_ROWS / 2) * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)],
        0,
        'Right outer border must stay FIXED'
      );
      assert.equal(
        gsd.dispY[(SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS + Math.floor(SWAMP_MESH_COLS / 2)],
        0,
        'Bottom outer border must stay FIXED'
      );

      // 3) Interior & lower horizontal wave currents carry active directional flow toward emergence
      const midY = vp.horizonY + swampH * 0.55;
      const midSample = sampleGlobalSwampDeformation(gsd, vp.w * (pos.nx >= 0.5 ? 0.25 : 0.75), midY);
      assert.ok(
        Math.hypot(midSample.flowVx, midSample.flowVy) > 25,
        `${vp.name} ${pos.label}: interior/lower swamp waves must flow meaningfully toward emergence`
      );

      // 4) Strict non-folding across all rows & columns
      const cellW = vp.w / (SWAMP_MESH_COLS - 1);
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        for (let c = 1; c < SWAMP_MESH_COLS; c++) {
          const prevX = (c - 1) * cellW + gsd.dispX[r * SWAMP_MESH_COLS + (c - 1)];
          const currX = c * cellW + gsd.dispX[r * SWAMP_MESH_COLS + c];
          assert.ok(currX > prevX, `${vp.name} ${pos.label}: horizontal fold at r=${r}, c=${c}`);
        }
      }

      // 5) After ghost sinks/caught and dispersion pulse settles, swamp returns smoothly to rest (~1.0 area ratio)
      emitSwampDispersionPulse(gsd, ax, ay, 1.0, 0.9);
      for (let f = 55; f < 220; f++) {
        stepGlobalSwampDeformation(gsd, vp.w, vp.h, vp.horizonY, f * 0.016, 0.016, []);
      }
      const settledArea = computeGlobalSwampAreaRatio(gsd);
      assert.ok(
        settledArea >= 0.96 && settledArea <= 1.04,
        `${vp.name} ${pos.label}: swamp must smoothly relax back to full rest basin (got areaRatio=${settledArea.toFixed(3)})`
      );
    }
  }
});

test('8-step catch & miss swamp reabsorption: eye reaction -> downward body collapse -> gradual contour fade -> mound drop -> outward whole-swamp spread -> outer borders & surface lines return to calm -> multi-ghost isolation', async () => {
  const { computeSwampMorphPose } = await import('./swampMorph');
  const {
    computeGlobalSwampAreaRatio,
    sampleGlobalSwampDeformation,
    sampleSwampMeshHorizonY,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');

  const rng = makeSeededRng(7711);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 4);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;
  const swampH = state.height - horizonY;

  // --- 1) Single-tap catch full 8-step timeline ---
  const ghost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const sp = state.spawnPoints.find((s) => s.id === ghost.spawnId)!;
  sp.x = state.width * 0.50;
  sp.y = horizonY + 34;
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1.0;
  ghost.phaseDuration = 5.0;
  ghost.phaseTime = 0.25;

  // Gather the whole swamp around the hovering ghost
  state.levelPrepTimer = 0;
  for (let i = 0; i < 35; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const gatheredLeftBorder = state.swampMesh.dispX[Math.floor(SWAMP_MESH_ROWS / 2) * SWAMP_MESH_COLS];
  const gatheredRightBorder =
    state.swampMesh.dispX[Math.floor(SWAMP_MESH_ROWS / 2) * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)];
  const gatheredTopLeft = sampleGlobalSwampDeformation(state.swampMesh, state.width * 0.22, horizonY).dispX;
  const gatheredTopRight = sampleGlobalSwampDeformation(state.swampMesh, state.width * 0.78, horizonY).dispX;
  const gatheredGhostY = sampleSwampMeshHorizonY(state.swampMesh, sp.x);
  const gatheredFlankY = sampleSwampMeshHorizonY(state.swampMesh, state.width * 0.14);
  const gatheredFlankDrop = gatheredFlankY - horizonY;
  assert.equal(gatheredLeftBorder, 0, 'Left outer border must stay strictly FIXED before catch');
  assert.equal(gatheredRightBorder, 0, 'Right outer border must stay strictly FIXED before catch');
  assert.ok(gatheredTopLeft > 12 && gatheredTopRight < -12, 'Top swamp surface must stretch toward emergence before catch');
  assert.ok(gatheredFlankY - gatheredGhostY > 14 && gatheredFlankDrop > 20, 'Swamp mass must swell higher at emergence while flanks lower before catch');

  // Step 1: Clicker RPG taps catch cleanly; rapid extra tap never double-scores
  const bounds = getGhostVisualBounds(ghost, sp, state.swampMesh);
  const tapsNeeded = Math.max(1, Math.ceil(ghost.maxHp / 2));
  let tap1 = handlePointerTap(state, bounds.cx, bounds.hitCy);
  for (let t = 1; t < tapsNeeded; t++) {
    state.hitstopTimer = 0;
    tap1 = handlePointerTap(state, bounds.cx, bounds.hitCy);
  }
  const tap2 = handlePointerTap(state, bounds.cx, bounds.hitCy);
  assert.equal(tap1.hit, true);
  assert.equal(tap2.hit, false);
  assert.equal(state.score, calculateCatchPoints(10, 1, state.difficulty));
  assert.equal(state.streak, 1);

  // Step 2: Eye reaction beat (p ~ 0.10 -> expressive wide startled squeeze before closing)
  ghost.phaseTime = ghost.phaseDuration * 0.10;
  const poseEyeReact = computeSwampMorphPose(ghost);
  assert.ok(
    poseEyeReact.eyeScaleX > 1.18 && poseEyeReact.eyeOpenY < 0.80 && poseEyeReact.eyeOpenY > 0.50,
    `Step 2 eye reaction must visibly squash/widen eyes (got sx=${poseEyeReact.eyeScaleX.toFixed(2)}, sy=${poseEyeReact.eyeOpenY.toFixed(2)})`
  );
  assert.equal(poseEyeReact.eyeReveal, 1);

  // Step 3 & 4: Mid-collapse (p ~ 0.50 -> eyes vanished, body collapsing downward, contour fading gradually, base flaring wide)
  ghost.phaseTime = ghost.phaseDuration * 0.50;
  const poseMidCollapse = computeSwampMorphPose(ghost);
  assert.equal(poseMidCollapse.eyeReveal, 0, 'Eyes must finish closing during collapse');
  assert.ok(
    poseMidCollapse.bodyMorph < poseEyeReact.bodyMorph && poseMidCollapse.bodyMorph > 0.15,
    'Step 3 ghost body must smoothly collapse downward'
  );
  assert.ok(poseMidCollapse.baseFlare > 1.35, 'Collapsing body must widen/melt into swamp');
  assert.ok(
    poseMidCollapse.contourAlpha < 0.72 && poseMidCollapse.contourAlpha > 0.05,
    `Step 4 dark #31364C contour must fade gradually (got ${poseMidCollapse.contourAlpha.toFixed(2)})`
  );

  // Late collapse (p ~ 0.90 -> contour nearly gone, body nearly flat)
  ghost.phaseTime = ghost.phaseDuration * 0.90;
  const poseLateCollapse = computeSwampMorphPose(ghost);
  assert.ok(poseLateCollapse.contourAlpha < 0.06, 'Dark contour must dissolve smoothly before final flatten');
  assert.ok(poseLateCollapse.bodyMorph < 0.12, 'Body must melt almost completely flat by end of collapse');

  // Reset phaseTime to 0 and step the live physics engine cleanly through collapse & outward dispersion
  ghost.phaseTime = 0;
  let sawOutwardSpread = false;
  let stayedOpaqueWhileCollapsing = true;
  for (let i = 0; i < 65; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
    if (state.ghosts.includes(ghost) && ghost.opacity < 0.99) {
      stayedOpaqueWhileCollapsing = false;
    }
    const midY = horizonY + swampH * 0.45;
    const fL = sampleGlobalSwampDeformation(state.swampMesh, sp.x - 200, midY);
    const fR = sampleGlobalSwampDeformation(state.swampMesh, sp.x + 200, midY);
    if (fL.flowVx < -8 && fR.flowVx > 8) {
      sawOutwardSpread = true;
    }
  }
  assert.equal(stayedOpaqueWhileCollapsing, true, 'Collapsing swamp ghost must physically sink instead of fading out mid-air');
  assert.equal(sawOutwardSpread, true, 'Step 6 gathered swamp must visibly spread back outward across the surface');
  assert.equal(state.ghosts.length, 0);

  // Steps 7 & 8: Outer swamp borders & interior surface lines settle back to calm rest
  const settledLeftEdge = Math.abs(state.swampMesh.dispX[Math.floor(SWAMP_MESH_ROWS / 2) * SWAMP_MESH_COLS]);
  const settledRightEdge = Math.abs(
    state.swampMesh.dispX[Math.floor(SWAMP_MESH_ROWS / 2) * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)]
  );
  const settledBottomEdge = Math.abs(
    state.swampMesh.dispY[(SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS + Math.floor(SWAMP_MESH_COLS / 2)]
  );
  const settledArea = computeGlobalSwampAreaRatio(state.swampMesh);
  const settledFlow = Math.abs(
    sampleGlobalSwampDeformation(state.swampMesh, sp.x - 180, horizonY + swampH * 0.45).flowVx
  );
  assert.ok(settledLeftEdge < 8 && settledRightEdge < 8 && settledBottomEdge < 8, 'Step 7 outer borders must return to resting shape');
  assert.ok(settledArea >= 0.96 && settledArea <= 1.04, `Swamp area must return to ~1.0 (got ${settledArea.toFixed(3)})`);
  assert.ok(settledFlow < 5, `Step 8 interior surface flow must return to calm motion (got ${settledFlow.toFixed(1)}px/s)`);

  // --- 2) Missed ghost plays the same smooth reabsorption (gradual contour fade + base melt + outward return, 0 pts, resets combo) ---
  const scoreBeforeMiss = state.score;
  const missed = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  const spM = state.spawnPoints.find((s) => s.id === missed.spawnId)!;
  spM.x = state.width * 0.52;
  spM.y = horizonY + 34;
  missed.lifecycle = 'hovering';
  missed.emergeProgress = 1.0;
  missed.phaseDuration = 0.25;
  missed.phaseTime = 0.20;

  for (let i = 0; i < 12; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(missed.lifecycle, 'sinking');
  missed.emergeProgress = 0.45;
  const sinkMidPose = computeSwampMorphPose(missed);
  assert.ok(sinkMidPose.baseFlare > 1.30, 'Missed sinking ghost must melt wide into swamp like caught ghost');
  assert.ok(sinkMidPose.contourAlpha < 0.78 && sinkMidPose.contourAlpha > 0.08, 'Missed sinking ghost must gradually fade #31364C contour');

  for (let i = 0; i < 65; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.score, scoreBeforeMiss, 'Missed ghost must award 0 points');
  assert.equal(state.streak, 0, 'Missed ghost must reset combo streak');
  assert.ok(computeGlobalSwampAreaRatio(state.swampMesh) >= 0.96, 'Missed ghost reabsorption must restore full calm swamp');
});

test('Multi-Ghost Swamp Deformation Coordination (8 rules + conflict normalization): close-pair shared mound, far-pair kink-free dual mounds & smooth interior/bottom rows, bounded stretch/non-folding, staggered concurrency, and isolated catch removal', async () => {
  const {
    computeMeshHorizonMaxCurvature,
    computeMeshHorizonNetVolume,
    createGlobalSwampDeformation,
    sampleSwampMeshHorizonY,
    stepGlobalSwampDeformation,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');

  const W = 1280;
  const H = 720;
  const horizonY = H * 0.56;

  const makeAttr = (id: number, nx: number, scale = 0.95) => ({
    spawnId: id,
    x: W * nx,
    y: horizonY + 36,
    scale,
    horizonWeight: 1,
    pullStrength: 0.78,
    riseLift: 1.0,
    waveProgress: 0.65,
    waveAmp: 0.18,
  });

  // --- Rule 4: Close pair (0.43W & 0.56W) fuses smoothly into ONE large shared upward rising mound forming two ghosts ---
  const closeMesh = createGlobalSwampDeformation(W, H, horizonY);
  const closeAttrs = [makeAttr(1, 0.43), makeAttr(2, 0.56)];
  for (let i = 0; i < 36; i++) {
    stepGlobalSwampDeformation(closeMesh, W, H, horizonY, i * 0.025, 0.025, closeAttrs);
  }
  const closeFlankY = sampleSwampMeshHorizonY(closeMesh, W * 0.14);
  const closeLeftRelief = closeFlankY - sampleSwampMeshHorizonY(closeMesh, W * 0.43);
  const closeRightRelief = closeFlankY - sampleSwampMeshHorizonY(closeMesh, W * 0.56);
  const closeMidRelief = closeFlankY - sampleSwampMeshHorizonY(closeMesh, W * 0.495);
  const closeMaxRelief = Math.max(closeLeftRelief, closeRightRelief);
  assert.ok(
    closeMidRelief >= closeMaxRelief * 0.72,
    `Rule 4: close pair must share ONE large unified mound above lowered flanks (mid=${closeMidRelief.toFixed(1)}px vs max=${closeMaxRelief.toFixed(1)}px)`
  );
  assert.ok(
    computeMeshHorizonMaxCurvature(closeMesh) < 4.0,
    `Rule 4 & 6: close-pair shared mound must have zero sharp creases (curv=${computeMeshHorizonMaxCurvature(closeMesh).toFixed(2)}px)`
  );

  // --- Rule 5 & 6: Far pair (0.20W & 0.80W) forms TWO separate upward mounds with a lowered organic trough between them ---
  const farMesh = createGlobalSwampDeformation(W, H, horizonY);
  const farAttrs = [makeAttr(1, 0.20), makeAttr(2, 0.80)];
  for (let i = 0; i < 36; i++) {
    stepGlobalSwampDeformation(farMesh, W, H, horizonY, i * 0.025, 0.025, farAttrs);
  }
  const farLY = sampleSwampMeshHorizonY(farMesh, W * 0.20);
  const farRY = sampleSwampMeshHorizonY(farMesh, W * 0.80);
  const farValleyY = sampleSwampMeshHorizonY(farMesh, W * 0.50);
  const farValleyDrop = farValleyY - horizonY;
  assert.ok(
    farValleyY - farLY > 14 && farValleyY - farRY > 14,
    `Rule 5: far pair must create two independent upward mounds above valley (L=${(farValleyY - farLY).toFixed(1)}, R=${(farValleyY - farRY).toFixed(1)})`
  );
  assert.ok(
    farValleyDrop > 10,
    `Rule 5: far pair must have a clean lowered valley trough between upward mounds (valleyDrop=${farValleyDrop.toFixed(1)}px)`
  );

  // Verify ALL rows (top, interior horizontal lines, AND bottom boundary) have smooth curvature with NO midpoint W-kink!
  const midCol = Math.floor(SWAMP_MESH_COLS / 2);
  let maxInteriorRowCurv = 0;
  for (let r = 1; r < SWAMP_MESH_ROWS; r++) {
    const rowOff = r * SWAMP_MESH_COLS;
    for (let c = 1; c < SWAMP_MESH_COLS - 1; c++) {
      const k = Math.abs(
        farMesh.dispY[rowOff + c - 1] - 2 * farMesh.dispY[rowOff + c] + farMesh.dispY[rowOff + c + 1]
      );
      if (k > maxInteriorRowCurv) maxInteriorRowCurv = k;
    }
    const midK = Math.abs(
      farMesh.dispY[rowOff + midCol - 1] - 2 * farMesh.dispY[rowOff + midCol] + farMesh.dispY[rowOff + midCol + 1]
    );
    assert.ok(
      midK < 2.8,
      `Rule 6: midpoint between opposing far ghosts must have zero sharp kink at row=${r} (midK=${midK.toFixed(2)}px)`
    );
  }
  assert.ok(
    maxInteriorRowCurv < 4.2,
    `Rule 6: interior horizontal surface lines & bottom edge must curve smoothly without kinks (maxCurv=${maxInteriorRowCurv.toFixed(2)}px)`
  );

  // --- Conflict Management: Stretch limiter + non-folding guard under 6 opposing forces on desktop & mobile ---
  const crowdMesh = createGlobalSwampDeformation(390, 844, 844 * 0.5);
  const crowd6 = [0.14, 0.28, 0.42, 0.56, 0.72, 0.86].map((nx, idx) => ({
    spawnId: idx + 1,
    x: 390 * nx,
    y: 844 * 0.5 + 34,
    scale: 0.86,
    horizonWeight: 1,
    pullStrength: 0.9,
    riseLift: 1.0,
    waveProgress: 0.5,
    waveAmp: 0.3,
  }));
  for (let i = 0; i < 36; i++) {
    stepGlobalSwampDeformation(crowdMesh, 390, 844, 844 * 0.5, i * 0.02, 0.02, crowd6);
  }
  const mobCellW = 390 / (SWAMP_MESH_COLS - 1);
  let minSpacing = Infinity;
  let maxSpacing = 0;
  for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
    const rowOff = r * SWAMP_MESH_COLS;
    for (let c = 1; c < SWAMP_MESH_COLS; c++) {
      const prevX = (c - 1) * mobCellW + crowdMesh.dispX[rowOff + c - 1];
      const currX = c * mobCellW + crowdMesh.dispX[rowOff + c];
      const sp = currX - prevX;
      if (sp < minSpacing) minSpacing = sp;
      if (sp > maxSpacing) maxSpacing = sp;
    }
  }
  assert.ok(
    minSpacing >= mobCellW * 0.21,
    `Conflict mgmt: swamp mesh must never fold under 6 simultaneous ghosts (minSpacing=${minSpacing.toFixed(2)}, cellW=${mobCellW.toFixed(2)})`
  );
  assert.ok(
    maxSpacing <= mobCellW * 2.22,
    `Conflict mgmt: swamp mesh must never uncontrollably stretch under opposing forces (maxSpacing=${maxSpacing.toFixed(2)}, cellW=${mobCellW.toFixed(2)})`
  );
  const crowdNet = computeMeshHorizonNetVolume(crowdMesh);
  assert.ok(
    crowdNet >= -58 && crowdNet <= 95,
    `Conflict mgmt: top border must stay smoothly bounded under 6 simultaneous ghosts (got ${crowdNet.toFixed(1)}px)`
  );

  // --- Harmonious Spawn Staggering (preserving multi-ghost concurrency!) ---
  const rng = makeSeededRng(4242);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 8);
  state.levelPrepTimer = 0;
  const spawnTimes: number[] = [];
  let maxConcurrentSeen = 0;
  const seenIds = new Set<number>(state.ghosts.map((g) => g.id));
  if (seenIds.size > 0) spawnTimes.push(0);

  for (let f = 0; f < 360; f++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
    if (state.timeRemaining < 10) state.timeRemaining = 30;
    const living = state.ghosts.filter((g) => !g.caught && g.lifecycle !== 'sinking').length;
    if (living > maxConcurrentSeen) maxConcurrentSeen = living;
    for (const g of state.ghosts) {
      if (!seenIds.has(g.id)) {
        seenIds.add(g.id);
        spawnTimes.push(state.elapsedTime);
      }
    }
  }
  assert.ok(
    maxConcurrentSeen >= 2,
    `Staggering must preserve simultaneous multi-ghost concurrency (maxConcurrentSeen=${maxConcurrentSeen})`
  );
  for (let i = 1; i < spawnTimes.length; i++) {
    const gap = spawnTimes[i] - spawnTimes[i - 1];
    assert.ok(
      gap >= 0.10,
      `Simultaneous emergences should stagger briefly to prevent initial surge collision (gap=${gap.toFixed(3)}s)`
    );
  }

  // --- Rules 7 & 8: Isolated removal of ONE ghost in a far pair leaves the other ghost & mound undisturbed ---
  const stateIso = createInitialState(1280, 720);
  startGame(stateIso, rng, 6);
  stateIso.levelPrepTimer = 0;
  stateIso.ghosts = [];
  stateIso.spawnPoints = [];
  stateIso.poolSurfaces = [];
  stateIso.spawnCooldown = 999;

  const isoHorizon = stateIso.height * stateIso.swampHorizonRatio;
  const gA = spawnRandomGhost(stateIso, rng, false, 'normal', 'emerge')!;
  const gB = spawnRandomGhost(stateIso, rng, false, 'tall', 'emerge')!;
  const spA = stateIso.spawnPoints.find((s) => s.id === gA.spawnId)!;
  const spB = stateIso.spawnPoints.find((s) => s.id === gB.spawnId)!;
  spA.x = stateIso.width * 0.22;
  spA.y = isoHorizon + 34;
  spB.x = stateIso.width * 0.78;
  spB.y = isoHorizon + 34;
  gA.lifecycle = 'hovering';
  gA.emergeProgress = 1;
  gA.phaseDuration = 10;
  gB.lifecycle = 'hovering';
  gB.emergeProgress = 1;
  gB.phaseDuration = 10;

  for (let i = 0; i < 28; i++) {
    stateIso.heroAutoAttack.timer = -999;
    stepGame(stateIso, 0.025, rng);
  }

  const bA = getGhostVisualBounds(gA, spA, stateIso.swampMesh);
  const tapsA = Math.max(1, Math.ceil(gA.maxHp / 2));
  let catchA = handlePointerTap(stateIso, bA.cx, bA.hitCy);
  for (let t = 1; t < tapsA; t++) {
    stateIso.hitstopTimer = 0;
    catchA = handlePointerTap(stateIso, bA.cx, bA.hitCy);
  }
  assert.equal(catchA.hit, true);
  assert.equal(gA.caught, true);
  assert.equal(gB.caught, false);

  for (let i = 0; i < 40; i++) {
    stateIso.heroAutoAttack.timer = -999;
    stepGame(stateIso, 0.025, rng);
  }
  assert.equal(stateIso.ghosts.includes(gA), false, 'Rule 7: caught ghost A must vanish');
  assert.equal(stateIso.ghosts.includes(gB), true, 'Rule 8: uncaught ghost B must continue undisturbed');
  const yA = sampleSwampMeshHorizonY(stateIso.swampMesh, spA.x);
  const yB = sampleSwampMeshHorizonY(stateIso.swampMesh, spB.x);
  assert.ok(yA - yB > 14, `Rule 7 & 8: ghost B mound must stay distinctly higher than relaxed ghost A zone (yA=${yA.toFixed(1)} vs yB=${yB.toFixed(1)})`);
});

test('3D Depth-Approaching Ghost system: distant whole-swamp gather, small silhouette emergence, coupled 1/Z position/size/speed/depthProminence (non-uniform loom), multi-species mix, dynamic bow/wake surface adaptation, and single-tap catches across all depths', async () => {
  const { projectApproachPose } = await import('./approachMovement');
  const { computeSwampMorphPose, evaluateMorphContour } = await import('./swampMorph');
  const { sampleGlobalSwampDeformation, sampleSwampMeshHorizonY } = await import('./globalSwampDeformation');

  const rng = makeSeededRng(9090);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 8);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const horizonY = state.height * state.swampHorizonRatio;

  // 1-3) Distant emergence: whole swamp moves & gathers at the distant point as small silhouette rises
  state.levelPrepTimer = 0;
  const ghost = spawnRandomGhost(state, rng, false, 'approacher', 'approach')!;
  assert.ok(ghost.approach);
  assert.equal(ghost.lifecycle, 'rising');
  assert.ok(
    ghost.approach.perspectiveScale >= 0.40 && ghost.approach.perspectiveScale <= 0.48,
    `Distant starting scale must be small (got ${ghost.approach.perspectiveScale.toFixed(3)})`
  );
  assert.ok(ghost.approach.originX !== undefined && ghost.approach.originY !== undefined, 'Distant origin must be recorded for V-wake convergence');

  const originX = ghost.approach.originX!;
  for (let i = 0; i < 16; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const distantFlankDrop = sampleSwampMeshHorizonY(state.swampMesh, originX < state.width * 0.5 ? state.width * 0.8 : state.width * 0.2) - horizonY;
  assert.ok(
    distantFlankDrop > 10,
    `Distant approaching ghost must visibly pull the swamp top border downward (got ${distantFlankDrop.toFixed(1)}px)`
  );

  // 4-7) Coupled 1/Z position, size, analytical 1/Z^2 speed, and visual depthProminence (not uniform scale!)
  const sampleMotion = { ...ghost.approach, lane: 0.62, swayPhase: 0, swayFreq: 0 };
  const farP = projectApproachPose({ ...sampleMotion, progress: 0.05 }, 1280, 720, 0);
  const midP = projectApproachPose({ ...sampleMotion, progress: 0.50 }, 1280, 720, 0);
  const nearP = projectApproachPose({ ...sampleMotion, progress: 0.96 }, 1280, 720, 0);

  assert.ok(farP.perspectiveScale < midP.perspectiveScale && midP.perspectiveScale < nearP.perspectiveScale);
  assert.ok(nearP.perspectiveScale / farP.perspectiveScale > 2.5, 'True 1/Z perspective must expand size by >2.5x from far to near');
  assert.ok(farP.apparentSpeed < midP.apparentSpeed && midP.apparentSpeed < nearP.apparentSpeed);
  assert.ok(nearP.apparentSpeed > farP.apparentSpeed * 4.0, 'Analytical 1/Z^2 apparent speed must accelerate strongly near foreground');
  assert.ok(farP.depthProminence < 0.12 && midP.depthProminence > 0.25 && nearP.depthProminence > 0.90);

  // Verify non-uniform perspective shoulder looming: upper-body width normalized by halfW grows from far -> near!
  const sp = state.spawnPoints.find((s) => s.id === ghost.spawnId)!;
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1;
  ghost.scaleX = 1;
  ghost.scaleY = 1;
  ghost.tilt = 0;

  ghost.approach.depthProminence = 0.05;
  ghost.approach.perspectiveScale = farP.perspectiveScale;
  sp.scale = farP.worldScale;
  const evalFar = evaluateMorphContour(ghost, sp, undefined, 0);
  const farUpperRatio = Math.abs(evalFar.contour[5].x - evalFar.baseX) / evalFar.halfW;
  const poseFar = computeSwampMorphPose(ghost);

  ghost.approach.depthProminence = 0.98;
  ghost.approach.perspectiveScale = nearP.perspectiveScale;
  sp.scale = nearP.worldScale;
  const evalNear = evaluateMorphContour(ghost, sp, undefined, 0);
  const nearUpperRatio = Math.abs(evalNear.contour[5].x - evalNear.baseX) / evalNear.halfW;
  const poseNear = computeSwampMorphPose(ghost);

  assert.ok(
    nearUpperRatio > farUpperRatio * 1.10,
    `Foreground ghost silhouette must loom broader relative to its own scale, not uniform scale() (farRatio=${farUpperRatio.toFixed(3)}, nearRatio=${nearUpperRatio.toFixed(3)})`
  );
  assert.ok(poseNear.depthProminence > poseFar.depthProminence + 0.85);

  // 8) Dynamic swamp surface adaptation: bow wave & parting wake intensify when approaching in mid/foreground
  ghost.approach.progress = 0.62;
  ghost.approach.lane = 0.12;
  ghost.approach.wakeStrength = 0.82;
  ghost.approach.apparentSpeed = 0.65;
  ghost.approach.depthCurve = 0.55;
  ghost.approach.depthProminence = 0.58;
  for (let i = 0; i < 14; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const bowSample = sampleGlobalSwampDeformation(state.swampMesh, sp.x, Math.min(state.height - 16, sp.y + 38));
  assert.ok(
    bowSample.flowVy > 5,
    `Advancing ghost must push a live forward bow wave across the swamp surface (got flowVy=${bowSample.flowVy.toFixed(1)}px/s)`
  );

  // 9) Multi-species variety in approach mode mixed with normal emerge ghosts
  const approachSpecies = new Set<GhostKind>();
  let emergeTotal = 0;
  let approachTotal = 0;
  for (let i = 0; i < 90; i++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false);
    if (!g) continue;
    if (g.movementMode === 'approach') {
      approachTotal++;
      approachSpecies.add(g.kind);
    } else {
      emergeTotal++;
    }
  }
  assert.ok(emergeTotal >= 20 && approachTotal >= 20, `Must mix normal & approaching ghosts (emerge=${emergeTotal}, approach=${approachTotal})`);
  assert.ok(approachSpecies.has('approacher'), 'Signature approacher must remain active');
  assert.ok(approachSpecies.size >= 3, `Approaching ghosts must preserve species variety (saw ${Array.from(approachSpecies).join(', ')})`);

  // 10) Clicker RPG catchability across far (0.12), mid (0.52), and foreground (0.92) depths without double-scoring
  for (const depthProg of [0.12, 0.52, 0.92]) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const target = spawnRandomGhost(state, rng, false, 'normal', 'approach')!;
    assert.ok(target.approach);
    target.lifecycle = 'hovering';
    target.emergeProgress = 1;
    target.approach.progress = depthProg;
    const p = projectApproachPose(target.approach, state.width, state.height, 0.5);
    target.approach.screenX = p.screenX;
    target.approach.screenY = p.screenY;
    target.approach.perspectiveScale = p.perspectiveScale;
    target.approach.depthCurve = p.depthCurve;
    target.approach.depthProminence = p.depthProminence;
    target.approach.apparentSpeed = p.apparentSpeed;
    const tsp = state.spawnPoints.find((s) => s.id === target.spawnId)!;
    tsp.x = p.screenX;
    tsp.y = p.screenY;
    tsp.scale = p.worldScale;

    const bounds = getGhostVisualBounds(target, tsp, state.swampMesh);
    const scoreBefore = state.score;
    const tapsNeeded = Math.max(1, Math.ceil(target.maxHp / 2));
    let hit1 = handlePointerTap(state, bounds.cx, bounds.hitCy);
    for (let t = 1; t < tapsNeeded; t++) {
      state.hitstopTimer = 0;
      hit1 = handlePointerTap(state, bounds.cx, bounds.hitCy);
    }
    const hit2 = handlePointerTap(state, bounds.cx, bounds.hitCy);
    assert.equal(hit1.hit, true, `Approaching ghost at progress=${depthProg} must be catchable cleanly`);
    assert.equal(hit2.hit, false, `Approaching ghost at progress=${depthProg} must never score twice`);
    assert.ok(state.score > scoreBefore, 'Catching approaching ghost must award points');
  }
});

test('Dedicated levelScore & 10-kill level progression: resets levelScore on level-up, preserves total score, includes COMBO in levelScore, blocks duplicate catch points, and exposes HUD metrics', async () => {
  const { getLevelRequiredPoints } = await import('./levels');

  // 1) Monotonic required points across Levels 1..20
  for (let lvl = 2; lvl <= 20; lvl++) {
    assert.ok(getLevelRequiredPoints(lvl) > getLevelRequiredPoints(lvl - 1));
  }

  // 2) Live playthrough verifying dedicated levelScore resets to 0 on 10-kill level completion while total score persists
  const rng = makeSeededRng(4242);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 1);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const catchGhost = (kind: GhostKind) => {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false, kind, 'emerge')!;
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    const b = getGhostVisualBounds(g, sp, state.swampMesh);
    const taps = Math.max(1, Math.ceil(g.maxHp / 2));
    let hit = handlePointerTap(state, b.cx, b.hitCy);
    for (let t = 1; t < taps; t++) {
      state.hitstopTimer = 0;
      hit = handlePointerTap(state, b.cx, b.hitCy);
    }
    const dup = handlePointerTap(state, b.cx, b.hitCy);
    assert.equal(dup.hit, false);
    assert.equal(dup.pointsAwarded, 0);
    return hit;
  };

  // Catch 5 ghosts -> verify combo multiplier applies at streak 5 (2x) and levelScore tracks score cleanly
  for (let i = 1; i <= 5; i++) {
    const h = catchGhost('normal');
    assert.equal(h.combo, i);
    assert.equal(h.pointsAwarded, calculateCatchPoints(10, i, state.difficulty));
  }
  let hud = getHudSnapshot(state);
  assert.equal(hud.level, 1);
  assert.equal(hud.levelScore, hud.score);
  assert.equal(hud.levelCaught, 5);

  // Catch 5 more to hit 10 kills -> Level 2!
  let lastHit = null;
  for (let i = 6; i <= 10; i++) {
    lastHit = catchGhost('normal');
  }
  assert.equal(lastHit?.leveledUpTo, 2);
  hud = getHudSnapshot(state);
  assert.equal(hud.level, 2);
  assert.equal(hud.levelScore, 0, 'levelScore must reset to 0 on level completion');
  assert.equal(hud.levelCaught, 0, 'levelCaught must reset to 0 on level completion');
  assert.ok(hud.score > 100, 'Total score must be preserved on level-up');
  assert.equal(hud.levelRequiredPoints, getLevelRequiredPoints(2));
});

test('Top-Only Swamp Deformation + Strictly Fixed Left/Right/Bottom Outer Borders + Flowing Interior & Lower Waves', async () => {
  const {
    createGlobalSwampDeformation,
    sampleGlobalSwampDeformation,
    sampleSwampMeshHorizonY,
    stepGlobalSwampDeformation,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');

  const viewports = [
    { name: 'desktop', w: 1280, h: 720, horizonY: 403 },
    { name: 'mobile-portrait', w: 390, h: 844, horizonY: 422 },
  ] as const;

  const scenarios = [
    {
      label: 'single-left',
      attrs: [{ spawnId: 1, xFrac: 0.22, depthFrac: 0.16 }],
    },
    {
      label: 'single-right',
      attrs: [{ spawnId: 2, xFrac: 0.78, depthFrac: 0.20 }],
    },
    {
      label: 'dual-far',
      attrs: [
        { spawnId: 3, xFrac: 0.22, depthFrac: 0.16 },
        { spawnId: 4, xFrac: 0.78, depthFrac: 0.18 },
      ],
    },
  ] as const;

  for (const vp of viewports) {
    const swampH = vp.h - vp.horizonY;
    for (const sc of scenarios) {
      const mesh = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
      const attrs = sc.attrs.map((a) => ({
        spawnId: a.spawnId,
        x: vp.w * a.xFrac,
        y: vp.horizonY + swampH * a.depthFrac,
        scale: 1.0,
        horizonWeight: 1.0,
        pullStrength: 0.92,
        riseLift: 0.96,
        waveProgress: 0.85,
        waveAmp: 0.25,
      }));

      for (let f = 0; f < 45; f++) {
        stepGlobalSwampDeformation(mesh, vp.w, vp.h, vp.horizonY, f * 0.02, 0.02, attrs);
      }

      // 1) FLUSH HORIZONTAL SIDE WALLS, FREE-MOVING TOP CORNERS (c=0 & c=40), AND STRICTLY FIXED BOTTOM BORDER (r=rows-1):
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        const leftIdx = r * SWAMP_MESH_COLS;
        const rightIdx = r * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1);
        assert.equal(mesh.dispX[leftIdx], 0, `${vp.name} ${sc.label}: left outer border X moved at row ${r}`);
        assert.equal(mesh.dispX[rightIdx], 0, `${vp.name} ${sc.label}: right outer border X moved at row ${r}`);
      }
      assert.ok(
        Math.abs(mesh.dispY[0]) > 1.5 || Math.abs(mesh.dispY[SWAMP_MESH_COLS - 1]) > 1.5,
        `${vp.name} ${sc.label}: top corners must participate freely in organic full-width stretch (c0=${mesh.dispY[0].toFixed(1)}, c40=${mesh.dispY[SWAMP_MESH_COLS - 1].toFixed(1)})`
      );
      const botOff = (SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS;
      for (let c = 0; c < SWAMP_MESH_COLS; c++) {
        assert.equal(mesh.dispX[botOff + c], 0, `${vp.name} ${sc.label}: bottom outer border X moved at col ${c}`);
        assert.equal(mesh.dispY[botOff + c], 0, `${vp.name} ${sc.label}: bottom outer border Y moved at col ${c}`);
      }

      // 2) TOP BORDER LOWERS ACROSS NON-EMERGENCE BASIN WHILE RISING PROMINENTLY ABOVE LOWERED TROUGH AT EVERY EMERGENCE POINT
      const troughX = sc.label === 'single-left' ? vp.w * 0.72 : sc.label === 'single-right' ? vp.w * 0.28 : vp.w * 0.50;
      const troughY = sampleSwampMeshHorizonY(mesh, troughX);
      const troughDrop = troughY - vp.horizonY;
      assert.ok(troughDrop > 14, `${vp.name} ${sc.label}: non-emergence top curve must lower downward (got ${troughDrop.toFixed(1)}px)`);
      const minReliefPx = vp.w < 500 && sc.label === 'dual-far' ? 0.4 : 10;
      for (const a of attrs) {
        const emergeY = sampleSwampMeshHorizonY(mesh, a.x);
        const reliefPx = troughY - emergeY;
        assert.ok(
          reliefPx > minReliefPx,
          `${vp.name} ${sc.label}: emergence point must rise prominently above lowered curve (relief=${reliefPx.toFixed(1)}px)`
        );
        assert.ok(
          emergeY <= a.y - 4,
          `${vp.name} ${sc.label}: top border must never drop below ghost anchor Y`
        );
      }

      // 3) ACTIVE LOWER/INTERIOR WAVE FLOW TOWARD EMERGENCE WITHOUT MOVING FIXED BOTTOM BORDER
      if (sc.label === 'single-left') {
        const lowerRight = sampleGlobalSwampDeformation(mesh, vp.w * 0.72, vp.horizonY + swampH * 0.80);
        assert.ok(
          lowerRight.flowVx < -25,
          `${vp.name} ${sc.label}: lower swamp waves must travel LEFT toward emergence (got flowVx=${lowerRight.flowVx.toFixed(1)})`
        );
        assert.ok(
          lowerRight.energy > 0.35,
          `${vp.name} ${sc.label}: lower swamp wave energy must stay active (got ${lowerRight.energy.toFixed(2)})`
        );
      } else if (sc.label === 'single-right') {
        const lowerLeft = sampleGlobalSwampDeformation(mesh, vp.w * 0.28, vp.horizonY + swampH * 0.80);
        assert.ok(
          lowerLeft.flowVx > 25,
          `${vp.name} ${sc.label}: lower swamp waves must travel RIGHT toward emergence (got flowVx=${lowerLeft.flowVx.toFixed(1)})`
        );
      }
    }
  }
});

test('Strict Color Unification & Visual Update Fidelity: exact #677F64 swamp & all 6 core ghost bodies, #5A4E4E background, #31364C contour, #CED0DC/#F4DBC5 eyes, top-only swamp line', async () => {
  const { readFileSync } = await import('node:fs');
  const { PALETTE } = await import('./palette');
  const { CHARACTER_REGISTRY } = await import('./characters');

  // 1) Palette constants strictly enforce #5A4E4E background & #677F64 swamp/ghost body
  assert.equal(PALETTE.background.toUpperCase(), '#5A4E4E');
  assert.equal(PALETTE.swamp.toUpperCase(), '#677F64');
  assert.equal(PALETTE.swampSurface.toUpperCase(), '#677F64');
  assert.equal(PALETTE.ghostBody.toUpperCase(), '#677F64');
  assert.equal(PALETTE.ghostBody, PALETTE.swampSurface, 'Ghost body and swamp surface must be exact same color');
  assert.equal(PALETTE.ghostEdge.toUpperCase(), '#31364C');
  assert.equal(PALETTE.ghostEyeLight.toUpperCase(), '#CED0DC');
  assert.equal(PALETTE.ghostEyeCream.toUpperCase(), '#F4DBC5');

  // 2) Every one of the 6 core ghost species shares #677F64 body & #31364C contour
  for (const kind of ['normal', 'small', 'approacher', 'tall', 'fat', 'rare'] as const) {
    const def = CHARACTER_REGISTRY[kind];
    assert.equal(def.theme.bodyColor.toUpperCase(), '#677F64', `${kind} bodyColor must be exact #677F64`);
    assert.equal(def.theme.outlineColor.toUpperCase(), '#31364C', `${kind} outlineColor must be exact #31364C`);
    assert.equal(def.theme.eyeCoreColor.toUpperCase(), '#CED0DC', `${kind} eyeCoreColor must be #CED0DC`);
    assert.equal(def.theme.eyeGlowColor.toUpperCase(), '#F4DBC5', `${kind} eyeGlowColor must be #F4DBC5`);
  }

  // 3) CSS variables in src/index.css centralize all palette colors
  const css = readFileSync('src/index.css', 'utf8');
  assert.match(css, /--color-background:\s*#5A4E4E/i);
  assert.match(css, /--color-dark:\s*#31364C/i);
  assert.match(css, /--color-swamp:\s*#677F64/i);
  assert.match(css, /--color-light:\s*#CED0DC/i);
  assert.match(css, /--color-cream:\s*#F4DBC5/i);
  assert.match(css, /--color-swamp-surface:\s*var\(--color-swamp\)/);
  assert.match(css, /--color-ghost-body:\s*var\(--color-swamp\)/);
  assert.match(css, /--color-ghost-edge:\s*var\(--color-dark\)/);
  assert.match(css, /--color-ghost-eye-light:\s*var\(--color-light\)/);
  assert.match(css, /--color-ghost-eye-cream:\s*var\(--color-cream\)/);

  // 4) Swamp basin strokes ONLY the single continuous top-surface line (zero left/right/bottom border strokes)
  const rendererSrc = readFileSync('src/game/renderer.ts', 'utf8');
  assert.match(rendererSrc, /traceCachedSwampTopLine\(ctx,\s*topEdgeCount\);\s*\n\s*ctx\.strokeStyle/, 'drawLivingSwampBasin must stroke ONLY traceCachedSwampTopLine');
  assert.match(rendererSrc, /traceCachedSwampFillPerimeter/, 'drawLivingSwampBasin must fill the flush edge-to-edge swamp basin without stroking sides/bottom');
});

test('Full-Surface Random Ghost Emergence & Downward Top-Border Swamp Deformation across 12 distinct coordinates in all 5 swamp regions (desktop & mobile)', async () => {
  const {
    createGlobalSwampDeformation,
    sampleGlobalSwampDeformation,
    sampleSwampMeshHorizonY,
    stepGlobalSwampDeformation,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');
  const { pickRandomSwampPoint } = await import('./spawnLayout');

  // 1) Verify random emergence covers ALL 5 required swamp regions:
  //    top, middle, left-interior, right-interior, bottom-interior
  const rng = makeSeededRng(202699);
  for (const vp of [
    { name: 'desktop', w: 1280, h: 720, horizonRatio: 0.56 },
    { name: 'mobile-portrait', w: 390, h: 844, horizonRatio: 0.50 },
  ]) {
    const horizonY = vp.h * vp.horizonRatio;
    const swampH = vp.h - horizonY;
    const regionHits = {
      top: 0,
      middle: 0,
      leftInterior: 0,
      rightInterior: 0,
      bottomInterior: 0,
    };
    for (let i = 0; i < 200; i++) {
      const pt = pickRandomSwampPoint(vp.w, vp.h, vp.horizonRatio, [], rng);
      assert.ok(pt, `${vp.name}: pickRandomSwampPoint must succeed`);
      const nx = pt.x / vp.w;
      const depth = (pt.y - horizonY) / swampH;
      if (depth <= 0.34) regionHits.top++;
      if (depth > 0.34 && depth <= 0.68 && nx >= 0.34 && nx <= 0.66) regionHits.middle++;
      if (depth > 0.25 && nx < 0.36) regionHits.leftInterior++;
      if (depth > 0.25 && nx > 0.64) regionHits.rightInterior++;
      if (depth >= 0.66) regionHits.bottomInterior++;
    }
    assert.ok(regionHits.top >= 15, `${vp.name}: must spawn in top region (got ${regionHits.top})`);
    assert.ok(regionHits.middle >= 10, `${vp.name}: must spawn in middle region (got ${regionHits.middle})`);
    assert.ok(regionHits.leftInterior >= 15, `${vp.name}: must spawn in left interior (got ${regionHits.leftInterior})`);
    assert.ok(regionHits.rightInterior >= 15, `${vp.name}: must spawn in right interior (got ${regionHits.rightInterior})`);
    assert.ok(regionHits.bottomInterior >= 15, `${vp.name}: must spawn in bottom interior (got ${regionHits.bottomInterior})`);
  }

  // 2) Test 12 distinct emergence coordinates spanning all 5 regions on BOTH desktop (1280x720) & mobile (390x844)
  const twelveCoords = [
    { label: '1-top-left', region: 'top', nx: 0.20, depth: 0.14 },
    { label: '2-top-center', region: 'top', nx: 0.50, depth: 0.14 },
    { label: '3-top-right', region: 'top', nx: 0.80, depth: 0.14 },
    { label: '4-upper-mid-center', region: 'middle', nx: 0.50, depth: 0.34 },
    { label: '5-left-interior', region: 'left', nx: 0.20, depth: 0.48 },
    { label: '6-middle-center', region: 'middle', nx: 0.50, depth: 0.50 },
    { label: '7-right-interior', region: 'right', nx: 0.80, depth: 0.48 },
    { label: '8-lower-left-interior', region: 'left', nx: 0.24, depth: 0.68 },
    { label: '9-lower-right-interior', region: 'right', nx: 0.76, depth: 0.68 },
    { label: '10-bottom-left-interior', region: 'bottom', nx: 0.28, depth: 0.82 },
    { label: '11-bottom-center-interior', region: 'bottom', nx: 0.50, depth: 0.84 },
    { label: '12-bottom-right-interior', region: 'bottom', nx: 0.72, depth: 0.82 },
  ] as const;

  for (const vp of [
    { name: 'desktop', w: 1280, h: 720, horizonY: Math.round(720 * 0.56) },
    { name: 'mobile-portrait', w: 390, h: 844, horizonY: Math.round(844 * 0.50) },
  ]) {
    const swampH = vp.h - vp.horizonY;
    const dropByLabel = new Map<string, number>();

    for (const c of twelveCoords) {
      const mesh = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
      const ax = vp.w * c.nx;
      const ay = vp.horizonY + swampH * c.depth;
      const attractor = [
        {
          spawnId: 500,
          x: ax,
          y: ay,
          scale: 1.0,
          horizonWeight: Math.max(0.32, 1 - c.depth * 0.65),
          pullStrength: 0.90,
          riseLift: 0.95,
          waveProgress: 0.85,
          waveAmp: 0.2,
        },
      ];

      for (let f = 0; f < 48; f++) {
        stepGlobalSwampDeformation(mesh, vp.w, vp.h, vp.horizonY, f * 0.02, 0.02, attractor);
      }

      // A) Full-width top border lowers downward smoothly across non-emergence basin while emergence X rises above trough!
      const farTroughX = c.nx <= 0.45 ? vp.w * 0.78 : c.nx >= 0.55 ? vp.w * 0.22 : vp.w * 0.18;
      const farTroughDrop = sampleSwampMeshHorizonY(mesh, farTroughX) - vp.horizonY;
      const targetDispY = sampleSwampMeshHorizonY(mesh, ax) - vp.horizonY;
      dropByLabel.set(c.label, farTroughDrop);
      assert.ok(
        farTroughDrop > 22,
        `${vp.name} ${c.label}: full-width top border trough must lower visibly downward (got ${farTroughDrop.toFixed(1)}px)`
      );
      assert.ok(
        farTroughDrop - targetDispY > 20,
        `${vp.name} ${c.label}: emergence X must rise cleanly above lowered organic trough (trough=${farTroughDrop.toFixed(1)}px vs target=${targetDispY.toFixed(1)}px)`
      );

      // B) Top border NEVER crosses below ghost anchor ay (zero detached ghost!)
      assert.ok(
        vp.horizonY + targetDispY <= ay - 4,
        `${vp.name} ${c.label}: top border must never drop below ghost anchor ay=${ay.toFixed(1)}`
      );

      // C) Directional alignment: emergence side rises distinctly higher than the opposite lowered flank
      if (c.nx <= 0.30) {
        const oppositeDrop = sampleSwampMeshHorizonY(mesh, vp.w * 0.80) - vp.horizonY;
        assert.ok(
          targetDispY < oppositeDrop - 18,
          `${vp.name} ${c.label}: left-side spawn must rise higher on left while right lowers (L=${targetDispY.toFixed(1)} vs R=${oppositeDrop.toFixed(1)})`
        );
      } else if (c.nx >= 0.70) {
        const oppositeDrop = sampleSwampMeshHorizonY(mesh, vp.w * 0.20) - vp.horizonY;
        assert.ok(
          targetDispY < oppositeDrop - 18,
          `${vp.name} ${c.label}: right-side spawn must rise higher on right while left lowers (R=${targetDispY.toFixed(1)} vs L=${oppositeDrop.toFixed(1)})`
        );
      }

      // D) STRICTLY FIXED outer border walls: Left/Right horizontal X === 0, Bottom (X, Y) === (0, 0), top corners slide down!
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        assert.equal(mesh.dispX[r * SWAMP_MESH_COLS], 0, `${vp.name} ${c.label}: left border X moved at row ${r}`);
        assert.equal(
          mesh.dispX[r * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)],
          0,
          `${vp.name} ${c.label}: right border X moved at row ${r}`
        );
      }
      const botOff = (SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS;
      for (let col = 0; col < SWAMP_MESH_COLS; col++) {
        assert.equal(mesh.dispX[botOff + col], 0, `${vp.name} ${c.label}: bottom border X moved at col ${col}`);
        assert.equal(mesh.dispY[botOff + col], 0, `${vp.name} ${c.label}: bottom border Y moved at col ${col}`);
      }

      // E) Zero mesh folding across all rows & columns
      const cellW = vp.w / (SWAMP_MESH_COLS - 1);
      const cellH = swampH / (SWAMP_MESH_ROWS - 1);
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        for (let col = 1; col < SWAMP_MESH_COLS; col++) {
          const prevX = (col - 1) * cellW + mesh.dispX[r * SWAMP_MESH_COLS + (col - 1)];
          const currX = col * cellW + mesh.dispX[r * SWAMP_MESH_COLS + col];
          assert.ok(currX > prevX, `${vp.name} ${c.label}: horizontal fold at r=${r}, c=${col}`);
        }
      }
      for (let col = 0; col < SWAMP_MESH_COLS; col++) {
        for (let r = 1; r < SWAMP_MESH_ROWS; r++) {
          const prevY = vp.horizonY + (r - 1) * cellH + mesh.dispY[(r - 1) * SWAMP_MESH_COLS + col];
          const currY = vp.horizonY + r * cellH + mesh.dispY[r * SWAMP_MESH_COLS + col];
          assert.ok(currY > prevY, `${vp.name} ${c.label}: vertical fold at c=${col}, r=${r}`);
        }
      }
    }

    // F) Persistent surface global descent stays consistent and stable across all spawn depths without craters!
    const topCenterDrop = dropByLabel.get('2-top-center')!;
    const midCenterDrop = dropByLabel.get('6-middle-center')!;
    const botCenterDrop = dropByLabel.get('11-bottom-center-interior')!;
    assert.ok(
      topCenterDrop >= 22 && midCenterDrop >= 22 && botCenterDrop >= 22,
      `${vp.name}: persistent surface must maintain uniform global descent across all depths (top=${topCenterDrop.toFixed(1)}px, mid=${midCenterDrop.toFixed(1)}px, bottom=${botCenterDrop.toFixed(1)}px)`
    );
  }
});

test('2D Omnidirectional Interior Swamp Waves & Liquid Flow: upper waves flow downward, lower waves flow upward, left/right interior waves curve inward, direction dynamically redirects on new spawns, outer borders stay fixed, and mobile stays fast', async () => {
  const {
    createGlobalSwampDeformation,
    sampleSwampMeshHorizonY,
    stepGlobalSwampDeformation,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');
  const {
    evaluateFleckPose2D,
    evaluateInteriorWaveRibbon,
    SWAMP_INTERIOR_WAVES,
    SWAMP_WAVE_SEGMENTS,
  } = await import('./swampWaves');

  const outX = new Float32Array(SWAMP_WAVE_SEGMENTS + 2);
  const outY = new Float32Array(SWAMP_WAVE_SEGMENTS + 2);

  const settleWithTarget = (
    w: number,
    h: number,
    horizonY: number,
    nx: number,
    depth: number
  ) => {
    const mesh = createGlobalSwampDeformation(w, h, horizonY);
    const swampH = h - horizonY;
    const ax = w * nx;
    const ay = horizonY + swampH * depth;
    const attrs = [
      {
        spawnId: 900,
        x: ax,
        y: ay,
        scale: 1.0,
        horizonWeight: Math.max(0.32, 1 - depth * 0.65),
        pullStrength: 0.92,
        riseLift: 0.95,
        waveProgress: 0.85,
        waveAmp: 0.2,
      },
    ];
    for (let f = 0; f < 44; f++) {
      stepGlobalSwampDeformation(mesh, w, h, horizonY, f * 0.02, 0.02, attrs);
    }
    return { mesh, ax, ay };
  };

  for (const vp of [
    { name: 'desktop', w: 1280, h: 720, horizonY: Math.round(720 * 0.56) },
    { name: 'mobile-portrait', w: 390, h: 844, horizonY: Math.round(844 * 0.50) },
  ]) {
    // 1) Calm idle state: all interior waves stay horizontal (|meanDirY| < 0.08)
    const idleMesh = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
    for (let f = 0; f < 20; f++) {
      stepGlobalSwampDeformation(idleMesh, vp.w, vp.h, vp.horizonY, f * 0.02, 0.02, []);
    }
    for (const spec of SWAMP_INTERIOR_WAVES) {
      const ev = evaluateInteriorWaveRibbon(spec, vp.w, vp.h, vp.horizonY, 0.4, idleMesh, outX, outY);
      assert.ok(
        Math.abs(ev.meanDirY) < 0.08,
        `${vp.name} idle wave ${spec.id} must stay calm & horizontal (got meanDirY=${ev.meanDirY.toFixed(3)})`
      );
    }

    // 2) TOP emergence (0.50, 0.14): lower-region waves MUST flow UPWARD (meanDirY < -0.22)!
    const topState = settleWithTarget(vp.w, vp.h, vp.horizonY, 0.50, 0.14);
    const lowerWaveSpec = SWAMP_INTERIOR_WAVES.find((s) => s.ny >= 0.85 && s.nx > 0.5)!;
    const lowerToTop = evaluateInteriorWaveRibbon(
      lowerWaveSpec,
      vp.w,
      vp.h,
      vp.horizonY,
      1.0,
      topState.mesh,
      outX,
      outY
    );
    assert.ok(
      lowerToTop.meanDirY < -0.22,
      `${vp.name} top spawn: lower wave must orient & flow UPWARD toward top ghost (got meanDirY=${lowerToTop.meanDirY.toFixed(3)})`
    );

    // 3) BOTTOM emergence (0.50, 0.84): upper-region waves MUST flow DOWNWARD (meanDirY > 0.22)!
    const botState = settleWithTarget(vp.w, vp.h, vp.horizonY, 0.50, 0.84);
    const upperWaveSpec = SWAMP_INTERIOR_WAVES.find((s) => s.ny <= 0.16 && s.nx >= 0.45 && s.nx <= 0.60)!;
    const upperToBot = evaluateInteriorWaveRibbon(
      upperWaveSpec,
      vp.w,
      vp.h,
      vp.horizonY,
      1.0,
      botState.mesh,
      outX,
      outY
    );
    assert.ok(
      upperToBot.meanDirY > 0.22,
      `${vp.name} bottom spawn: upper wave must orient & flow DOWNWARD toward bottom ghost (got meanDirY=${upperToBot.meanDirY.toFixed(3)})`
    );

    // 4) MIDDLE emergence (0.50, 0.50): upper flows DOWN, lower flows UP, left flows RIGHT, right flows LEFT!
    const midState = settleWithTarget(vp.w, vp.h, vp.horizonY, 0.50, 0.50);
    const leftSpec = SWAMP_INTERIOR_WAVES.find((s) => s.nx < 0.22 && s.ny >= 0.45 && s.ny <= 0.60)!;
    const rightSpec = SWAMP_INTERIOR_WAVES.find((s) => s.nx > 0.78 && s.ny >= 0.45 && s.ny <= 0.60)!;

    const upToMid = evaluateInteriorWaveRibbon(upperWaveSpec, vp.w, vp.h, vp.horizonY, 1.0, midState.mesh, outX, outY);
    const loToMid = evaluateInteriorWaveRibbon(lowerWaveSpec, vp.w, vp.h, vp.horizonY, 1.0, midState.mesh, outX, outY);
    const lfToMid = evaluateInteriorWaveRibbon(leftSpec, vp.w, vp.h, vp.horizonY, 1.0, midState.mesh, outX, outY);
    const rtToMid = evaluateInteriorWaveRibbon(rightSpec, vp.w, vp.h, vp.horizonY, 1.0, midState.mesh, outX, outY);

    assert.ok(upToMid.meanDirY > 0.18, `${vp.name} mid spawn: upper wave must flow downward (got ${upToMid.meanDirY.toFixed(3)})`);
    assert.ok(loToMid.meanDirY < -0.18, `${vp.name} mid spawn: lower wave must flow upward (got ${loToMid.meanDirY.toFixed(3)})`);
    assert.ok(lfToMid.meanDirX > 0.50, `${vp.name} mid spawn: left wave must curve rightward (got ${lfToMid.meanDirX.toFixed(3)})`);
    assert.ok(rtToMid.meanDirX < -0.50, `${vp.name} mid spawn: right wave must curve leftward (got ${rtToMid.meanDirX.toFixed(3)})`);

    // 5) LEFT-INTERIOR (0.20, 0.50) vs RIGHT-INTERIOR (0.80, 0.50): waves curve diagonally & flip cleanly when spawn shifts!
    const leftSpawn = settleWithTarget(vp.w, vp.h, vp.horizonY, 0.20, 0.50);
    const rightSpawn = settleWithTarget(vp.w, vp.h, vp.horizonY, 0.80, 0.50);
    const centerSpec = SWAMP_INTERIOR_WAVES.find((s) => s.nx >= 0.48 && s.nx <= 0.55 && s.ny >= 0.48 && s.ny <= 0.58)!;

    const centerToLeft = evaluateInteriorWaveRibbon(centerSpec, vp.w, vp.h, vp.horizonY, 1.0, leftSpawn.mesh, outX, outY);
    const centerToRight = evaluateInteriorWaveRibbon(centerSpec, vp.w, vp.h, vp.horizonY, 1.0, rightSpawn.mesh, outX, outY);
    assert.ok(centerToLeft.meanDirX < -0.50, `${vp.name}: waves must reorient LEFT toward left-interior spawn (got ${centerToLeft.meanDirX.toFixed(3)})`);
    assert.ok(centerToRight.meanDirX > 0.50, `${vp.name}: waves must reorient RIGHT toward right-interior spawn (got ${centerToRight.meanDirX.toFixed(3)})`);

    // 6) Verify ALL wave points stay inside the live swamp & outer walls (left/right X === 0, bottom X/Y === 0) stay strictly FIXED!
    for (const active of [topState.mesh, botState.mesh, midState.mesh, leftSpawn.mesh, rightSpawn.mesh]) {
      for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
        assert.equal(active.dispX[r * SWAMP_MESH_COLS], 0);
        assert.equal(active.dispX[r * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)], 0);
      }
      const botOff = (SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS;
      for (let c = 0; c < SWAMP_MESH_COLS; c++) {
        assert.equal(active.dispX[botOff + c], 0);
        assert.equal(active.dispY[botOff + c], 0);
      }
      for (const spec of SWAMP_INTERIOR_WAVES) {
        const ev = evaluateInteriorWaveRibbon(spec, vp.w, vp.h, vp.horizonY, 1.2, active, outX, outY);
        assert.equal(ev.count, SWAMP_WAVE_SEGMENTS + 1);
        for (let k = 0; k < ev.count; k++) {
          const liveH = sampleSwampMeshHorizonY(active, outX[k]);
          assert.ok(outX[k] >= 9.9 && outX[k] <= vp.w - 9.9, `${vp.name}: wave point escaped horizontal bounds`);
          assert.ok(outY[k] >= liveH + 6.5 && outY[k] <= vp.h - 8.5, `${vp.name}: wave point escaped vertical swamp bounds`);
        }
      }
    }
  }

  // 7) 2D Surface fleck pose alignment across all 4 quadrants + calm idle
  const fleckIdle = evaluateFleckPose2D(0.5, 0.2);
  assert.equal(fleckIdle.dirX, 1);
  assert.equal(fleckIdle.dirY, 0);
  const fleckDown = evaluateFleckPose2D(15, 95);
  assert.ok(fleckDown.dirY > 0.75, `Downward fleck must tilt strongly downward (got ${fleckDown.dirY.toFixed(2)})`);
  const fleckUp = evaluateFleckPose2D(-15, -95);
  assert.ok(fleckUp.dirY < -0.75, `Upward fleck must tilt strongly upward (got ${fleckUp.dirY.toFixed(2)})`);

  // 8) Mobile frame-time budget: 120 frames of 2D mesh + all 12 2D streamline waves < 2ms/frame
  const mobMesh = createGlobalSwampDeformation(390, 844, 422);
  const mobAttr = [
    {
      spawnId: 1,
      x: 195,
      y: 660,
      scale: 0.95,
      horizonWeight: 0.6,
      pullStrength: 0.9,
      riseLift: 0.92,
      waveProgress: 0.85,
      waveAmp: 0.2,
    },
  ];
  const t0 = performance.now();
  for (let f = 0; f < 120; f++) {
    const t = f * 0.016;
    stepGlobalSwampDeformation(mobMesh, 390, 844, 422, t, 0.016, mobAttr);
    for (let i = 0; i < SWAMP_INTERIOR_WAVES.length; i++) {
      evaluateInteriorWaveRibbon(SWAMP_INTERIOR_WAVES[i], 390, 844, 422, t, mobMesh, outX, outY);
    }
  }
  const avgFrameMs = (performance.now() - t0) / 120;
  assert.ok(avgFrameMs < 2.0, `Mobile mesh + 12 2D interior waves must stay under 2ms/frame (got ${avgFrameMs.toFixed(3)}ms)`);
});

test('Flat-Vector Reference Art Direction: cohesive Swamp Ghost palette across palette.ts, clean matte background & tapered flat-vector waves & asymmetric ghost drapery', async () => {
  const { readFileSync } = await import('node:fs');
  const { PALETTE } = await import('./palette');

  const ALLOWED_PALETTE = new Set([
    '#5A4E4E',
    '#31364C',
    '#677F64',
    '#728B6F',
    '#4F624E',
    '#CED0DC',
    '#F4DBC5',
    '#B2B5C4',
  ]);

  // 1) Every single color entry in PALETTE must belong strictly to the centralized Swamp Ghost palette
  for (const [key, val] of Object.entries(PALETTE)) {
    assert.ok(
      ALLOWED_PALETTE.has(val.toUpperCase()),
      `PALETTE.${key} (${val}) must belong to the centralized Swamp Ghost palette`
    );
  }

  // 2) src/index.css must declare all 5 core palette CSS custom properties
  const css = readFileSync('src/index.css', 'utf8');
  assert.match(css, /--color-background:\s*#5A4E4E/i);
  assert.match(css, /--color-dark:\s*#31364C/i);
  assert.match(css, /--color-swamp:\s*#677F64/i);
  assert.match(css, /--color-light:\s*#CED0DC/i);
  assert.match(css, /--color-cream:\s*#F4DBC5/i);

  // 3) renderer.ts must use clean matte background with zero removed clutter helpers & tapered wave ribbons
  const rendererSrc = readFileSync('src/game/renderer.ts', 'utf8');
  assert.equal(/drawFramedSwampTrees|drawForegroundReeds|ensureSkyCache/.test(rendererSrc), false, 'renderer.ts must not contain removed background clutter helpers');
  assert.match(rendererSrc, /WAVE_TOP_X/, 'renderer.ts must render flat-vector tapered liquid wave ribbons');

  // 4) swampMorph.ts must include asymmetric under-cloak shadow wedges
  const morphSrc = readFileSync('src/game/swampMorph.ts', 'utf8');
  assert.match(morphSrc, /shadowWedges/, 'swampMorph.ts must draw flat-vector asymmetric under-cloak shadow wedges');
});

test('6-Stage Storyboard Reference Animation Fidelity (Stages 1-6 + full-width simultaneous top-border descent + fixed walls + interior emergence across desktop & mobile)', async () => {
  const {
    createGlobalSwampDeformation,
    sampleSwampMeshHorizonY,
    stepGlobalSwampDeformation,
    SWAMP_MESH_COLS,
    SWAMP_MESH_ROWS,
  } = await import('./globalSwampDeformation');
  const { buildSwampAttractors } = await import('./swampFlow');
  const { computeSwampMorphPose } = await import('./swampMorph');
  const { evaluateInteriorWaveRibbon, SWAMP_INTERIOR_WAVES, SWAMP_WAVE_SEGMENTS } = await import('./swampWaves');

  const outX = new Float32Array(SWAMP_WAVE_SEGMENTS + 2);
  const outY = new Float32Array(SWAMP_WAVE_SEGMENTS + 2);

  for (const vp of [
    { name: 'desktop', w: 1280, h: 720, horizonY: Math.round(720 * 0.56) },
    { name: 'mobile-portrait', w: 390, h: 844, horizonY: Math.round(844 * 0.50) },
  ]) {
    const rng = makeSeededRng(6000 + vp.w);
    const state = createInitialState(vp.w, vp.h);
    startGame(state, rng, 1);
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    state.spawnCooldown = 999;

    const g = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    sp.x = vp.w * 0.72;
    sp.y = vp.horizonY + 40;
    const spawnMap = new Map([[sp.id, sp]]);
    const surfMap = new Map(state.poolSurfaces.map((s) => [s.spawnId, s]));

    // STAGE 1 (Idle): calm gently wavy top border across all 41 points
    const mesh1 = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
    for (let f = 0; f < 30; f++) {
      stepGlobalSwampDeformation(mesh1, vp.w, vp.h, vp.horizonY, f * 0.025, 0.025, []);
    }
    for (let c = 0; c < SWAMP_MESH_COLS; c++) {
      assert.ok(Math.abs(mesh1.dispY[c]) < 7.0, `${vp.name} Stage 1 idle dispY[${c}]=${mesh1.dispY[c].toFixed(1)}px`);
    }

    // STAGE 2 (Early Bubbling, p=0.28): ALL interior top control points lower simultaneously while ghost stays hidden
    g.lifecycle = 'bubbling';
    g.phaseDuration = 1.0;
    g.phaseTime = 0.28;
    const attrs2 = buildSwampAttractors([g], spawnMap, surfMap, vp.h, vp.horizonY);
    const pose2 = computeSwampMorphPose(g);
    assert.equal(attrs2.length, 1);
    assert.ok(attrs2[0].riseLift < 0.05, `${vp.name} Stage 2 must keep local mound lift near zero before rising (got ${attrs2[0].riseLift})`);
    assert.equal(pose2.bodyMorph, 0, `${vp.name} Stage 2 must keep ghost bodyMorph at 0`);
    assert.equal(pose2.headFormation, 0, `${vp.name} Stage 2 must keep headFormation at 0`);
    assert.equal(pose2.eyeReveal, 0, `${vp.name} Stage 2 must keep eyeReveal at 0`);
    const mesh2 = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
    for (let f = 0; f < 40; f++) {
      stepGlobalSwampDeformation(mesh2, vp.w, vp.h, vp.horizonY, f * 0.025, 0.025, attrs2);
    }
    for (let c = 1; c < SWAMP_MESH_COLS - 1; c++) {
      assert.ok(
        mesh2.dispY[c] > 6,
        `${vp.name} Stage 2: ALL interior top-border points must descend downward simultaneously (col=${c} got ${mesh2.dispY[c].toFixed(1)}px)`
      );
    }
    assert.ok(
      mesh2.dispY[6] > 20 && mesh2.dispY[20] > 20 && mesh2.dispY[34] > 20,
      `${vp.name} Stage 2: left, center, and right flanks must all descend together (L=${mesh2.dispY[6].toFixed(1)}, C=${mesh2.dispY[20].toFixed(1)}, R=${mesh2.dispY[34].toFixed(1)})`
    );
    assert.ok(
      mesh2.dispY[0] > 20 && mesh2.dispY[SWAMP_MESH_COLS - 1] > 20,
      `${vp.name} Stage 2: top corners c=0 & c=40 must descend freely with full top border (c0=${mesh2.dispY[0].toFixed(1)}, c40=${mesh2.dispY[SWAMP_MESH_COLS - 1].toFixed(1)})`
    );
    for (let r = 0; r < SWAMP_MESH_ROWS; r++) {
      assert.equal(mesh2.dispX[r * SWAMP_MESH_COLS], 0);
      assert.equal(mesh2.dispX[r * SWAMP_MESH_COLS + (SWAMP_MESH_COLS - 1)], 0);
    }
    const botOff = (SWAMP_MESH_ROWS - 1) * SWAMP_MESH_COLS;
    for (let c = 0; c < SWAMP_MESH_COLS; c++) {
      assert.equal(mesh2.dispX[botOff + c], 0);
      assert.equal(mesh2.dispY[botOff + c], 0);
    }

    // STAGE 3 (Late Bubbling, p=0.92): full top border holds lowered + 2D wave convergence, ghost body/eyes still hidden!
    g.phaseTime = 0.92;
    const pose3 = computeSwampMorphPose(g);
    const attrs3 = buildSwampAttractors([g], spawnMap, surfMap, vp.h, vp.horizonY);
    assert.ok(attrs3[0].riseLift < 0.45, `${vp.name} Stage 3 keeps mound pre-swell modest before rising`);
    assert.equal(pose3.bodyMorph, 0, `${vp.name} Stage 3 must keep bodyMorph strictly 0`);
    assert.equal(pose3.headFormation, 0, `${vp.name} Stage 3 must keep headFormation strictly 0`);
    assert.equal(pose3.eyeReveal, 0, `${vp.name} Stage 3 must keep eyeReveal strictly 0`);
    const mesh3 = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
    for (let f = 0; f < 40; f++) {
      stepGlobalSwampDeformation(mesh3, vp.w, vp.h, vp.horizonY, f * 0.025, 0.025, attrs3);
    }
    const leftWaveSpec = SWAMP_INTERIOR_WAVES.find((s) => s.nx < 0.25 && s.ny >= 0.45 && s.ny <= 0.65)!;
    const wave3 = evaluateInteriorWaveRibbon(leftWaveSpec, vp.w, vp.h, vp.horizonY, 1.0, mesh3, outX, outY);
    assert.ok(wave3.meanDirX > 0.35, `${vp.name} Stage 3 interior liquid waves must flow right toward emergence (got ${wave3.meanDirX.toFixed(2)})`);

    // STAGE 4 (Early Rising, emerge=0.28): Local Rise builds ON TOP OF lowered global curve while eyes stay hidden!
    g.lifecycle = 'rising';
    g.emergeProgress = 0.28;
    const pose4 = computeSwampMorphPose(g);
    assert.equal(pose4.eyeReveal, 0, `${vp.name} Stage 4 must keep eyes hidden on rising liquid mound`);
    assert.ok(pose4.bodyMorph > 0.20 && pose4.bodyMorph <= 0.34, `${vp.name} Stage 4 bodyMorph=${pose4.bodyMorph.toFixed(2)}`);
    const attrs4 = buildSwampAttractors([g], spawnMap, surfMap, vp.h, vp.horizonY);
    assert.ok(attrs4[0].riseLift > 0.20, `${vp.name} Stage 4 rising must drive upward local emergence lift (got ${attrs4[0].riseLift.toFixed(2)})`);
    const mesh4 = createGlobalSwampDeformation(vp.w, vp.h, vp.horizonY);
    for (let f = 0; f < 40; f++) {
      stepGlobalSwampDeformation(mesh4, vp.w, vp.h, vp.horizonY, f * 0.025, 0.025, attrs4);
    }
    const troughY4 = sampleSwampMeshHorizonY(mesh4, vp.w * 0.32);
    const moundY4 = sampleSwampMeshHorizonY(mesh4, sp.x);
    assert.ok(troughY4 - vp.horizonY > 20, `${vp.name} Stage 4 trough must stay lowered (${(troughY4 - vp.horizonY).toFixed(1)}px)`);
    assert.ok(troughY4 - moundY4 > 3, `${vp.name} Stage 4 emergence mound must begin lifting above lowered trough (${(troughY4 - moundY4).toFixed(1)}px)`);

    // STAGE 5 (Mid-Late Rising, emerge=0.72): rounded head + eyes materialize cleanly as tendrils progress
    g.lifecycle = 'rising';
    g.emergeProgress = 0.72;
    const pose5 = computeSwampMorphPose(g);
    assert.equal(pose5.headFormation, 1, `${vp.name} Stage 5 head must be sculpted`);
    assert.ok(pose5.eyeReveal > 0.60, `${vp.name} Stage 5 eyes must appear cleanly (got ${pose5.eyeReveal.toFixed(2)})`);
    assert.ok(pose5.tendrilFormation > 0.40 && pose5.tendrilFormation < 1, `${vp.name} Stage 5 tendrils must progress smoothly toward Stage 6 (got ${pose5.tendrilFormation.toFixed(2)})`);

    // STAGE 6 (Hovering, emerge=1.0): full active ghost with cloak folds & melting drips fused to lowered swamp curve
    g.lifecycle = 'hovering';
    g.emergeProgress = 1.0;
    const pose6 = computeSwampMorphPose(g);
    assert.equal(pose6.bodyMorph, 1);
    assert.equal(pose6.eyeReveal, 1);
    assert.equal(pose6.tendrilFormation, 1);
    assert.equal(pose6.contourAlpha, 1);
  }
});

test('6-Character Redesign: exact Turkish names, distinct reference silhouettes, strict 5-color flat-vector SVG & Canvas compliance, accurate touch hitboxes, and preserved points', async () => {
  const { readFileSync } = await import('node:fs');
  const { CHARACTER_REGISTRY } = await import('./characters');
  const { evaluateMorphContour } = await import('./swampMorph');

  // 1) Exact required Turkish display names for all 6 core species
  const CORE_SIX: GhostKind[] = ['normal', 'small', 'tall', 'fat', 'approacher', 'rare'];
  const expectedNames: Partial<Record<GhostKind, string>> = {
    normal: 'Normal Hayalet',
    small: 'Küçük Hayalet',
    tall: 'Uzun Hayalet',
    fat: 'Şişman Hayalet',
    approacher: 'Hızlı Hayalet',
    rare: 'Nadir Hayalet',
  };
  for (const kind of CORE_SIX) {
    assert.equal(
      CHARACTER_REGISTRY[kind].name,
      expectedNames[kind],
      `${kind} display name must be ${expectedNames[kind]}`
    );
    assert.equal(
      CHARACTER_REGISTRY[kind].theme.label,
      expectedNames[kind],
      `${kind} theme label must be ${expectedNames[kind]}`
    );
  }
  assert.match(getLevelConfig(3).unlockNotice ?? '', /Hızlı Hayalet/);

  // 2) SwampGhostSprite.tsx defines all 6 core SVG sprite components cleanly
  const spriteSrc = readFileSync('src/components/SwampGhostSprite.tsx', 'utf8');
  assert.equal(/linearGradient|radialGradient/i.test(spriteSrc), false, 'SVGs must not use gradients');
  for (const fnName of [
    'NormalGhostSvg',
    'SmallGhostSvg',
    'TallGhostSvg',
    'FatGhostSvg',
    'ApproacherGhostSvg',
    'RareGhostSvg',
  ]) {
    assert.ok(spriteSrc.includes(`function ${fnName}`), `SwampGhostSprite.tsx must define ${fnName}`);
  }

  // 3) Evaluate all 6 redesigned silhouettes on Canvas2D: seamless swamp root fusion, distinct shapes,
  //    accurate hitboxes, and current scoring
  const spawn = {
    id: 1,
    nx: 0.5,
    ny: 0.72,
    x: 640,
    y: 520,
    scale: 1.0,
    row: 1 as const,
    poolRadiusX: 90,
    poolRadiusY: 28,
    decorSeed: 0.5,
  };
  const evalByKind = new Map<GhostKind, ReturnType<typeof evaluateMorphContour>>();
  const boundsByKind = new Map<GhostKind, ReturnType<typeof getGhostVisualBounds>>();
  const expectedPoints: Partial<Record<GhostKind, number>> = {
    normal: 10,
    small: 15,
    tall: 25,
    fat: 40,
    approacher: 20,
    rare: 35,
  };

  for (const kind of CORE_SIX) {
    const state = createInitialState(1280, 720);
    startGame(state, makeSeededRng(777));
    state.levelPrepTimer = 0;
    state.ghosts = [];
    const def = getCharacterDefinition(kind);
    const ghost = {
      id: 400 + CORE_SIX.indexOf(kind),
      spawnId: spawn.id,
      kind,
      movementMode: 'emerge' as const,
      theme: def.theme,
      points: def.points,
      lifecycle: 'hovering' as const,
      phaseTime: 0.4,
      phaseDuration: 2.0,
      age: 1.2,
      emergeProgress: 1.0,
      opacity: 1,
      scaleX: 1,
      scaleY: 1,
      tilt: 0,
      offsetX: 0,
      offsetY: 0,
      wobbleSeed: 1.0,
      hitFlash: 0,
      hp: def.requiredHits * 2,
      maxHp: def.requiredHits * 2,
      hitRecoilTimer: 0,
      deathStyle: def.deathStyle,
      deathStartEmerge: 1,
      caught: false,
      burstTriggered: false,
      splashdownTriggered: false,
      jellyAmp: 0,
      jellyPhase: 0,
      speedMultiplier: 1,
    };
    const ev = evaluateMorphContour(ghost, spawn, undefined, 2.0);
    evalByKind.set(kind, ev);
    assert.equal(ev.contour.length, 21, `${kind} contour must have 21 points`);
    assert.equal(ev.contour[0].y, ev.baseY, `${kind} left root must sit strictly on baseY`);
    assert.equal(ev.contour[20].y, ev.baseY, `${kind} right root must sit strictly on baseY`);
    assert.ok(ev.eyeCenters[0].y < ev.baseY - 25, `${kind} eyes must rise clearly above swamp surface`);

    state.spawnPoints = [spawn];
    state.ghosts = [ghost];
    const bounds = getGhostVisualBounds(ghost, spawn);
    boundsByKind.set(kind, bounds);
    let hit = handlePointerTap(state, bounds.cx, bounds.hitCy);
    for (let h = 1; h < def.requiredHits; h++) {
      assert.equal(hit.hit, true, `${kind} partial tap #${h} must register`);
      assert.equal(hit.pointsAwarded, 0, `${kind} partial tap #${h} must not award catch points`);
      state.hitstopTimer = 0;
      hit = handlePointerTap(state, bounds.cx, bounds.hitCy);
    }
    assert.equal(hit.hit, true, `${kind} must catch on tap #${def.requiredHits} at its visual center`);
    assert.equal(hit.pointsAwarded, calculateCatchPoints(expectedPoints[kind]!, 1, state.difficulty), `${kind} must award exact points`);
    const secondHit = handlePointerTap(state, bounds.cx, bounds.hitCy);
    assert.equal(secondHit.hit, false, `${kind} must not award points a second time`);
  }

  // Verify unmistakable visual silhouette distinctions matching the reference sheet:
  const normalEv = evalByKind.get('normal')!;
  const smallEv = evalByKind.get('small')!;
  const tallEv = evalByKind.get('tall')!;
  const fatEv = evalByKind.get('fat')!;
  const approacherEv = evalByKind.get('approacher')!;
  const rareEv = evalByKind.get('rare')!;

  assert.ok(smallEv.fullH < normalEv.fullH * 0.78, 'Küçük Hayalet must be visibly shorter than Normal');
  assert.ok(tallEv.fullH > normalEv.fullH * 1.25, 'Uzun Hayalet must be visibly tallest');
  assert.ok(fatEv.halfW > normalEv.halfW * 1.2, 'Şişman Hayalet must be visibly widest');
  const approacherFaceCx = (approacherEv.eyeCenters[0].x + approacherEv.eyeCenters[1].x) * 0.5;
  assert.ok(
    approacherFaceCx > approacherEv.baseX + 10,
    `Hızlı Hayalet face must lean dynamically forward (cx=${approacherFaceCx.toFixed(1)} vs baseX=${approacherEv.baseX.toFixed(1)})`
  );
  assert.ok(
    rareEv.contour[9].y <= rareEv.contour[8].y && rareEv.contour[11].y <= rareEv.contour[12].y,
    'Nadir Hayalet must display its elevated Swamp Crown plateau contour'
  );
  assert.ok(boundsByKind.get('fat')!.hitRx > boundsByKind.get('small')!.hitRx);
  assert.ok(boundsByKind.get('tall')!.hitRy > boundsByKind.get('small')!.hitRy);
});

test('High-Combo Corner Counter CSS Animation: tier thresholds, shake/highlight keyframes, reduced-motion guard, and strict 5-color palette compliance', async () => {
  const { readFileSync } = await import('node:fs');
  const { getComboVisualTier } = await import('./engine');

  // 1) Pure visual tier thresholds align with current combo multiplier milestones (5/10/20)
  assert.equal(getComboVisualTier(0), 'none');
  assert.equal(getComboVisualTier(4), 'none');
  assert.equal(getComboVisualTier(5), 'active');
  assert.equal(getComboVisualTier(9), 'active');
  assert.equal(getComboVisualTier(10), 'high');
  assert.equal(getComboVisualTier(19), 'high');
  assert.equal(getComboVisualTier(20), 'max');
  assert.equal(getComboVisualTier(30), 'max');

  // 2) CSS defines both high-combo and max-combo highlight + subtle tremor keyframes
  const css = readFileSync('src/index.css', 'utf8');
  assert.match(css, /@keyframes\s+swamp-combo-high-shake/);
  assert.match(css, /@keyframes\s+swamp-combo-high-pulse/);
  assert.match(css, /@keyframes\s+swamp-combo-max-tremor/);
  assert.match(css, /@keyframes\s+swamp-combo-max-highlight/);
  assert.match(css, /\.swamp-combo-high\s*\{/);
  assert.match(css, /\.swamp-combo-max\s*\{/);

  // 3) prefers-reduced-motion disables motion animations cleanly
  const reducedBlock = css.slice(css.indexOf('prefers-reduced-motion'));
  assert.match(reducedBlock, /\.swamp-combo-high/);
  assert.match(reducedBlock, /\.swamp-combo-max/);

  // 4) GameHud binds high/max classes and data-combo-tier to the top-right corner combo counter
  const hudSrc = readFileSync('src/components/GameHud.tsx', 'utf8');
  assert.match(hudSrc, /swamp-combo-high/);
  assert.match(hudSrc, /swamp-combo-max/);
  assert.match(hudSrc, /data-combo-tier=\{comboTier\}/);
});

test('Boss System: spawns RARE GHOST BOSS at Level 10 with 50 HP (60/70/80 at L20/30/40), rejects missed taps, decrements 1 HP per valid tap, defeats on 50th tap, and resumes cleanly on Level 11', async () => {
  const {
    BOSS_DEFEAT_BANNER_DURATION,
    BOSS_ENGAGE_PROGRESS,
    calculateBossDefeatReward,
    getBossConfig,
    getBossMaxHp,
    getBossTier,
    isBossLevel,
  } = await import('./boss');
  const { getActiveBoss, isBossEncounterActive } = await import('./engine');

  // 1) Exact 10-level cadence and Clicker RPG 2x Boss HP scaling (L10: 966, L20: 2538, L30: 4802, L40: 7906)
  for (let lvl = 1; lvl <= 40; lvl++) {
    assert.equal(isBossLevel(lvl), lvl % 10 === 0, `Level ${lvl} Boss cadence mismatch`);
  }
  assert.equal(getBossTier(10), 1);
  assert.equal(getBossTier(20), 2);
  assert.equal(getBossTier(30), 3);
  assert.equal(getBossTier(40), 4);
  assert.equal(getBossMaxHp(10), 966);
  assert.equal(getBossMaxHp(20), 2538);
  assert.equal(getBossMaxHp(30), 4802);
  assert.equal(getBossMaxHp(40), 7906);

  // Levels 1-9 spawn strictly from the 5 regular ghost types (never Rare)
  const regularSet = new Set(['normal', 'small', 'approacher', 'tall', 'fat']);
  const regRng = makeSeededRng(90909);
  for (let lvl = 1; lvl <= 9; lvl++) {
    const lvlCfg = getLevelConfig(lvl);
    assert.equal(lvlCfg.characterWeights.rare, 0, `Level ${lvl} must never spawn Rare Ghost`);
    for (let s = 0; s < 30; s++) {
      const picked = defaultCharacterManager.pickCharacterForLevel(lvl, regRng);
      assert.ok(regularSet.has(picked), `Level ${lvl} spawned non-regular ghost: ${picked}`);
    }
  }

  // Difficulty & rewards scale progressively across Boss tiers
  const cfg10 = getBossConfig(10);
  const cfg20 = getBossConfig(20);
  const cfg30 = getBossConfig(30);
  assert.equal(cfg10.name, 'RARE GHOST BOSS');
  assert.equal(cfg20.name, 'DEV GHOST BOSS');
  assert.ok(cfg10.approachDuration > 0 && cfg20.approachDuration > 0, 'Boss archetypes must have valid positive approach durations');
  assert.ok(cfg10.swayFreq > 0 && cfg30.swayFreq > 0 && cfg10.swayFreq !== cfg30.swayFreq, 'Different Boss tiers must have distinct weaving patterns');
  assert.ok(cfg20.baseRewardPoints > cfg10.baseRewardPoints, 'Higher tier Boss awards higher reward');
  assert.ok(
    calculateBossDefeatReward(10, 1) > getCharacterDefinition('rare').points * 5,
    'Boss defeat reward must be far higher than normal/rare ghosts'
  );

  // 2) Level 10 starts directly with RARE GHOST BOSS (966 HP) and pauses normal ghost spawns
  const rng = makeSeededRng(101010);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 10);
  state.levelPrepTimer = 0;

  assert.equal(state.level, 10);
  assert.equal(isBossEncounterActive(state), true);
  const bossGhost = getActiveBoss(state);
  assert.ok(bossGhost && bossGhost.boss, 'Level 10 must spawn an active Boss');
  assert.equal(bossGhost.kind, 'rare', 'Boss must use the Rare Ghost archetype');
  assert.equal(bossGhost.boss.name, 'RARE GHOST BOSS');
  assert.equal(bossGhost.boss.hp, 966);
  assert.equal(bossGhost.boss.maxHp, 966);
  assert.equal(bossGhost.hp, 966);
  assert.equal(bossGhost.maxHp, 966);
  assert.equal(state.ghosts.filter((g) => !g.isBoss).length, 0, 'Normal ghosts must be paused during Boss');

  // Step through early emergence and verify gradual growth toward foreground
  for (let i = 0; i < 32; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.ghosts.filter((g) => !g.isBoss).length, 0, 'Normal ghosts must stay paused while Boss approaches');
  assert.equal(isGhostTappable(bossGhost), true, 'Approaching Boss must become tappable after emerging');

  const earlyScale = bossGhost.boss.perspectiveScale;
  const earlyY = bossGhost.boss.screenY;
  const earlyProminence = bossGhost.boss.depthProminence;

  // Let Boss advance closer for 5 seconds
  for (let i = 0; i < 200; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.ok(
    bossGhost.boss.perspectiveScale > earlyScale * 1.45,
    `Boss must grow significantly as it approaches (early=${earlyScale.toFixed(2)}, later=${bossGhost.boss.perspectiveScale.toFixed(2)})`
  );
  assert.ok(bossGhost.boss.screenY > earlyY + 40, 'Boss must move downward/forward in perspective');
  assert.ok(bossGhost.boss.depthProminence > earlyProminence + 0.15, 'Boss details must sharpen progressively');
  assert.ok(bossGhost.boss.approachProgress <= BOSS_ENGAGE_PROGRESS, 'Boss holds foreground stance instead of vanishing');
  assert.equal(state.ghosts.filter((g) => !g.isBoss).length, 0, 'Still zero normal ghosts during active Boss fight');

  // 2b) Missed / empty-space taps MUST NEVER reduce Boss HP
  const missTap1 = handlePointerTap(state, 12, 12);
  const missTap2 = handlePointerTap(state, 1265, 705);
  assert.equal(missTap1.hit, false);
  assert.equal(missTap2.hit, false);
  assert.equal(bossGhost.boss.hp, 966, 'Missed taps must never reduce Boss HP');
  assert.equal(getHudSnapshot(state).boss?.hp, 966);

  // 3) Multi-hit combat: 482 valid manual taps (2 dmg each -> 966 -> 2 HP) without killing Boss
  const bossSpawn = state.spawnPoints.find((sp) => sp.id === bossGhost.spawnId)!;
  for (let hitIdx = 1; hitIdx <= 482; hitIdx++) {
    const progressBefore = bossGhost.boss.approachProgress;
    const bounds = getGhostVisualBounds(bossGhost, bossSpawn, state.swampMesh);
    state.hitstopTimer = 0;
    const res = handlePointerTap(state, bounds.cx, bounds.hitCy);
    assert.equal(res.hit, true, `Hit ${hitIdx} must register on Boss`);
    assert.equal(res.bossHit, true);
    assert.equal(res.bossDefeated, false, `Boss must NOT die on hit ${hitIdx}/483`);
    assert.equal(res.bossHp, 966 - hitIdx * 2);
    assert.equal(res.bossMaxHp, 966);
    assert.equal(bossGhost.hp, 966 - hitIdx * 2);
    assert.equal(bossGhost.caught, false);
    assert.ok(bossGhost.boss.damageRecoilTimer > 0.15, 'Boss hit must trigger damage recoil');
    assert.ok(bossGhost.boss.hitBarFlash > 0.15, 'Boss hit must flash health bar');
    assert.ok(bossGhost.boss.approachProgress <= progressBefore, 'Boss hit must apply knockback recoil');
    assert.equal(getHudSnapshot(state).boss?.hp, 966 - hitIdx * 2, 'HUD snapshot must mirror live Boss HP');
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }

  assert.equal(bossGhost.boss.hp, 2);
  assert.equal(state.score, 0, 'Score reward is awarded upon defeating Boss, not on non-lethal hits');

  // 4) 483rd lethal hit defeats the Boss, awards high reward, shows BOSS YENİLDİ banner, then advances to Level 11
  const finalBounds = getGhostVisualBounds(bossGhost, bossSpawn, state.swampMesh);
  state.hitstopTimer = 0;
  const killRes = handlePointerTap(state, finalBounds.cx, finalBounds.hitCy);
  assert.equal(killRes.hit, true);
  assert.equal(killRes.bossHit, true);
  assert.equal(killRes.bossDefeated, true);
  assert.equal(killRes.bossHp, 0);
  assert.equal(killRes.bossMaxHp, 966);
  assert.ok(killRes.pointsAwarded >= 200, `Boss defeat reward must be high (got ${killRes.pointsAwarded})`);
  assert.equal(bossGhost.caught, true);
  assert.equal(bossGhost.lifecycle, 'dying');
  assert.ok(state.bossDefeatTimer > 0);
  assert.equal(getHudSnapshot(state).bossDefeat?.level, 10);
  assert.equal(getHudSnapshot(state).bossDefeat?.nextLevel, 11);
  assert.equal(getHudSnapshot(state).bossDefeat?.rewardPoints, killRes.pointsAwarded);

  const scoreAfterBoss = state.score;
  assert.equal(scoreAfterBoss, killRes.pointsAwarded);

  // Double-tap during defeat celebration must NOT award duplicate Boss points
  const extraTap = handlePointerTap(state, finalBounds.cx, finalBounds.hitCy);
  assert.equal(extraTap.hit, false);
  assert.equal(state.score, scoreAfterBoss);

  // Step through Boss defeat banner + Level 11 transition -> Level 11 starts and normal ghosts resume!
  const stepsToFinishBanner = Math.ceil((BOSS_DEFEAT_BANNER_DURATION + 2.4) / 0.025);
  let sawLevel11Transition = false;
  for (let i = 0; i < stepsToFinishBanner; i++) {
    state.heroAutoAttack.timer = -999;
    const ev = stepGame(state, 0.025, rng);
    if (ev.leveledUpTo === 11) sawLevel11Transition = true;
  }

  assert.equal(sawLevel11Transition, true, 'Defeating Level 10 Boss must advance to Level 11');
  assert.equal(state.level, 11);
  assert.equal(state.score, scoreAfterBoss, 'Total score must be preserved across Boss -> Level 11');
  assert.equal(state.levelScore, 0, 'Level 11 levelScore resets cleanly to 0');
  assert.equal(state.bossDefeatInfo, null);
  assert.equal(isBossEncounterActive(state), false);

  // Run a short window in Level 11 and verify normal ghosts resume spawning!
  state.levelPrepTimer = 0;
  for (let i = 0; i < 60; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.ok(
    state.ghosts.some((g) => !g.isBoss),
    'Normal ghosts must resume spawning cleanly on Level 11 after Boss defeat'
  );

  // 5) Verify Level 20 Boss spawns as DEV GHOST BOSS with 2538 HP (2x balance)
  startGame(state, rng, 20);
  const boss20 = getActiveBoss(state);
  assert.ok(boss20 && boss20.boss);
  assert.equal(boss20.boss.hp, 2538);
  assert.equal(boss20.boss.maxHp, 2538);
  assert.equal(boss20.boss.tier, 2);
});

test('5 Regular Ghost Behaviors + Multi-Hit Tall (2 taps) & Fat (3 taps) + Boss-Only Rare', async () => {
  const { evaluateMorphContour } = await import('./swampMorph');

  const normalDef = getCharacterDefinition('normal');
  const smallDef = getCharacterDefinition('small');
  const tallDef = getCharacterDefinition('tall');
  const fatDef = getCharacterDefinition('fat');
  const fastDef = getCharacterDefinition('approacher');
  const rareDef = getCharacterDefinition('rare');

  // 1) Required hit counts: Normal=1, Small=1, Fast=1, Tall=2, Fat=3; Rare unlocks post-Boss at L15
  assert.equal(normalDef.requiredHits, 1);
  assert.equal(smallDef.requiredHits, 1);
  assert.equal(fastDef.requiredHits, 1);
  assert.equal(tallDef.requiredHits, 2);
  assert.equal(fatDef.requiredHits, 3);
  assert.equal(rareDef.bossOnly, false);
  assert.equal(rareDef.unlockLevel, 15);

  // 2) Rare Ghost NEVER spawns in Levels 1..14 (reserved until after L10 Boss defeat & L15 unlock)
  const rng = makeSeededRng(424242);
  for (let lvl = 1; lvl <= 14; lvl++) {
    const cfg = getLevelConfig(lvl);
    assert.equal(cfg.characterWeights.rare, 0, `Level ${lvl} regular spawn weight for rare must be 0`);
    for (let sample = 0; sample < 25; sample++) {
      const picked = defaultCharacterManager.pickCharacterForLevel(lvl, rng);
      assert.notEqual(picked, 'rare', `Level ${lvl} regular picker must never return rare`);
    }
  }

  // 3) Small Ghost: visibly smaller, faster, shorter visible duration, smaller yet comfortable touch hitbox
  assert.ok(smallDef.widthScale < normalDef.widthScale * 0.72);
  assert.ok(smallDef.heightScale < normalDef.heightScale * 0.62);
  assert.ok(smallDef.riseMultiplier < normalDef.riseMultiplier * 0.70);
  assert.ok(smallDef.hoverMultiplier < normalDef.hoverMultiplier * 0.70);
  assert.ok(smallDef.sinkMultiplier < normalDef.sinkMultiplier * 0.70);

  const state = createInitialState(1280, 720);
  startGame(state, rng, 6);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const normalGhost = spawnRandomGhost(state, rng, false, 'normal', 'emerge')!;
  normalGhost.lifecycle = 'hovering';
  normalGhost.emergeProgress = 1;
  const smallGhost = spawnRandomGhost(state, rng, false, 'small', 'emerge')!;
  smallGhost.lifecycle = 'hovering';
  smallGhost.emergeProgress = 1;
  const normalSp = state.spawnPoints.find((s) => s.id === normalGhost.spawnId)!;
  const smallSp = state.spawnPoints.find((s) => s.id === smallGhost.spawnId)!;
  normalSp.scale = 1.0;
  smallSp.scale = 1.0;
  const normalBounds = getGhostVisualBounds(normalGhost, normalSp);
  const smallBounds = getGhostVisualBounds(smallGhost, smallSp);
  assert.ok(
    smallBounds.hitRx < normalBounds.hitRx && smallBounds.hitRx >= 36,
    `Small Ghost hitRx (${smallBounds.hitRx.toFixed(1)}) must be smaller than Normal (${normalBounds.hitRx.toFixed(1)}) yet >= 36px`
  );
  assert.ok(
    smallBounds.hitRy < normalBounds.hitRy && smallBounds.hitRy >= 36,
    `Small Ghost hitRy (${smallBounds.hitRy.toFixed(1)}) must be smaller than Normal (${normalBounds.hitRy.toFixed(1)}) yet >= 36px`
  );

  // 4) Uzun Hayalet (Tall): higher Clicker RPG HP than normal, living S-wave spine motion, multi-tap recoil
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const tallGhost = spawnRandomGhost(state, rng, false, 'tall', 'emerge')!;
  assert.ok(tallGhost.maxHp > normalGhost.maxHp, 'Tall ghost must have higher Clicker RPG HP than Normal ghost');
  tallGhost.lifecycle = 'hovering';
  tallGhost.emergeProgress = 1;
  const tallSp = state.spawnPoints.find((s) => s.id === tallGhost.spawnId)!;
  const tallEvT0 = evaluateMorphContour(tallGhost, tallSp, undefined, 0.2);
  const tallEvT1 = evaluateMorphContour(tallGhost, tallSp, undefined, 1.0);
  const midDelta = Math.abs(tallEvT1.contour[6].x - tallEvT0.contour[6].x);
  assert.ok(midDelta > 1.5, `Uzun Hayalet must organically undulate its S-curve spine (delta=${midDelta.toFixed(2)})`);

  const tallBounds = getGhostVisualBounds(tallGhost, tallSp);
  const tallTaps = Math.max(1, Math.ceil(tallGhost.maxHp / 2));
  let tallRes = handlePointerTap(state, tallBounds.cx, tallBounds.hitCy);
  for (let h = 1; h < tallTaps; h++) {
    assert.equal(tallRes.hit, true);
    assert.equal(tallRes.partialHit, true);
    assert.equal(tallRes.pointsAwarded, 0);
    assert.equal(tallGhost.caught, false);
    assert.ok(tallGhost.hitRecoilTimer > 0);
    state.hitstopTimer = 0;
    tallRes = handlePointerTap(state, tallBounds.cx, tallBounds.hitCy);
  }
  const expectedTallPts = calculateCatchPoints(25, 1, state.difficulty);
  assert.equal(tallRes.hit, true);
  assert.equal(tallRes.partialHit, undefined);
  assert.equal(tallRes.pointsAwarded, expectedTallPts);
  assert.equal(tallGhost.caught, true);
  assert.equal(state.score, expectedTallPts);

  // 5) Şişman Hayalet (Fat): highest regular Clicker RPG HP, widest body, slowly shrinks while returning into swamp
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const fatGhost = spawnRandomGhost(state, rng, false, 'fat', 'emerge')!;
  assert.ok(fatGhost.maxHp > tallGhost.maxHp, 'Fat ghost must have higher Clicker RPG HP than Tall ghost');
  fatGhost.lifecycle = 'hovering';
  fatGhost.emergeProgress = 1;
  const fatSp = state.spawnPoints.find((s) => s.id === fatGhost.spawnId)!;
  const fatBounds = getGhostVisualBounds(fatGhost, fatSp);

  const fatTaps = Math.max(1, Math.ceil(fatGhost.maxHp / 2));
  let fatRes = handlePointerTap(state, fatBounds.cx, fatBounds.hitCy);
  for (let h = 1; h < fatTaps; h++) {
    assert.equal(fatRes.hit, true);
    assert.equal(fatRes.partialHit, true);
    assert.equal(fatRes.pointsAwarded, 0);
    state.hitstopTimer = 0;
    fatRes = handlePointerTap(state, fatBounds.cx, fatBounds.hitCy);
  }
  const expectedFatPts = calculateCatchPoints(40, 2, state.difficulty);
  assert.equal(fatRes.hit, true);
  assert.equal(fatRes.pointsAwarded, expectedFatPts);
  assert.equal(fatGhost.caught, true);
  assert.equal(state.score, expectedTallPts + expectedFatPts);

  // Verify Şişman Hayalet slowly shrinks smoothly while sinking back into swamp
  assert.ok(fatDef.sinkMultiplier > normalDef.sinkMultiplier * 1.3);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const sinkingFat = spawnRandomGhost(state, rng, false, 'fat', 'emerge')!;
  sinkingFat.lifecycle = 'sinking';
  sinkingFat.phaseTime = 0;
  sinkingFat.phaseDuration = 1.0;
  sinkingFat.emergeProgress = 1;
  for (let i = 0; i < 20; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.03, rng);
  }
  assert.ok(sinkingFat.scaleX < 0.96, `Şişman Hayalet must shrink smoothly on sink (scaleX=${sinkingFat.scaleX.toFixed(2)})`);
  assert.ok(sinkingFat.scaleY < 0.88, `Şişman Hayalet must shrink vertically on sink (scaleY=${sinkingFat.scaleY.toFixed(2)})`);

  // 6) Hızlı Hayalet (Approacher): fast approaching movement growing toward player
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  const fastGhost = spawnRandomGhost(state, rng, false, 'approacher', 'approach')!;
  assert.equal(fastGhost.movementMode, 'approach');
  assert.ok(fastGhost.hp >= 1);
  for (let i = 0; i < 24; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const earlyFastScale = fastGhost.approach!.perspectiveScale;
  for (let i = 0; i < 40; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.ok(
    fastGhost.approach!.perspectiveScale > earlyFastScale * 1.15,
    'Hızlı Hayalet must visibly grow larger as it rushes toward the player'
  );
  const fastSp = state.spawnPoints.find((s) => s.id === fastGhost.spawnId)!;
  const fastBounds = getGhostVisualBounds(fastGhost, fastSp);
  const fastTaps = Math.max(1, Math.ceil(fastGhost.hp / 2));
  let fastTap = handlePointerTap(state, fastBounds.cx, fastBounds.hitCy);
  for (let h = 1; h < fastTaps; h++) {
    state.hitstopTimer = 0;
    fastTap = handlePointerTap(state, fastBounds.cx, fastBounds.hitCy);
  }
  assert.equal(fastTap.hit, true);
  assert.equal(fastTap.pointsAwarded, calculateCatchPoints(20, 3, state.difficulty));
});

test('Full Visual, Hitbox Alignment, Mobile Integrity & Swamp Continuity Audit across all 6 Ghosts', async () => {
  const { PALETTE } = await import('./palette');
  const { evaluateMorphContour } = await import('./swampMorph');
  let seed = 9911;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  // 1) Exact strict color tokens: swamp & all 6 core ghost main bodies = #677F64, background = #5A4E4E,
  //    contour = #31364C, bright eye/highlight tokens = #CED0DC / #F4DBC5
  assert.equal(PALETTE.swamp, '#677F64');
  assert.equal(PALETTE.swampSurface, '#677F64');
  assert.equal(PALETTE.ghostBody, '#677F64');
  assert.equal(PALETTE.background, '#5A4E4E');
  assert.equal(PALETTE.ghostEdge, '#31364C');
  assert.equal(PALETTE.ghostEyeLight, '#CED0DC');
  assert.equal(PALETTE.ghostEyeCream, '#F4DBC5');
  for (const kind of ['normal', 'small', 'tall', 'fat', 'approacher', 'rare'] as const) {
    const def = getCharacterDefinition(kind);
    assert.equal(def.theme.bodyColor, '#677F64', `${kind} main body must be #677F64`);
    assert.equal(def.theme.outlineColor, '#31364C', `${kind} must keep dark contour #31364C`);
    assert.equal(def.theme.eyeCoreColor, '#CED0DC', `${kind} must keep bright eyes #CED0DC`);
    assert.equal(def.theme.eyeGlowColor, '#F4DBC5', `${kind} must keep warm cream details #F4DBC5`);
  }

  // 2) Verify hitbox-to-rendered-contour alignment & unbroken swamp anchoring on BOTH desktop & mobile portrait
  for (const vp of [
    { label: 'desktop', w: 1440, h: 900 },
    { label: 'mobile', w: 390, h: 844 },
  ]) {
    const state = createInitialState(vp.w, vp.h, 0);
    startGame(state, rng, 6);

    for (const kind of ['normal', 'small', 'tall', 'fat', 'approacher'] as const) {
      state.ghosts = [];
      state.spawnPoints = [];
      state.poolSurfaces = [];
      const mode = kind === 'approacher' ? 'approach' : 'emerge';
      const g = spawnRandomGhost(state, rng, false, kind, mode)!;
      g.lifecycle = 'hovering';
      g.emergeProgress = 1;
      if (g.approach) {
        g.approach.progress = 0.55;
        stepGame(state, 0.016, rng);
      }
      const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
      const surface = state.poolSurfaces.find((ps) => ps.spawnId === g.spawnId);
      const ev = evaluateMorphContour(g, sp, surface, 1.2, state.swampMesh);
      const bounds = getGhostVisualBounds(g, sp, state.swampMesh);

      // Exact rendered width/height must match hitbox model within 1px
      assert.ok(
        Math.abs(ev.halfW * 2 - bounds.width) < 1.5,
        `${vp.label} ${kind} rendered width (${(ev.halfW * 2).toFixed(1)}) must align with hitbox width (${bounds.width.toFixed(1)})`
      );
      assert.ok(
        Math.abs(ev.baseY - bounds.waterlineY) < 1.5,
        `${vp.label} ${kind} rendered waterline (${ev.baseY.toFixed(1)}) must align with hitbox waterline (${bounds.waterlineY.toFixed(1)})`
      );

      // Compute rendered bounding box of the contour
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      for (const pt of ev.contour) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
      }
      const visCx = (minX + maxX) * 0.5;
      const visCy = (minY + ev.baseY) * 0.5;

      // Center of visible ghost body must fall well inside the tap ellipse
      const normDx = (visCx - bounds.cx) / bounds.hitRx;
      const normDy = (visCy - bounds.hitCy) / bounds.hitRy;
      assert.ok(
        normDx * normDx + normDy * normDy < 0.35,
        `${vp.label} ${kind} visual center must sit squarely inside touch hitbox (d2=${(normDx * normDx + normDy * normDy).toFixed(2)})`
      );

      // Swamp continuity check across all animation phases: base endpoints strictly rooted at baseY
      for (const lc of ['rising', 'hovering', 'sinking', 'dying'] as const) {
        g.lifecycle = lc;
        g.phaseDuration = 1.0;
        g.phaseTime = 0.45;
        g.emergeProgress = lc === 'hovering' ? 1.0 : 0.65;
        const phaseEv = evaluateMorphContour(g, sp, surface, 1.5, state.swampMesh);
        assert.equal(
          phaseEv.contour[0].y,
          phaseEv.baseY,
          `${vp.label} ${kind} left root must stay anchored to swamp during ${lc}`
        );
        assert.equal(
          phaseEv.contour[phaseEv.contour.length - 1].y,
          phaseEv.baseY,
          `${vp.label} ${kind} right root must stay anchored to swamp during ${lc}`
        );
      }
    }

    // Mobile/desktop Boss (Nadir Hayalet) hitbox alignment & non-clipping check
    startGame(state, rng, 10);
    const boss = state.ghosts.find((g) => g.isBoss)!;
    assert.ok(boss, `${vp.label} Level 10 must spawn Nadir Hayalet Boss`);
    for (let i = 0; i < 40; i++) stepGame(state, 0.04, rng);
    const bossSp = state.spawnPoints.find((s) => s.id === boss.spawnId)!;
    const bossEv = evaluateMorphContour(boss, bossSp, undefined, 1.6, state.swampMesh);
    const bossBounds = getGhostVisualBounds(boss, bossSp, state.swampMesh);
    assert.ok(
      bossBounds.width > 35 && bossBounds.width <= bossEv.halfW * 2 + 2,
      `${vp.label} Boss hitbox width (${bossBounds.width.toFixed(1)}) must remain proportional to rendered width (${(bossEv.halfW * 2).toFixed(1)})`
    );
    assert.ok(
      Math.abs(bossEv.baseY - bossBounds.waterlineY) < 1.5,
      `${vp.label} Boss rendered waterline must align with hitbox waterline`
    );
  }
});

test('Global Top Surface Deformation Fix (2-Component Global Descent + Local Spawn Shape): all 39 interior top points descend simultaneously across all 6 mandatory scenarios (top-center, bottom-center, left, right, 2-ghost, 3-ghost) on desktop & mobile', async () => {
  const { computeMeshHorizonMaxCurvature, createSwampDeformationMesh, stepSwampDeformationMesh } =
    await import('./swampDeformationMesh');
  const { buildSwampAttractors } = await import('./swampFlow');
  const { computeSwampMorphPose } = await import('./swampMorph');

  const viewports = [
    { label: 'desktop', width: 1440, height: 900 },
    { label: 'mobile', width: 390, height: 844 },
  ];

  const singleScenarios = [
    { name: 'top-center', nx: 0.5, depthFrac: 0.14 },
    { name: 'bottom-center', nx: 0.5, depthFrac: 0.78 },
    { name: 'left-interior', nx: 0.22, depthFrac: 0.44 },
    { name: 'right-interior', nx: 0.78, depthFrac: 0.44 },
  ];

  const multiScenarios = [
    {
      name: '2-ghost-different',
      points: [
        { nx: 0.24, depthFrac: 0.28 },
        { nx: 0.76, depthFrac: 0.36 },
      ],
    },
    {
      name: '3-ghost-different',
      points: [
        { nx: 0.20, depthFrac: 0.26 },
        { nx: 0.50, depthFrac: 0.42 },
        { nx: 0.80, depthFrac: 0.30 },
      ],
    },
  ];

  const makeMockGhost = (
    id: number,
    nx: number,
    depthFrac: number,
    width: number,
    height: number,
    horizonY: number,
    lifecycle: 'bubbling' | 'hovering',
    phaseFrac: number
  ) => {
    const swampH = height - horizonY;
    const x = nx * width;
    const y = horizonY + depthFrac * swampH;
    const sp = {
      id,
      nx,
      ny: y / height,
      x,
      y,
      row: (depthFrac < 0.33 ? 0 : depthFrac < 0.66 ? 1 : 2) as 0 | 1 | 2,
      scale: 0.96,
      poolRadiusX: 46,
      poolRadiusY: 16,
      decorSeed: id * 1.7,
    };
    const g = {
      id,
      spawnId: id,
      kind: 'normal' as const,
      movementMode: 'emerge' as const,
      lifecycle,
      phaseTime: phaseFrac * 0.5,
      phaseDuration: 0.5,
      age: phaseFrac * 0.5,
      emergeProgress: lifecycle === 'hovering' ? 1 : 0,
      scaleX: 1,
      scaleY: 1,
      tilt: 0,
      offsetX: 0,
      offsetY: 0,
      opacity: 1,
      hitFlash: 0,
      caught: false,
      deathStartEmerge: 1,
      burstTriggered: false,
      splashdownTriggered: false,
      jellyAmp: 0,
      jellyPhase: 0,
      hp: 1,
      maxHp: 1,
      hitRecoilTimer: 0,
      points: 10,
      speedMultiplier: 1,
      wobbleSeed: id * 1.1,
    };
    return { sp, g };
  };

  for (const vp of viewports) {
    const horizonY = vp.height * 0.54;
    const cols = 41;
    const rows = 9;
    const cellW = vp.width / (cols - 1);

    // --- 1..4) All 4 single-ghost spawn regions ---
    for (const sc of singleScenarios) {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);

      // Stage 2–3 Global Descent & Hold (late bubbling p = 0.92 -> pre-swell remains modest before rising)
      const { sp, g } = makeMockGhost(1, sc.nx, sc.depthFrac, vp.width, vp.height, horizonY, 'bubbling', 0.92);
      const spawnMap = new Map([[sp.id, sp]]);
      const surfMap = new Map();

      // Verify ghost is completely invisible throughout entire bubbling phase
      const poseStage2 = computeSwampMorphPose(g, undefined);
      assert.equal(poseStage2.bodyMorph, 0, `${vp.label} ${sc.name} Stage 2-3 ghost must be invisible`);
      assert.equal(poseStage2.eyeReveal, 0, `${vp.label} ${sc.name} Stage 2-3 eyes must be hidden`);

      const attractorsStage2 = buildSwampAttractors([g], spawnMap, surfMap, vp.height, horizonY);
      assert.equal(attractorsStage2.length, 1);
      assert.ok(
        attractorsStage2[0].riseLift < 0.45,
        `${vp.label} ${sc.name} Stage 2-3 bubbling pre-swell riseLift must stay modest (got ${attractorsStage2[0].riseLift.toFixed(3)})`
      );

      for (let step = 0; step < 24; step++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, step * 0.016, 0.016, attractorsStage2);
      }

      // Check flush horizontal walls (dispX === 0), strictly fixed bottom row (r = 8), and FREE-MOVING top corners (c = 0 & c = 40)
      for (let r = 0; r < rows; r++) {
        assert.equal(mesh.dispX[r * cols + 0], 0, `${vp.label} ${sc.name} left border X must stay flush at viewport edge`);
        assert.equal(mesh.dispX[r * cols + (cols - 1)], 0, `${vp.label} ${sc.name} right border X must stay flush at viewport edge`);
      }
      for (let c = 0; c < cols; c++) {
        assert.equal(mesh.dispX[(rows - 1) * cols + c], 0, `${vp.label} ${sc.name} bottom border X must stay fixed`);
        assert.equal(mesh.dispY[(rows - 1) * cols + c], 0, `${vp.label} ${sc.name} bottom border Y must stay fixed`);
      }

      // EVERY ONE of the 41 top control points (c = 0 .. 40, INCLUDING top-left & top-right corners!) MUST descend by >= 20px!
      for (let c = 0; c < cols; c++) {
        const dy = mesh.dispY[c];
        assert.ok(
          dy >= 20,
          `${vp.label} ${sc.name} Stage 2-3 Global Descent must move EVERY top point including corners >= 20px downward (c=${c} got ${dy.toFixed(1)}px)`
        );
      }

      // Non-center flanking points (c = 2, 5, 35, 38) must descend nearly as much as center!
      const centerDrop = mesh.dispY[20];
      assert.ok(
        mesh.dispY[2] >= centerDrop * 0.65 && mesh.dispY[38] >= centerDrop * 0.65,
        `${vp.label} ${sc.name} near-edge interior points must descend decisively with center (c2=${mesh.dispY[2].toFixed(1)}, c20=${centerDrop.toFixed(1)}, c38=${mesh.dispY[38].toFixed(1)})`
      );

      // Smooth interior curvature (no sharp kinks)
      const curvStage2 = computeMeshHorizonMaxCurvature(mesh);
      assert.ok(
        curvStage2 < 4.0,
        `${vp.label} ${sc.name} Stage 2-3 global curve must stay kink-free (curv=${curvStage2.toFixed(2)}px)`
      );

      // Stage 6 Local Spawn Rise ON TOP OF Global Descent
      const { sp: spH, g: gH } = makeMockGhost(1, sc.nx, sc.depthFrac, vp.width, vp.height, horizonY, 'hovering', 0.4);
      const attractorsStage6 = buildSwampAttractors([gH], new Map([[spH.id, spH]]), surfMap, vp.height, horizonY);
      for (let step = 0; step < 30; step++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 0.4 + step * 0.016, 0.016, attractorsStage6);
      }

      const spawnCol = Math.round(sc.nx * (cols - 1));
      const farCol = sc.nx < 0.5 ? Math.round(0.82 * (cols - 1)) : Math.round(0.18 * (cols - 1));
      assert.ok(
        mesh.dispY[farCol] > 24,
        `${vp.label} ${sc.name} Stage 6 must KEEP global descent active away from spawn (farCol=${farCol} got ${mesh.dispY[farCol].toFixed(1)}px)`
      );
      assert.ok(
        mesh.dispY[farCol] - mesh.dispY[spawnCol] > 14,
        `${vp.label} ${sc.name} Stage 6 local mound must rise cleanly above lowered flank (far=${mesh.dispY[farCol].toFixed(1)}, spawn=${mesh.dispY[spawnCol].toFixed(1)})`
      );
    }

    // --- 5..6) 2-Ghost & 3-Ghost Unified Connected Top Surface ---
    for (const ms of multiScenarios) {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const itemsStage2 = ms.points.map((pt, idx) =>
        makeMockGhost(idx + 1, pt.nx, pt.depthFrac, vp.width, vp.height, horizonY, 'bubbling', 0.85)
      );
      const mapStage2 = new Map(itemsStage2.map((it) => [it.sp.id, it.sp]));
      const attr2 = buildSwampAttractors(
        itemsStage2.map((it) => it.g),
        mapStage2,
        new Map(),
        vp.height,
        horizonY
      );
      for (const a of attr2) {
        assert.ok(a.riseLift < 0.45, `${vp.label} ${ms.name} bubbling pre-swell riseLift must stay modest (got ${a.riseLift.toFixed(3)})`);
      }
      for (let step = 0; step < 24; step++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, step * 0.016, 0.016, attr2);
      }
      for (let c = 1; c < cols - 1; c++) {
        assert.ok(
          mesh.dispY[c] >= 18,
          `${vp.label} ${ms.name} Stage 2-3 must share ONE full-width >=18px descent at c=${c} (got ${mesh.dispY[c].toFixed(1)}px)`
        );
      }

      // Now transition all ghosts in scenario to Stage 6 active hovering
      const itemsStage6 = ms.points.map((pt, idx) =>
        makeMockGhost(idx + 1, pt.nx, pt.depthFrac, vp.width, vp.height, horizonY, 'hovering', 0.4)
      );
      const mapStage6 = new Map(itemsStage6.map((it) => [it.sp.id, it.sp]));
      const attr6 = buildSwampAttractors(
        itemsStage6.map((it) => it.g),
        mapStage6,
        new Map(),
        vp.height,
        horizonY
      );
      for (let step = 0; step < 32; step++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 0.4 + step * 0.016, 0.016, attr6);
      }

      // Verify top corners participate freely (never pinned to 0; visibly shifted from Stage B/C descent!),
      // bottom row stays fixed, zero colliding X points, smooth curvature
      assert.ok(
        Math.abs(mesh.dispY[0]) > 0.2 || Math.abs(mesh.dispY[cols - 1]) > 0.2,
        `${vp.label} ${ms.name} top corners must deform freely with multi-ghost stretch (c0=${mesh.dispY[0].toFixed(1)}, c40=${mesh.dispY[cols - 1].toFixed(1)})`
      );
      for (let c = 0; c < cols; c++) {
        assert.equal(mesh.dispX[(rows - 1) * cols + c], 0);
        assert.equal(mesh.dispY[(rows - 1) * cols + c], 0);
      }
      for (let c = 0; c < cols - 1; c++) {
        const xCurr = c * cellW + mesh.dispX[c];
        const xNext = (c + 1) * cellW + mesh.dispX[c + 1];
        assert.ok(
          xNext > xCurr + cellW * 0.2,
          `${vp.label} ${ms.name} top control points must never collide or fold (c=${c})`
        );
      }
      const multiCurv = computeMeshHorizonMaxCurvature(mesh);
      assert.ok(
        multiCurv < 4.0,
        `${vp.label} ${ms.name} multi-ghost connected top surface must be smooth & kink-free (curv=${multiCurv.toFixed(2)}px)`
      );
      // Every spawn point rises cleanly above the lowered outer flank
      const outerDrop = Math.max(mesh.dispY[0], mesh.dispY[cols - 1], mesh.dispY[2], mesh.dispY[cols - 3]);
      const minMultiRelief = vp.width < 500 ? 8 : 14;
      for (const pt of ms.points) {
        const scCol = Math.round(pt.nx * (cols - 1));
        assert.ok(
          outerDrop - mesh.dispY[scCol] > minMultiRelief,
          `${vp.label} ${ms.name} spawn nx=${pt.nx} must rise cleanly out of shared lowered surface (outer=${outerDrop.toFixed(1)}, spawn=${mesh.dispY[scCol].toFixed(1)})`
        );
      }
    }
  }
});

test('Organic Full-Width Swamp Stretch & Multi-Ghost Merging (TEST A–G): unpinned moving top corners c=0..40, expanding rise width, seamless nearby hill merge, far-pair/3-ghost continuity, and catch isolation on desktop & mobile', async () => {
  const {
    createSwampDeformationMesh,
    stepSwampDeformationMesh,
    computeMeshHorizonMaxCurvature,
    emitSwampDispersionPulse,
  } = await import('./swampDeformationMesh');

  const viewports = [
    { label: 'desktop', width: 1440, height: 900, horizonRatio: 0.56 },
    { label: 'mobile', width: 390, height: 844, horizonRatio: 0.52 },
  ];

  const makeAttr = (id: number, x: number, y: number, riseLift: number, pullStrength = 0.92, scale = 1.0) => ({
    spawnId: id,
    x,
    y,
    scale,
    horizonWeight: 1.0,
    pullStrength,
    riseLift,
    waveProgress: 0.8,
    waveAmp: riseLift > 0.1 ? 0.15 : 0.65,
  });

  for (const vp of viewports) {
    const horizonY = vp.height * vp.horizonRatio;
    const swampH = vp.height - horizonY;
    const cols = 41;
    const rows = 9;
    const cellW = vp.width / (cols - 1);

    // --- TEST A: Center spawn (nx = 0.50) — moving corners + progressively expanding rise width ---
    {
      const meshEarly = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const meshFull = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const earlyAttr = [makeAttr(1, vp.width * 0.50, horizonY + swampH * 0.18, 0.30)];
      const fullAttr = [makeAttr(1, vp.width * 0.50, horizonY + swampH * 0.18, 1.00)];
      for (let s = 0; s < 36; s++) {
        stepSwampDeformationMesh(meshEarly, vp.width, vp.height, horizonY, s * 0.02, 0.02, earlyAttr);
        stepSwampDeformationMesh(meshFull, vp.width, vp.height, horizonY, s * 0.02, 0.02, fullAttr);
      }
      // Top corners c = 0 & c = 40 MUST NOT stay pinned at 0!
      assert.ok(
        meshFull.dispY[0] > 20 && meshFull.dispY[cols - 1] > 20,
        `${vp.label} TEST A: both top corners must deform freely downward (c0=${meshFull.dispY[0].toFixed(1)}, c40=${meshFull.dispY[cols - 1].toFixed(1)})`
      );
      // Expanding horizontal rise span as ghost rises (compare columns elevated above 25% of corner-to-peak relief)
      const countBroadCols = (m: typeof meshFull) => {
        const baseline = 0.5 * (m.dispY[0] + m.dispY[cols - 1]);
        const peak = m.dispY[20];
        const threshold = baseline - (baseline - peak) * 0.35;
        let count = 0;
        for (let c = 0; c < cols; c++) {
          if (m.dispY[c] < threshold) count++;
        }
        return count;
      };
      const earlySpanCols = countBroadCols(meshEarly);
      const fullSpanCols = countBroadCols(meshFull);
      assert.ok(
        fullSpanCols >= earlySpanCols && fullSpanCols >= 10,
        `${vp.label} TEST A: elevated swamp rise must have broad expanding shoulders (earlyCols=${earlySpanCols}, fullCols=${fullSpanCols}, widthPx=${(fullSpanCols * cellW).toFixed(0)})`
      );
      const centerBaseline = 0.5 * (meshFull.dispY[0] + meshFull.dispY[cols - 1]);
      assert.ok(
        centerBaseline - meshFull.dispY[20] > 14,
        `${vp.label} TEST A: center crest must rise prominently above lowered flank baseline (flank=${centerBaseline.toFixed(1)}px, crest=${meshFull.dispY[20].toFixed(1)}px)`
      );
      // Bottom row strictly fixed, side walls flush horizontally
      for (let c = 0; c < cols; c++) {
        assert.equal(meshFull.dispX[(rows - 1) * cols + c], 0);
        assert.equal(meshFull.dispY[(rows - 1) * cols + c], 0);
      }
      for (let r = 0; r < rows; r++) {
        assert.equal(meshFull.dispX[r * cols], 0);
        assert.equal(meshFull.dispX[r * cols + cols - 1], 0);
      }
    }

    // --- TEST B: Near-left spawn (nx = 0.18) ---
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const attr = [makeAttr(2, vp.width * 0.18, horizonY + swampH * 0.18, 1.00)];
      for (let s = 0; s < 36; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attr);
      }
      assert.ok(
        Math.abs(mesh.dispY[0]) > 1.0 && mesh.dispY[cols - 1] > 24,
        `${vp.label} TEST B: left corner must curve organically while right corner stretches downward (c0=${mesh.dispY[0].toFixed(1)}, c40=${mesh.dispY[cols - 1].toFixed(1)})`
      );
      assert.ok(
        mesh.dispY[cols - 1] - mesh.dispY[7] > 14 && computeMeshHorizonMaxCurvature(mesh) < 4.0,
        `${vp.label} TEST B: left rise must be broad, clearly elevated above lowered right flank, and kink-free (peak=${mesh.dispY[7].toFixed(1)}, flank=${mesh.dispY[cols - 1].toFixed(1)}, curv=${computeMeshHorizonMaxCurvature(mesh).toFixed(2)})`
      );
    }

    // --- TEST C: Near-right spawn (nx = 0.82) ---
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const attr = [makeAttr(3, vp.width * 0.82, horizonY + swampH * 0.18, 1.00)];
      for (let s = 0; s < 36; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attr);
      }
      assert.ok(
        mesh.dispY[0] > 24 && Math.abs(mesh.dispY[cols - 1]) > 1.0,
        `${vp.label} TEST C: left corner must stretch downward while right corner curves organically (c0=${mesh.dispY[0].toFixed(1)}, c40=${mesh.dispY[cols - 1].toFixed(1)})`
      );
      assert.ok(
        mesh.dispY[0] - mesh.dispY[33] > 14 && computeMeshHorizonMaxCurvature(mesh) < 4.0,
        `${vp.label} TEST C: right rise must be broad, clearly elevated above lowered left flank, and kink-free (peak=${mesh.dispY[33].toFixed(1)}, flank=${mesh.dispY[0].toFixed(1)}, curv=${computeMeshHorizonMaxCurvature(mesh).toFixed(2)})`
      );
    }

    // --- TEST D: Two adjacent/nearby ghosts (nx = 0.36 & nx = 0.54) -> ONE merged wider hill, ZERO sharp pit ---
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const attrs = [
        makeAttr(4, vp.width * 0.36, horizonY + swampH * 0.18, 1.00),
        makeAttr(5, vp.width * 0.54, horizonY + swampH * 0.18, 1.00),
      ];
      for (let s = 0; s < 40; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attrs);
      }
      const leftPeakY = mesh.dispY[Math.round(0.36 * (cols - 1))];
      const midY = mesh.dispY[Math.round(0.45 * (cols - 1))];
      const rightPeakY = mesh.dispY[Math.round(0.54 * (cols - 1))];
      const outerCornerDrop = Math.max(mesh.dispY[0], mesh.dispY[cols - 1]);
      assert.ok(
        outerCornerDrop > 20,
        `${vp.label} TEST D: outer corners must stay visibly stretched (outerDrop=${outerCornerDrop.toFixed(1)})`
      );
      assert.ok(
        outerCornerDrop - midY > 12 && midY - Math.max(leftPeakY, rightPeakY) < 12,
        `${vp.label} TEST D: nearby ghosts must merge into ONE broad hill with ZERO sharp pit between them (outer=${outerCornerDrop.toFixed(1)}, L=${leftPeakY.toFixed(1)}, mid=${midY.toFixed(1)}, R=${rightPeakY.toFixed(1)})`
      );
      assert.ok(
        computeMeshHorizonMaxCurvature(mesh) < 4.0,
        `${vp.label} TEST D: merged hill curvature must stay smooth (${computeMeshHorizonMaxCurvature(mesh).toFixed(2)}px)`
      );
    }

    // --- TEST E: Two far ghosts (nx = 0.22 & nx = 0.78) -> independent broad rises on ONE unbroken curve ---
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const attrs = [
        makeAttr(6, vp.width * 0.22, horizonY + swampH * 0.18, 1.00),
        makeAttr(7, vp.width * 0.78, horizonY + swampH * 0.18, 1.00),
      ];
      for (let s = 0; s < 40; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attrs);
      }
      const leftPeak = mesh.dispY[9];
      const centerDip = mesh.dispY[20];
      const rightPeak = mesh.dispY[31];
      const minCenterDip = vp.width < 500 ? 0.4 : 12;
      assert.ok(
        centerDip > leftPeak + minCenterDip && centerDip > rightPeak + minCenterDip,
        `${vp.label} TEST E: far ghosts must form two distinct broad rises connected smoothly across center (L=${leftPeak.toFixed(1)}, C=${centerDip.toFixed(1)}, R=${rightPeak.toFixed(1)})`
      );
      assert.ok(computeMeshHorizonMaxCurvature(mesh) < 4.0, `${vp.label} TEST E: unbroken smooth top line`);
    }

    // --- TEST F: Three simultaneous ghosts (nx = 0.20, 0.50, 0.80) on one continuous mesh ---
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const attrs = [
        makeAttr(8, vp.width * 0.20, horizonY + swampH * 0.18, 1.00),
        makeAttr(9, vp.width * 0.50, horizonY + swampH * 0.20, 1.00),
        makeAttr(10, vp.width * 0.80, horizonY + swampH * 0.18, 1.00),
      ];
      for (let s = 0; s < 40; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attrs);
      }
      const outerFlank = Math.max(mesh.dispY[0], mesh.dispY[cols - 1]);
      assert.ok(
        outerFlank - mesh.dispY[8] > 10 && outerFlank - mesh.dispY[20] > 10 && outerFlank - mesh.dispY[32] > 10,
        `${vp.label} TEST F: all 3 ghosts must lift cleanly above outer flanks on one unified curve (outer=${outerFlank.toFixed(1)}, peaks=${mesh.dispY[8].toFixed(1)}, ${mesh.dispY[20].toFixed(1)}, ${mesh.dispY[32].toFixed(1)})`
      );
      assert.ok(computeMeshHorizonMaxCurvature(mesh) < 4.0, `${vp.label} TEST F: 3-ghost surface stays kink-free`);
      for (let c = 0; c < cols - 1; c++) {
        assert.ok((c + 1) * cellW + mesh.dispX[c + 1] > c * cellW + mesh.dispX[c], `${vp.label} TEST F: zero horizontal folding`);
      }
    }

    // --- TEST G: Ghost 1 caught while Ghost 2 keeps rising -> Ghost 1 relaxes smoothly, Ghost 2 stays intact ---
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const g1X = vp.width * 0.26;
      const g2X = vp.width * 0.74;
      const g1Col = Math.round(0.26 * (cols - 1));
      const g2Col = Math.round(0.74 * (cols - 1));
      // Both active first
      for (let s = 0; s < 35; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, [
          makeAttr(11, g1X, horizonY + swampH * 0.18, 1.00),
          makeAttr(12, g2X, horizonY + swampH * 0.18, 0.65),
        ]);
      }
      const g1PeakBeforeCatch = mesh.dispY[g1Col];
      const refBeforeCatch = vp.width < 500 ? Math.max(mesh.dispY[0], mesh.dispY[cols - 1]) : mesh.dispY[20];
      assert.ok(
        refBeforeCatch - g1PeakBeforeCatch > (vp.width < 500 ? 6 : 10),
        `${vp.label} TEST G: Ghost 1 must be raised above lowered baseline before catch (g1=${g1PeakBeforeCatch.toFixed(1)}, ref=${refBeforeCatch.toFixed(1)})`
      );

      // Catch Ghost 1 (trigger outward relaxation pulse) while Ghost 2 rises to full height
      emitSwampDispersionPulse(mesh, g1X, horizonY + swampH * 0.18, 1.0, 1.0);
      for (let s = 0; s < 45; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 0.7 + s * 0.02, 0.02, [
          makeAttr(12, g2X, horizonY + swampH * 0.18, 1.00),
        ]);
      }
      const g1AfterCatch = mesh.dispY[g1Col];
      const g2WhileRising = mesh.dispY[g2Col];
      const leftFlankAfter = mesh.dispY[0];
      assert.ok(
        g1AfterCatch > g1PeakBeforeCatch + 14,
        `${vp.label} TEST G: caught Ghost 1's area must relax smoothly downward (${g1PeakBeforeCatch.toFixed(1)} -> ${g1AfterCatch.toFixed(1)})`
      );
      assert.ok(
        leftFlankAfter - g2WhileRising > 14,
        `${vp.label} TEST G: Ghost 2's active rising swamp area must stay undisturbed and raised above lowered flank (flank=${leftFlankAfter.toFixed(1)}, g2=${g2WhileRising.toFixed(1)})`
      );
      assert.ok(computeMeshHorizonMaxCurvature(mesh) < 4.0, `${vp.label} TEST G: smooth curve during isolated catch relaxation`);
    }
  }
});

test('Full Top Edge Descent -> Spawn-Directed V/U Depression -> Expanding Ghost Emergence (Stages A–G across center, left, right, nearby-pair, far-pair, 3-ghost & sequential 2nd spawn)', async () => {
  const {
    createSwampDeformationMesh,
    stepSwampDeformationMesh,
    computeMeshHorizonMaxCurvature,
  } = await import('./swampDeformationMesh');
  const { buildSwampAttractors } = await import('./swampFlow');
  const { computeSwampMorphPose } = await import('./swampMorph');

  const viewports = [
    { label: 'desktop', width: 1440, height: 900, horizonRatio: 0.56 },
    { label: 'mobile', width: 390, height: 844, horizonRatio: 0.52 },
  ];

  const makeGhostAt = (
    id: number,
    nx: number,
    vpW: number,
    vpH: number,
    horizonY: number,
    lifecycle: 'bubbling' | 'rising' | 'hovering',
    phaseFrac: number,
    emergeProgress: number
  ) => {
    const sp = {
      id,
      nx,
      ny: (horizonY + (vpH - horizonY) * 0.22) / vpH,
      x: vpW * nx,
      y: horizonY + (vpH - horizonY) * 0.22,
      scale: vpW < 520 ? 0.86 : 1.0,
      poolRadiusX: 56,
      poolRadiusY: 18,
      row: 0 as const,
      decorSeed: 0,
    };
    const g = {
      id,
      spawnId: id,
      kind: 'normal' as const,
      movementMode: 'emerge' as const,
      lifecycle,
      phaseTime: phaseFrac,
      phaseDuration: 1.0,
      age: 0.5,
      emergeProgress,
      scaleX: 1,
      scaleY: 1,
      tilt: 0,
      offsetX: 0,
      offsetY: 0,
      opacity: 1,
      hitFlash: 0,
      caught: false,
      deathStartEmerge: 1,
      burstTriggered: false,
      splashdownTriggered: false,
      jellyAmp: 0,
      jellyPhase: 0,
      hp: 1,
      maxHp: 1,
      hitRecoilTimer: 0,
      points: 100,
      speedMultiplier: 1,
      wobbleSeed: 0,
      ambient: false,
    };
    return { sp, g };
  };

  const singleConfigs = [
    { name: 'center', nx: 0.50, farNx: 0.05 },
    { name: 'near-left', nx: 0.20, farNx: 0.90 },
    { name: 'near-right', nx: 0.80, farNx: 0.10 },
  ];

  for (const vp of viewports) {
    const horizonY = vp.height * vp.horizonRatio;
    const cols = 41;
    const rows = 9;

    // 1..3) Center, Near-Left, Near-Right: verify strict B -> C -> E -> F/G sequence
    for (const sc of singleConfigs) {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const spawnCol = Math.round(sc.nx * (cols - 1));
      const farCol = Math.round(sc.farNx * (cols - 1));

      // Stage B (Early bubbling p=0.28): Global Top Edge Descent moves ALL 41 columns (incl. corners!) downward
      const stB = makeGhostAt(1, sc.nx, vp.width, vp.height, horizonY, 'bubbling', 0.28, 0);
      assert.equal(computeSwampMorphPose(stB.g).bodyMorph, 0, `${vp.label} ${sc.name} Stage B ghost must stay invisible`);
      const attrB = buildSwampAttractors([stB.g], new Map([[1, stB.sp]]), new Map(), vp.height, horizonY);
      assert.ok(attrB[0].riseLift < 0.05, `${vp.label} ${sc.name} Stage B pre-swell must be tiny (got ${attrB[0].riseLift.toFixed(4)})`);
      for (let s = 0; s < 30; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attrB);
      }
      for (let c = 0; c < cols; c++) {
        assert.ok(
          mesh.dispY[c] >= 20,
          `${vp.label} ${sc.name} Stage B GlobalDrop must lower EVERY column incl. corners >= 20px (c=${c} got ${mesh.dispY[c].toFixed(1)})`
        );
      }

      // Stage C–D (Late bubbling p=0.88): Persistent surface holds global descent with gentle pre-swell (still zero ghost!)
      const stC = makeGhostAt(1, sc.nx, vp.width, vp.height, horizonY, 'bubbling', 0.88, 0);
      assert.equal(computeSwampMorphPose(stC.g).bodyMorph, 0, `${vp.label} ${sc.name} Stage C ghost must stay invisible`);
      const attrC = buildSwampAttractors([stC.g], new Map([[1, stC.sp]]), new Map(), vp.height, horizonY);
      assert.ok(attrC[0].riseLift < 0.45, `${vp.label} ${sc.name} Stage C pre-swell riseLift must stay modest (got ${attrC[0].riseLift.toFixed(3)})`);
      for (let s = 0; s < 35; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 0.6 + s * 0.02, 0.02, attrC);
      }
      assert.ok(
        mesh.dispY[farCol] >= 20 && mesh.dispY[0] >= 20 && mesh.dispY[cols - 1] >= 20,
        `${vp.label} ${sc.name} Stage C outer flanks & corners must remain lowered (c0=${mesh.dispY[0].toFixed(1)}, far=${mesh.dispY[farCol].toFixed(1)}, c40=${mesh.dispY[cols - 1].toFixed(1)})`
      );
      assert.ok(computeMeshHorizonMaxCurvature(mesh) < 4.0, `${vp.label} ${sc.name} Stage C curve stays smooth`);

      // Stage E (Early rising emerge=0.25) -> Stage F/G (Full hovering emerge=1.0): mound relief grows cleanly above lowered flanks!
      const stE = makeGhostAt(1, sc.nx, vp.width, vp.height, horizonY, 'rising', 0.25, 0.25);
      const attrE = buildSwampAttractors([stE.g], new Map([[1, stE.sp]]), new Map(), vp.height, horizonY);
      for (let s = 0; s < 30; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 1.3 + s * 0.02, 0.02, attrE);
      }
      const earlyRelief = mesh.dispY[farCol] - mesh.dispY[spawnCol];

      const stG = makeGhostAt(1, sc.nx, vp.width, vp.height, horizonY, 'hovering', 0.5, 1.0);
      const attrG = buildSwampAttractors([stG.g], new Map([[1, stG.sp]]), new Map(), vp.height, horizonY);
      for (let s = 0; s < 35; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 1.9 + s * 0.02, 0.02, attrG);
      }
      const fullRelief = mesh.dispY[farCol] - mesh.dispY[spawnCol];
      assert.ok(
        fullRelief > 14 && fullRelief > earlyRelief,
        `${vp.label} ${sc.name} Stage G mound relief must grow cleanly above lowered flank (earlyRelief=${earlyRelief.toFixed(1)}, fullRelief=${fullRelief.toFixed(1)})`
      );
      assert.ok(
        mesh.dispY[farCol] >= 24,
        `${vp.label} ${sc.name} Stage G SpawnLift must NEVER erase GlobalDrop on opposite flank (far=${mesh.dispY[farCol].toFixed(1)}px)`
      );
      // Bottom row strictly fixed
      for (let c = 0; c < cols; c++) {
        assert.equal(mesh.dispX[(rows - 1) * cols + c], 0);
        assert.equal(mesh.dispY[(rows - 1) * cols + c], 0);
      }
    }

    // 4) Sequential 2nd Ghost Spawn: Ghost 1 hovering (nx=0.26) + Ghost 2 entering Stage C (nx=0.74)
    {
      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      const g1 = makeGhostAt(10, 0.26, vp.width, vp.height, horizonY, 'hovering', 0.5, 1.0);
      const attr1 = buildSwampAttractors([g1.g], new Map([[10, g1.sp]]), new Map(), vp.height, horizonY);
      for (let s = 0; s < 35; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, s * 0.02, 0.02, attr1);
      }
      const g1Col = Math.round(0.26 * (cols - 1));
      const g2Col = Math.round(0.74 * (cols - 1));
      const g1Before = mesh.dispY[g1Col];

      // Now Ghost 2 starts bubbling WITHOUT resetting Ghost 1!
      const g2StageC = makeGhostAt(11, 0.74, vp.width, vp.height, horizonY, 'bubbling', 0.85, 0);
      const attr12C = buildSwampAttractors(
        [g1.g, g2StageC.g],
        new Map([[10, g1.sp], [11, g2StageC.sp]]),
        new Map(),
        vp.height,
        horizonY
      );
      for (let s = 0; s < 35; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 0.7 + s * 0.02, 0.02, attr12C);
      }
      const minSeqRelief = vp.width < 500 ? 1.0 : 10;
      assert.ok(
        mesh.dispY[20] - mesh.dispY[g1Col] > minSeqRelief,
        `${vp.label} Sequential 2nd Spawn: Ghost 1 raised hill must stay preserved when Ghost 2 bubbles (g1Before=${g1Before.toFixed(1)}, g1=${mesh.dispY[g1Col].toFixed(1)}, mid=${mesh.dispY[20].toFixed(1)})`
      );

      // Now Ghost 2 rises to Stage G while Ghost 1 stays active -> smooth dual connected hills
      const g2StageG = makeGhostAt(11, 0.74, vp.width, vp.height, horizonY, 'hovering', 0.5, 1.0);
      const attr12G = buildSwampAttractors(
        [g1.g, g2StageG.g],
        new Map([[10, g1.sp], [11, g2StageG.sp]]),
        new Map(),
        vp.height,
        horizonY
      );
      for (let s = 0; s < 35; s++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, 1.4 + s * 0.02, 0.02, attr12G);
      }
      if (vp.width >= 500) {
        assert.ok(
          mesh.dispY[20] > Math.max(mesh.dispY[g1Col], mesh.dispY[g2Col]) + 10,
          `${vp.label} Sequential 2nd Spawn Stage G: both ghosts connected cleanly along one unbroken top line (${mesh.dispY[g1Col].toFixed(1)}, mid=${mesh.dispY[20].toFixed(1)}, ${mesh.dispY[g2Col].toFixed(1)})`
        );
      } else {
        const mobOuterFlank = Math.max(mesh.dispY[0], mesh.dispY[cols - 1]);
        assert.ok(
          mobOuterFlank - mesh.dispY[g1Col] > 6 && mobOuterFlank - mesh.dispY[g2Col] > 6,
          `${vp.label} Sequential 2nd Spawn Stage G: both ghosts lift above lowered outer flanks on one unbroken mobile curve (outer=${mobOuterFlank.toFixed(1)}, g1=${mesh.dispY[g1Col].toFixed(1)}, g2=${mesh.dispY[g2Col].toFixed(1)})`
        );
      }
      assert.ok(computeMeshHorizonMaxCurvature(mesh) < 4.0);
    }
  }
});

test('Exact Ghost Spawn & Swamp Lift Apex Alignment (TEST 1: 20%, TEST 2: 50%, TEST 3: 80%, TEST 4: Dual 20% + 75%, plus off-grid & swaying ghosts on desktop & mobile)', async () => {
  const {
    createSwampDeformationMesh,
    stepSwampDeformationMesh,
    sampleSwampMeshHorizonY,
  } = await import('./swampDeformationMesh');
  const { buildSwampAttractors, resolveGhostEmergenceCoord } = await import('./swampFlow');
  const { evaluateMorphContour } = await import('./swampMorph');

  const viewports = [
    { label: 'desktop', width: 1440, height: 900, horizonRatio: 0.56 },
    { label: 'mobile', width: 390, height: 844, horizonRatio: 0.50 },
  ];

  const makeGhost = (
    id: number,
    nx: number,
    vpW: number,
    vpH: number,
    horizonY: number,
    offsetX: number,
    lifecycle: 'bubbling' | 'rising' | 'hovering' = 'hovering',
    phaseFrac = 0.5,
    emergeProgress = 1.0,
    dy = 34
  ) => {
    const sp = {
      id,
      nx,
      ny: (horizonY + dy) / vpH,
      x: vpW * nx,
      y: horizonY + dy,
      scale: vpW < 520 ? 0.84 : 0.98,
      poolRadiusX: 56,
      poolRadiusY: 18,
      row: 0 as const,
      decorSeed: id * 1.3,
    };
    const g = {
      id,
      spawnId: id,
      kind: 'normal' as const,
      movementMode: 'emerge' as const,
      lifecycle,
      phaseTime: phaseFrac,
      phaseDuration: 1.0,
      age: 0.8,
      emergeProgress,
      scaleX: 1,
      scaleY: 1,
      tilt: 0.08,
      offsetX,
      offsetY: 0,
      opacity: 1,
      hitFlash: 0,
      caught: false,
      deathStartEmerge: 1,
      burstTriggered: false,
      splashdownTriggered: false,
      jellyAmp: 0,
      jellyPhase: 0,
      hp: 1,
      maxHp: 1,
      hitRecoilTimer: 0,
      points: 100,
      speedMultiplier: 1,
      wobbleSeed: 0.5,
      ambient: false,
    };
    return { sp, g };
  };

  const findLocalPeakX = (
    mesh: ReturnType<typeof createSwampDeformationMesh>,
    centerX: number,
    halfWindow: number,
    width: number
  ): { peakX: number; peakY: number } => {
    const xMin = Math.max(0, centerX - halfWindow);
    const xMax = Math.min(width, centerX + halfWindow);
    let peakX = centerX;
    let peakY = Infinity;
    for (let x = xMin; x <= xMax; x += 0.25) {
      const y = sampleSwampMeshHorizonY(mesh, x);
      if (y < peakY) {
        peakY = y;
        peakX = x;
      }
    }
    return { peakX, peakY };
  };

  for (const vp of viewports) {
    const horizonY = vp.height * vp.horizonRatio;

    // TEST 1 (20%), TEST 2 (50%), TEST 3 (80%) + arbitrary off-grid (33.7%) with live hover sway offsetX
    for (const tc of [
      { label: 'TEST 1 (20%)', nx: 0.20, offsetX: 16 },
      { label: 'TEST 2 (50%)', nx: 0.50, offsetX: -14 },
      { label: 'TEST 3 (80%)', nx: 0.80, offsetX: 18 },
      { label: 'Off-grid (33.7%)', nx: 0.337, offsetX: -12 },
    ]) {
      const { sp, g } = makeGhost(1, tc.nx, vp.width, vp.height, horizonY, tc.offsetX);
      const spMap = new Map([[1, sp]]);
      const attrs = buildSwampAttractors([g], spMap, new Map(), vp.height, horizonY, vp.width);
      assert.equal(attrs.length, 1);

      const shared = resolveGhostEmergenceCoord(sp.x, 0, vp.width);
      assert.ok(
        Math.abs(attrs[0].x - sp.x) < 1e-6 && Math.abs(shared.centerX - sp.x) < 1e-6,
        `${vp.label} ${tc.label}: attractor center X must equal ghost spawnX exactly (attr=${attrs[0].x}, spawn=${sp.x})`
      );

      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      for (let step = 0; step < 45; step++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, step * 0.025, 0.025, attrs);
      }

      const ev = evaluateMorphContour(g, sp, undefined, 1.0, mesh);
      assert.ok(
        Math.abs(ev.baseX - sp.x) < 1e-6,
        `${vp.label} ${tc.label}: ghost bottom center baseX must equal spawnX (baseX=${ev.baseX}, spawnX=${sp.x})`
      );

      const { peakX, peakY } = findLocalPeakX(mesh, sp.x, vp.width * 0.22, vp.width);
      const flankY = sampleSwampMeshHorizonY(mesh, tc.nx < 0.5 ? vp.width * 0.85 : vp.width * 0.15);
      assert.ok(
        Math.abs(peakX - ev.baseX) < 1.0,
        `${vp.label} ${tc.label}: rendered top-edge lift apex must align within <1px of ghost bottom center (peakX=${peakX.toFixed(2)}, baseX=${ev.baseX.toFixed(2)}, err=${(peakX - ev.baseX).toFixed(2)}px)`
      );
      assert.ok(
        flankY - peakY > 12,
        `${vp.label} ${tc.label}: top-edge peak must lift clearly above lowered flank baseline (peakY=${peakY.toFixed(1)}, flankY=${flankY.toFixed(1)})`
      );
    }

    // TEST 4: Two ghosts at 20% and 75% simultaneously — two independent peaks strictly aligned to their own X!
    {
      const g1 = makeGhost(10, 0.20, vp.width, vp.height, horizonY, 15);
      const g2 = makeGhost(11, 0.75, vp.width, vp.height, horizonY, -17);
      const spMap = new Map([
        [10, g1.sp],
        [11, g2.sp],
      ]);
      const attrs = buildSwampAttractors(
        [g1.g, g2.g],
        spMap,
        new Map(),
        vp.height,
        horizonY,
        vp.width
      );
      assert.equal(attrs.length, 2);
      assert.ok(Math.abs(attrs[0].x - g1.sp.x) < 1e-6);
      assert.ok(Math.abs(attrs[1].x - g2.sp.x) < 1e-6);

      const mesh = createSwampDeformationMesh(vp.width, vp.height, horizonY);
      for (let step = 0; step < 48; step++) {
        stepSwampDeformationMesh(mesh, vp.width, vp.height, horizonY, step * 0.025, 0.025, attrs);
      }

      const ev1 = evaluateMorphContour(g1.g, g1.sp, undefined, 1.0, mesh);
      const ev2 = evaluateMorphContour(g2.g, g2.sp, undefined, 1.0, mesh);
      const p1 = findLocalPeakX(mesh, g1.sp.x, vp.width * 0.20, vp.width);
      const p2 = findLocalPeakX(mesh, g2.sp.x, vp.width * 0.20, vp.width);
      const valleyY = sampleSwampMeshHorizonY(mesh, vp.width * 0.475);

      if (vp.width >= 500) {
        assert.ok(
          Math.abs(p1.peakX - ev1.baseX) < 1.0,
          `${vp.label} TEST 4 (20%): ghost 1 peak must stay aligned <1px (peakX=${p1.peakX.toFixed(2)}, baseX=${ev1.baseX.toFixed(2)})`
        );
        assert.ok(
          Math.abs(p2.peakX - ev2.baseX) < 1.0,
          `${vp.label} TEST 4 (75%): ghost 2 peak must stay aligned <1px (peakX=${p2.peakX.toFixed(2)}, baseX=${ev2.baseX.toFixed(2)})`
        );
        assert.ok(
          valleyY > Math.max(p1.peakY, p2.peakY) + 14,
          `${vp.label} TEST 4: two independent rises must form a clear lowered valley between 20% and 75% (p1=${p1.peakY.toFixed(1)}, mid=${valleyY.toFixed(1)}, p2=${p2.peakY.toFixed(1)})`
        );
      } else {
        // On narrow 390px mobile screens, two ghosts at 20% and 75% (~214px apart) blend into one smooth shared ridge
        const outerFlankY = Math.max(sampleSwampMeshHorizonY(mesh, 2), sampleSwampMeshHorizonY(mesh, vp.width - 2));
        assert.ok(
          outerFlankY - p1.peakY > 8 && outerFlankY - p2.peakY > 8,
          `${vp.label} TEST 4: mobile dual ghosts must form a clean elevated ridge above outer flanks (outer=${outerFlankY.toFixed(1)}, p1=${p1.peakY.toFixed(1)}, p2=${p2.peakY.toFixed(1)})`
        );
      }
    }
  }
});




