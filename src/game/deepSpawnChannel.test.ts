import assert from 'node:assert/strict';
import test from 'node:test';
import { getCharacterDefinition } from './characters';
import { createInitialState, handlePointerTap, spawnBossForLevel, spawnRandomGhost, startGame, stepGame } from './engine';
import {
  computeMeshHorizonMaxCurvature,
  createGlobalSwampDeformation,
  sampleSwampMeshHorizonY,
  stepGlobalSwampDeformation,
} from './globalSwampDeformation';
import { getSwampHorizonRatio } from './spawnLayout';
import { buildSwampAttractors, resolveGhostBaseY } from './swampFlow';
import { evaluateMorphContour } from './swampMorph';
import type { GhostEntity, GhostKind, PoolSurfaceState, SpawnPoint } from './types';

function makeSpawnAndGhost(
  id: number,
  nx: number,
  depthBelowHorizonPx: number,
  width: number,
  height: number,
  horizonY: number,
  options?: {
    kind?: GhostKind;
    lifecycle?: GhostEntity['lifecycle'];
    emergeProgress?: number;
    phaseFrac?: number;
  }
): { sp: SpawnPoint; g: GhostEntity; baseY: number } {
  const kind = options?.kind ?? 'normal';
  const lifecycle = options?.lifecycle ?? 'hovering';
  const emergeProgress = options?.emergeProgress ?? (lifecycle === 'bubbling' ? 0 : 1);
  const phaseFrac = options?.phaseFrac ?? 0.5;
  const scale = width < 520 ? 0.80 : 0.96;
  const y = Math.min(height - 32, horizonY + depthBelowHorizonPx);

  const sp: SpawnPoint = {
    id,
    nx,
    ny: y / height,
    x: width * nx,
    y,
    row: depthBelowHorizonPx < 130 ? 0 : depthBelowHorizonPx < 240 ? 1 : 2,
    scale,
    poolRadiusX: Math.round(58 * scale),
    poolRadiusY: Math.round(18 * scale),
    decorSeed: id * 1.3,
  };

  const def = getCharacterDefinition(kind);
  const g: GhostEntity = {
    id,
    spawnId: id,
    kind,
    movementMode: 'emerge',
    lifecycle,
    phaseTime: 10 * phaseFrac,
    phaseDuration: 10,
    emergeProgress,
    age: 1.0,
    wobbleSeed: id * 0.7,
    offsetX: 0,
    offsetY: 0,
    scaleX: 1,
    scaleY: 1,
    tilt: 0,
    opacity: 1,
    points: def.points,
    hp: def.requiredHits,
    maxHp: def.requiredHits,
    hitRecoilTimer: 0,
    hitFlash: 0,
    caught: false,
    deathStartEmerge: 0,
    burstTriggered: false,
    splashdownTriggered: false,
    jellyAmp: 0,
    jellyPhase: 0,
    speedMultiplier: 1,
    isBoss: false,
  };

  return { sp, g, baseY: resolveGhostBaseY(sp, g.movementMode) };
}

test('2D (X, Y) Persistent Swamp Surface & Local Swell Deformation on Desktop (1440x900) & Mobile (390x844)', () => {
  const viewports = [
    { label: 'desktop', w: 1440, h: 900, d1: 100, d2: 220, d3: 300, dDualA: 110, dDualB: 280, dStagA: 170, dStagB: 260 },
    { label: 'mobile', w: 390, h: 844, d1: 100, d2: 220, d3: 300, dDualA: 110, dDualB: 260, dStagA: 160, dStagB: 250 },
  ];

  for (const vp of viewports) {
    const horizonY = vp.h * getSwampHorizonRatio(vp.w, vp.h);

    const singleCases = [
      { label: 'TEST 1 (20%, +100px)', nx: 0.20, dy: vp.d1 },
      { label: 'TEST 2 (50%, +220px)', nx: 0.50, dy: vp.d2 },
      { label: 'TEST 3 (80%, +300px)', nx: 0.80, dy: vp.d3 },
    ];

    for (const tc of singleCases) {
      const { sp, g, baseY } = makeSpawnAndGhost(1, tc.nx, tc.dy, vp.w, vp.h, horizonY);
      const spMap = new Map<number, SpawnPoint>([[1, sp]]);
      const surfMap = new Map<number, PoolSurfaceState>();
      const attrs = buildSwampAttractors([g], spMap, surfMap, vp.h, horizonY, vp.w);
      const mesh = createGlobalSwampDeformation(vp.w, vp.h, horizonY);

      for (let step = 0; step < 48; step++) {
        stepGlobalSwampDeformation(mesh, vp.w, vp.h, horizonY, step * 0.025, 0.025, attrs);
      }

      const sampledY = sampleSwampMeshHorizonY(mesh, sp.x);
      const farX = tc.nx < 0.5 ? vp.w * 0.9 : vp.w * 0.1;
      const farY = sampleSwampMeshHorizonY(mesh, farX);

      // Persistent surface lowers the far top edge below resting horizonY while ghost creates a smooth local upward swell
      assert.ok(
        farY > horizonY + 12,
        `${vp.label} ${tc.label}: far top edge must descend below horizonY (farY=${farY.toFixed(1)}, horizonY=${horizonY.toFixed(1)})`
      );
      assert.ok(
        sampledY < farY - 6,
        `${vp.label} ${tc.label}: ghost X must lift above lowered swamp baseline (sampledY=${sampledY.toFixed(1)}, farY=${farY.toFixed(1)})`
      );
      assert.ok(
        baseY > sampledY,
        `${vp.label} ${tc.label}: ghost baseY must remain embedded beneath the live swamp surface`
      );

      // Both top corners descend smoothly into the lowered basin
      assert.ok(
        mesh.dispY[0] > 8 && mesh.dispY[mesh.cols - 1] > 8,
        `${vp.label} ${tc.label}: both top corners must descend smoothly (c0=${mesh.dispY[0].toFixed(1)}, c40=${mesh.dispY[mesh.cols - 1].toFixed(1)})`
      );

      // Ghost contour baseX must match spawn, baseY embeds cleanly beneath the live surface, and C1 meniscus fuses seamlessly
      const ev = evaluateMorphContour(g, sp, undefined, 1.0, mesh);
      assert.ok(Math.abs(ev.baseX - sp.x) < 1e-6);
      assert.ok(ev.baseY > sampledY, `${vp.label} ${tc.label}: contour baseY must embed below live surface`);
      if (sp.row === 0) {
        assert.ok(ev.meniscus !== null, `${vp.label} ${tc.label}: back-row ghost must engage seamless C1 meniscus`);
      }

      // Bottom border strictly fixed (non-folding)
      const botOff = (mesh.rows - 1) * mesh.cols;
      for (let c = 0; c < mesh.cols; c++) {
        assert.equal(mesh.dispX[botOff + c], 0);
        assert.equal(mesh.dispY[botOff + c], 0);
      }
    }

    // TEST 4: Two ghosts at DIFFERENT depths simultaneously
    {
      const a = makeSpawnAndGhost(10, 0.22, vp.dDualA, vp.w, vp.h, horizonY, { kind: 'normal' });
      const b = makeSpawnAndGhost(11, 0.76, vp.dDualB, vp.w, vp.h, horizonY, { kind: 'tall' });
      const spMap = new Map<number, SpawnPoint>([
        [10, a.sp],
        [11, b.sp],
      ]);
      const attrs = buildSwampAttractors([a.g, b.g], spMap, new Map(), vp.h, horizonY, vp.w);
      const mesh = createGlobalSwampDeformation(vp.w, vp.h, horizonY);

      for (let step = 0; step < 50; step++) {
        stepGlobalSwampDeformation(mesh, vp.w, vp.h, horizonY, step * 0.025, 0.025, attrs);
      }

      const yA = sampleSwampMeshHorizonY(mesh, a.sp.x);
      const yB = sampleSwampMeshHorizonY(mesh, b.sp.x);
      const yMid = sampleSwampMeshHorizonY(mesh, vp.w * 0.49);

      if (vp.w >= 768) {
        assert.ok(
          yMid > Math.max(yA, yB) + 4,
          `${vp.label} TEST 4 must form two distinct swells separated by a lower valley (yA=${yA.toFixed(1)}, mid=${yMid.toFixed(1)}, yB=${yB.toFixed(1)})`
        );
      } else {
        assert.ok(
          yMid >= Math.min(yA, yB) && yA < horizonY + 100 && yB < horizonY + 100,
          `${vp.label} TEST 4 must blend both swells smoothly across compact mobile width (yA=${yA.toFixed(1)}, mid=${yMid.toFixed(1)}, yB=${yB.toFixed(1)})`
        );
      }
      assert.ok(
        computeMeshHorizonMaxCurvature(mesh) < 28,
        `${vp.label} TEST 4 curve must remain smooth (curv=${computeMeshHorizonMaxCurvature(mesh).toFixed(2)})`
      );
    }

    // TEST 5: Staggered spawn — Ghost 1 rising/hovering while Ghost 2 begins emerging
    {
      const g1 = makeSpawnAndGhost(20, 0.26, vp.dStagA, vp.w, vp.h, horizonY, {
        kind: 'normal',
        lifecycle: 'rising',
        emergeProgress: 0.72,
      });
      const spMap1 = new Map<number, SpawnPoint>([[20, g1.sp]]);
      const attrs1 = buildSwampAttractors([g1.g], spMap1, new Map(), vp.h, horizonY, vp.w);
      const mesh = createGlobalSwampDeformation(vp.w, vp.h, horizonY);
      for (let step = 0; step < 40; step++) {
        stepGlobalSwampDeformation(mesh, vp.w, vp.h, horizonY, step * 0.025, 0.025, attrs1);
      }
      const g1Before = sampleSwampMeshHorizonY(mesh, g1.sp.x);

      const g2 = makeSpawnAndGhost(21, 0.76, vp.dStagB, vp.w, vp.h, horizonY, {
        kind: 'fat',
        lifecycle: 'bubbling',
        emergeProgress: 0,
        phaseFrac: 0.86,
      });
      const spMap2 = new Map<number, SpawnPoint>([
        [20, g1.sp],
        [21, g2.sp],
      ]);
      const attrs2 = buildSwampAttractors([g1.g, g2.g], spMap2, new Map(), vp.h, horizonY, vp.w);
      for (let step = 40; step < 84; step++) {
        stepGlobalSwampDeformation(mesh, vp.w, vp.h, horizonY, step * 0.025, 0.025, attrs2);
      }

      const g1After = sampleSwampMeshHorizonY(mesh, g1.sp.x);
      const g2After = sampleSwampMeshHorizonY(mesh, g2.sp.x);

      assert.ok(
        Math.abs(g1After - g1Before) <= 12,
        `${vp.label} TEST 5: Ghost 1 surface swell must remain stable when Ghost 2 spawns (before=${g1Before.toFixed(2)}, after=${g1After.toFixed(2)})`
      );
      assert.ok(
        Number.isFinite(g2After) && computeMeshHorizonMaxCurvature(mesh) < 28,
        `${vp.label} TEST 5: Surface must remain finite and smooth with staggered spawns`
      );
    }
  }
});

test('6-Stage Lifecycle Progression & Clean Reabsorption back to Calm Idle', () => {
  const w = 1440;
  const h = 900;
  const horizonY = h * getSwampHorizonRatio(w, h);
  const mesh = createGlobalSwampDeformation(w, h, horizonY);

  // Stage 1: Idle -> calm near horizonY
  for (let step = 0; step < 20; step++) {
    stepGlobalSwampDeformation(mesh, w, h, horizonY, step * 0.025, 0.025, []);
  }
  assert.ok(Math.abs(sampleSwampMeshHorizonY(mesh, w * 0.5) - horizonY) < 6);

  // Stage 2: Early Global Descent (bubbling p = 0.22)
  const s2 = makeSpawnAndGhost(1, 0.50, 220, w, h, horizonY, { lifecycle: 'bubbling', phaseFrac: 0.22 });
  const a2 = buildSwampAttractors([s2.g], new Map([[1, s2.sp]]), new Map(), h, horizonY, w);
  for (let step = 0; step < 24; step++) {
    stepGlobalSwampDeformation(mesh, w, h, horizonY, 0.5 + step * 0.025, 0.025, a2);
  }
  assert.ok(mesh.dispY[0] > 15 && mesh.dispY[40] > 15, 'Stage 2 global descent must lower full top edge');

  // Stage 3 -> Stage 6: Active bubbling into hovering maintains lowered outer edges + local upward swell
  const s3 = makeSpawnAndGhost(1, 0.50, 220, w, h, horizonY, { lifecycle: 'bubbling', phaseFrac: 0.88 });
  const a3 = buildSwampAttractors([s3.g], new Map([[1, s3.sp]]), new Map(), h, horizonY, w);
  for (let step = 0; step < 36; step++) {
    stepGlobalSwampDeformation(mesh, w, h, horizonY, 1.1 + step * 0.025, 0.025, a3);
  }
  const stage3CenterY = sampleSwampMeshHorizonY(mesh, s3.sp.x);
  assert.ok(stage3CenterY > horizonY, 'Stage 3 center remains inside lowered persistent basin');

  const s6 = makeSpawnAndGhost(1, 0.50, 220, w, h, horizonY, { lifecycle: 'hovering', emergeProgress: 1.0 });
  const a6 = buildSwampAttractors([s6.g], new Map([[1, s6.sp]]), new Map(), h, horizonY, w);
  for (let step = 0; step < 36; step++) {
    stepGlobalSwampDeformation(mesh, w, h, horizonY, 2.0 + step * 0.025, 0.025, a6);
  }
  const stage6CenterY = sampleSwampMeshHorizonY(mesh, s6.sp.x);
  const stage6FlankY = sampleSwampMeshHorizonY(mesh, w * 0.1);
  assert.ok(
    stage6CenterY < stage6FlankY - 8,
    `Stage 6 hovering ghost must swell upward above lowered flanks (center=${stage6CenterY.toFixed(1)}, flank=${stage6FlankY.toFixed(1)})`
  );

  // Return to Idle after ghost exits -> smooth recovery back to calm horizonY
  for (let step = 0; step < 120; step++) {
    stepGlobalSwampDeformation(mesh, w, h, horizonY, 3.0 + step * 0.025, 0.025, []);
  }
  assert.ok(
    Math.abs(sampleSwampMeshHorizonY(mesh, w * 0.5) - horizonY) < 6,
    'Swamp top edge must return smoothly to calm idle horizon after ghost disappears'
  );
});

test('Preserved Core Gameplay Mechanics: Clicker RPG Multi-Tap Catching, Boss at Level 10, and Scoring', () => {
  const state = createInitialState(1280, 720);
  startGame(state, () => 0.45, 1);

  const checkTaps = (kind: GhostKind) => {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    state.heroAutoAttack.timer = -999;
    const g = spawnRandomGhost(state, () => 0.5, false, kind, 'emerge');
    assert.ok(g, `must spawn ${kind}`);
    g.lifecycle = 'hovering';
    g.emergeProgress = 1.0;
    const sp = state.spawnPoints.find((s) => s.id === g.spawnId)!;
    const beforeScore = state.score;
    const expectedTaps = Math.max(1, Math.ceil(g.maxHp / 2));

    for (let t = 1; t <= expectedTaps; t++) {
      state.hitstopTimer = 0;
      const res = handlePointerTap(state, sp.x, sp.y - 55 * sp.scale);
      assert.ok(res.hit, `${kind} tap ${t}/${expectedTaps} must register hit`);
      if (t < expectedTaps) {
        assert.equal(g.caught, false, `${kind} must survive tap ${t}/${expectedTaps}`);
      } else {
        assert.equal(g.caught, true, `${kind} must be caught on tap ${t}/${expectedTaps}`);
      }
    }
    assert.ok(state.score > beforeScore, `${kind} catch must award score`);
  };

  checkTaps('normal');
  checkTaps('small');
  checkTaps('tall');
  checkTaps('fat');

  // Boss at Level 10
  startGame(state, () => 0.5, 10);
  const boss = spawnBossForLevel(state, () => 0.5);
  assert.ok(boss && boss.isBoss && boss.kind === 'rare');
  stepGame(state, 0.016, () => 0.5);
});
