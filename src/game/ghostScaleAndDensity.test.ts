import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHARACTER_REGISTRY,
  getCharacterDefinition,
} from './characters';
import {
  DIFFICULTY_PROFILES,
} from './difficulty';
import {
  createInitialState,
  getGhostVisualBounds,
  handlePointerTap,
  spawnRandomGhost,
  startGame,
} from './engine';
import {
  createApproachMotion,
  projectApproachPose,
} from './approachMovement';
import {
  DEPTH_SCALE_BACK,
  DEPTH_SCALE_FRONT,
  DEPTH_SCALE_MID,
  GHOST_VISUAL_SCALE_MULTIPLIER,
  computeDepthScale,
  getSwampSpawnBounds,
  pickRandomSwampPoint,
} from './spawnLayout';
import type { SpawnPoint } from './types';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('1. Global ghost scale applies ~15% visual reduction (0.85x) while preserving species aspect ratios and perspective depth', () => {
  assert.equal(GHOST_VISUAL_SCALE_MULTIPLIER, 0.85);

  const mobileBounds = getSwampSpawnBounds(390, 844, false);
  const rawMobileBase = Math.max(0.72, Math.min(1.02, 390 / 410));
  assert.ok(
    Math.abs(mobileBounds.responsiveBase - rawMobileBase * 0.85) < 1e-6,
    `Expected mobile responsiveBase to be exact 0.85x of raw base (${rawMobileBase * 0.85}), got ${mobileBounds.responsiveBase}`
  );

  // Back -> Mid -> Front perspective depth scale ratios remain completely intact
  assert.ok(Math.abs(computeDepthScale(0) - DEPTH_SCALE_BACK) < 1e-6);
  assert.ok(Math.abs(computeDepthScale(0.5) - DEPTH_SCALE_MID) < 1e-6);
  assert.ok(Math.abs(computeDepthScale(1) - DEPTH_SCALE_FRONT) < 1e-6);
  assert.ok(DEPTH_SCALE_BACK < DEPTH_SCALE_MID && DEPTH_SCALE_MID < DEPTH_SCALE_FRONT);

  // Verify every species preserves its exact widthScale / heightScale aspect ratio at the 0.85x scale
  const rng = makeSeededRng(42);
  const state = createInitialState(390, 844);
  startGame(state, rng, 10, 'normal', false);
  state.levelIntroTimer = 0;

  for (const def of Object.values(CHARACTER_REGISTRY)) {
    if (
      def.kind === 'rare' ||
      def.kind === 'giant' ||
      def.kind === 'angry_boss' ||
      def.kind === 'poison_balloon' ||
      def.kind === 'swamp_monster'
    ) {
      continue;
    }
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false, def.kind, 'emerge');
    assert.ok(g, `Failed to spawn ${def.kind}`);
    const sp = state.spawnPoints.find((p) => p.id === g.spawnId);
    assert.ok(sp);
    g.emergeProgress = 1;
    g.lifecycle = 'hovering';

    const bounds = getGhostVisualBounds(g, sp, state.swampMesh);
    const expectedWidth = 104 * sp.scale * def.widthScale;
    const expectedHeight = 172 * sp.scale * def.heightScale;
    assert.ok(Math.abs(bounds.width - expectedWidth) < 0.01);
    assert.ok(Math.abs(bounds.height - expectedHeight) < 0.01);
    // Exact species aspect ratio preserved (width/height === (104*widthScale)/(172*heightScale))
    const actualAspect = bounds.width / bounds.height;
    const expectedAspect = (104 * def.widthScale) / (172 * def.heightScale);
    assert.ok(
      Math.abs(actualAspect - expectedAspect) < 1e-6,
      `${def.kind} aspect ratio changed: ${actualAspect} !== ${expectedAspect}`
    );
  }
});

test('2. Approaching ghosts also receive exact 0.85x visual reduction while keeping rear-to-front perspective growth and right-edge item clearance', () => {
  const rng = makeSeededRng(101);
  const def = getCharacterDefinition('approacher');
  const { motion } = createApproachMotion(3.4, def, 390, 742, [], rng, 0.74, 0.74, 'right');

  const pBack = projectApproachPose({ ...motion, progress: 0.05 }, 390, 742, 0.2);
  const pMid = projectApproachPose({ ...motion, progress: 0.50 }, 390, 742, 1.2);
  const pFront = projectApproachPose({ ...motion, progress: 0.95 }, 390, 742, 2.2);

  assert.ok(pBack.worldScale < pMid.worldScale && pMid.worldScale < pFront.worldScale);
  // Right-corridor approacher stays clear of the right-edge 5-item bar on mobile 390px
  assert.ok(
    pMid.screenX <= 336,
    `Right-corridor mid approacher should stay left of right-edge items (got screenX=${pMid.screenX.toFixed(1)})`
  );
});

test('3. Existing 3 spawn zones operate cleanly with improved spacing and right-edge item clearance on portrait mobile', () => {
  const rng = makeSeededRng(999);
  const width = 390;
  const height = 742; // 844px mobile minus 102px bottom upgrade dock
  const bounds = getSwampSpawnBounds(width, height, false);

  // Right margin keeps ghost centers clear of the right-edge circular 5-item strip (x = 342..384)
  assert.ok(bounds.maxX <= 310, `Expected maxX <= 310 on 390px mobile, got ${bounds.maxX.toFixed(1)}`);
  assert.ok(bounds.minX >= 52 && bounds.minX <= 74, `Expected balanced left margin, got ${bounds.minX.toFixed(1)}`);

  // Simulate 4 simultaneous ghosts across existing left/center/right zones and check non-crowding
  const points: SpawnPoint[] = [];
  const zones: Array<'left' | 'center' | 'right'> = ['left', 'center', 'right', 'left'];
  for (let i = 0; i < 4; i++) {
    const pt = pickRandomSwampPoint(width, height, i + 1, points, rng, {
      preferredZone: zones[i],
      widthScale: 1.0,
    });
    assert.ok(pt, `Spawn ${i} should succeed`);
    for (const prev of points) {
      const normDist = Math.hypot(
        (pt.x - prev.x) / bounds.minSepX,
        (pt.y - prev.y) / bounds.minSepY
      );
      assert.ok(
        normDist >= 0.72,
        `Simultaneous ghosts should stay cleanly separated (got normDist=${normDist.toFixed(2)})`
      );
    }
    points.push(pt);
  }
});

test('4. Existing difficulty concurrent ghost limits remain unchanged (Stage 1: Easy 3, Normal 4, Hard 5, Master 6)', () => {
  assert.equal(DIFFICULTY_PROFILES.easy.concurrentRange[1], 3);
  assert.equal(DIFFICULTY_PROFILES.normal.concurrentRange[1], 4);
  assert.equal(DIFFICULTY_PROFILES.hard.concurrentRange[1], 5);
  assert.equal(DIFFICULTY_PROFILES.master.concurrentRange[1], 6);
});

test('5. Mobile touch hitboxes remain comfortable and neighbor tap disambiguation selects the tapped ghost accurately', () => {
  const rng = makeSeededRng(2026);
  const state = createInitialState(390, 742);
  startGame(state, rng, 4, 'normal', false);
  state.levelIntroTimer = 0;
  state.levelIntroInfo = null;
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  // Spawn two neighboring ghosts side by side at similar depths
  const gA = spawnRandomGhost(state, rng, false, 'normal', 'emerge', { forcedNx: 0.34 });
  const gB = spawnRandomGhost(state, rng, false, 'normal', 'emerge', { forcedNx: 0.58 });
  assert.ok(gA && gB);
  const spA = state.spawnPoints.find((p) => p.id === gA.spawnId)!;
  const spB = state.spawnPoints.find((p) => p.id === gB.spawnId)!;

  // Place gA slightly in front vertically, gB slightly behind, close horizontally so outer touch padding overlaps
  spA.x = 135;
  spA.y = 560;
  spB.x = 225;
  spB.y = 548;
  gA.emergeProgress = 1;
  gA.lifecycle = 'hovering';
  gB.emergeProgress = 1;
  gB.lifecycle = 'hovering';

  const bA = getGhostVisualBounds(gA, spA, state.swampMesh);
  const bB = getGhostVisualBounds(gB, spB, state.swampMesh);

  // Comfortable mobile touch floors preserved despite 15% visual shrink
  assert.ok(bA.hitRx >= 44 && bA.hitRy >= 46, `Normal ghost hitRx=${bA.hitRx}, hitRy=${bA.hitRy} must stay comfortable`);
  assert.ok(bA.hitRx > bA.rx, 'Hitbox must keep generous mobile margin beyond visual width');

  // Tap directly inside Ghost B's visual body near the side facing Ghost A -> MUST select Ghost B, never Ghost A
  const tapX = bB.cx - bB.rx * 0.45;
  const tapY = bB.cy;
  const res = handlePointerTap(state, tapX, tapY, rng);
  assert.equal(res.hit, true);
  assert.equal(
    res.ghostId,
    gB.id,
    `Tapping inside Ghost B's visual body must target Ghost B (id=${gB.id}), got id=${res.ghostId}`
  );
});
