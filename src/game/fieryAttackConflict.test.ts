import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import {
  createInitialState,
  getGhostVisualBounds,
  handlePointerTap,
  HERO_AUTO_ATTACK_BOLT_DURATION_SEC,
  setActiveHelperCompanion,
  setHeroAttackPower,
  setHeroCombatStats,
  spawnAdminRegularGhost,
  spawnBossForLevel,
  startGame,
  stepGame,
} from './engine';
import { getHeroAutoAttackIntervalSec } from './heroAttack';
import type { GameState, GhostEntity } from './types';

function createDeterministicRng(values: readonly number[] = [0.5]): () => number {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value;
  };
}

function getLiveBounds(state: GameState, ghost: GhostEntity) {
  const spawn = state.spawnPoints.find((sp) => sp.id === ghost.spawnId);
  assert.ok(spawn, `expected spawn point ${ghost.spawnId} for ghost ${ghost.id}`);
  return getGhostVisualBounds(ghost, spawn, state.swampMesh);
}

function setupPlayingState(level = 5, attackPower = 2) {
  const state = createInitialState(480, 820);
  startGame(state, createDeterministicRng([0.4, 0.6]), level, 'easy', true);
  // Clear auto-spawned ghosts so each test controls the exact target on screen
  state.ghosts = [];
  state.heroAutoAttack.bolts = [];
  state.heroAutoAttack.targetGhostId = null;
  state.selectedTargetGhostId = null;
  setHeroAttackPower(state, attackPower);
  setHeroCombatStats(state, {
    attackPower,
    critChancePct: 0,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 0,
    chainAttackPct: 0,
    areaDamagePct: 0,
    attackSpeedUpgradeLevel: 0,
  });
  return state;
}

function spawnActiveGhost(
  state: GameState,
  kind: 'fiery' | 'normal' | 'tall' | 'scary',
  hp: number
) {
  const ghost = spawnAdminRegularGhost(state, kind, createDeterministicRng([0.5]), {
    nx: 0.5,
  });
  assert.ok(ghost, `expected ${kind} ghost to spawn`);
  ghost.lifecycle = 'hovering';
  ghost.emergeProgress = 1;
  ghost.opacity = 1;
  ghost.hp = hp;
  ghost.maxHp = hp;
  ghost.phaseTime = 0;
  ghost.phaseDuration = 20;
  ghost.dodgeOffsetX = 0;
  ghost.fieryDodgeTimer = 0;
  ghost.fieryDodgedOnce = false;
  return ghost;
}

test('1. Manual tap still triggers Fiery Ghost dodge mechanism and allows follow-up hits after dash', () => {
  const state = setupPlayingState(5, 2);
  const fiery = spawnActiveGhost(state, 'fiery', 10);
  const bounds = getLiveBounds(state, fiery);

  const firstTap = handlePointerTap(
    state,
    bounds.cx,
    bounds.hitCy,
    createDeterministicRng([0.8]),
    { source: 'player' }
  );

  assert.equal(firstTap.hit, true);
  assert.equal(firstTap.fieryDodge, true);
  assert.equal(fiery.hp, 8);
  assert.equal(fiery.fieryDodgedOnce, true);
  assert.ok((fiery.fieryDodgeTimer ?? 0) > 0, 'manual tap should start fieryDodgeTimer');

  // Mid-dash tap is still rejected during the brief escape animation
  const midDashBounds = getLiveBounds(state, fiery);
  const midDashTap = handlePointerTap(
    state,
    midDashBounds.cx,
    midDashBounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'player' }
  );
  assert.equal(midDashTap.hit, false);
  assert.equal(fiery.hp, 8);

  // Advance past the 0.26s escape dash (keep auto-attack timer below interval so only manual taps deal damage)
  for (let i = 0; i < 6; i += 1) {
    state.heroAutoAttack.timer = 0;
    stepGame(state, 0.06, createDeterministicRng([0.5]));
  }
  assert.equal(fiery.fieryDodgeTimer, 0);
  assert.notEqual(fiery.dodgeOffsetX, 0, 'Fiery Ghost should have shifted laterally during dash');

  // Second manual tap after dash hits cleanly without triggering a second dodge
  const postDashBounds = getLiveBounds(state, fiery);
  const secondTap = handlePointerTap(
    state,
    postDashBounds.cx,
    postDashBounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'player' }
  );
  assert.equal(secondTap.hit, true);
  assert.equal(secondTap.fieryDodge, false);
  assert.equal(fiery.hp, 6);
  assert.equal(fiery.fieryDodgeTimer, 0);
});

test('2. Hero auto-attack does NOT start Fiery Ghost dodge timer or block immediate manual tap', () => {
  const state = setupPlayingState(5, 2);
  const fiery = spawnActiveGhost(state, 'fiery', 12);
  const bounds = getLiveBounds(state, fiery);

  // Direct hero_auto hit
  const autoRes = handlePointerTap(
    state,
    bounds.cx,
    bounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'hero_auto' }
  );

  assert.equal(autoRes.hit, true);
  assert.equal(autoRes.fieryDodge, false);
  assert.equal(fiery.hp, 10);
  assert.equal(fiery.fieryDodgeTimer ?? 0, 0);
  assert.equal(fiery.fieryDodgedOnce ?? false, false);
  assert.equal(fiery.dodgeOffsetX ?? 0, 0);

  // Live Hero auto-attack bolt fired and resolved through stepGame
  state.heroAutoAttack.targetGhostId = fiery.id;
  state.heroAutoAttack.timer = state.heroAutoAttack.intervalSec;
  stepGame(state, 0.02, createDeterministicRng([0.5]));
  assert.ok(state.heroAutoAttack.bolts.length >= 1, 'Hero auto-attack should launch a bolt');

  // Advance through bolt flight duration until impact
  const steps = Math.ceil((HERO_AUTO_ATTACK_BOLT_DURATION_SEC + 0.08) / 0.04);
  for (let i = 0; i < steps; i += 1) {
    stepGame(state, 0.04, createDeterministicRng([0.5]));
  }

  assert.equal(fiery.hp, 8, 'live Hero auto-attack bolt should deal damage');
  assert.equal(fiery.fieryDodgeTimer ?? 0, 0, 'live Hero auto-attack must not start fieryDodgeTimer');
  assert.equal(fiery.fieryDodgedOnce ?? false, false, 'live Hero auto-attack must not consume fieryDodgedOnce');
  assert.equal(fiery.dodgeOffsetX ?? 0, 0, 'live Hero auto-attack must not shift Fiery Ghost');

  // Immediate player manual tap right after Hero auto-attack succeeds and triggers the manual dodge
  const manualBounds = getLiveBounds(state, fiery);
  const manualRes = handlePointerTap(
    state,
    manualBounds.cx,
    manualBounds.hitCy,
    createDeterministicRng([0.8]),
    { source: 'player' }
  );
  assert.equal(manualRes.hit, true);
  assert.equal(manualRes.fieryDodge, true);
  assert.equal(fiery.hp, 6);
  assert.equal(fiery.fieryDodgedOnce, true);
  assert.ok((fiery.fieryDodgeTimer ?? 0) > 0);
});

test('3. Helper companion attacks do NOT start Fiery Ghost dodge timer or block manual attacks', () => {
  const state = setupPlayingState(5, 2);
  const fiery = spawnActiveGhost(state, 'fiery', 12);
  const bounds = getLiveBounds(state, fiery);

  // Direct phoenix_helper attack (shared source for Phoenix, timed helpers, and Makinist)
  const helperRes = handlePointerTap(
    state,
    bounds.cx,
    bounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'phoenix_helper' }
  );

  assert.equal(helperRes.hit, true);
  assert.equal(helperRes.fieryDodge, false);
  assert.equal(fiery.hp, 10);
  assert.equal(fiery.fieryDodgeTimer ?? 0, 0);
  assert.equal(fiery.fieryDodgedOnce ?? false, false);
  assert.equal(fiery.dodgeOffsetX ?? 0, 0);

  // Live timed helper companion strike through stepGame (Mantar Hayalet timed helper)
  setActiveHelperCompanion(state, 'helper_mushroom', 1, true);
  state.heroAutoAttack.timer = 0;
  state.helperCompanion.autoAttackTimerSec = Math.max(
    0,
    state.helperCompanion.autoAttackIntervalSec - 0.02
  );

  let helperDamaged = false;
  for (let i = 0; i < 20; i += 1) {
    state.heroAutoAttack.timer = 0;
    stepGame(state, 0.05, createDeterministicRng([0.5]));
    if (fiery.hp < 10) {
      helperDamaged = true;
      break;
    }
  }
  assert.equal(helperDamaged, true, 'live timed helper companion should damage Fiery Ghost');
  assert.equal(fiery.fieryDodgeTimer ?? 0, 0, 'helper attack must not start fieryDodgeTimer');
  assert.equal(fiery.fieryDodgedOnce ?? false, false, 'helper attack must not set fieryDodgedOnce');

  // Immediate player manual tap succeeds cleanly
  const manualBounds = getLiveBounds(state, fiery);
  const manualTap = handlePointerTap(
    state,
    manualBounds.cx,
    manualBounds.hitCy,
    createDeterministicRng([0.8]),
    { source: 'player' }
  );
  assert.equal(manualTap.hit, true);
  assert.equal(manualTap.fieryDodge, true);
  assert.equal(fiery.fieryDodgedOnce, true);
});

test('4. Other ghost types retain unchanged hit, counter, and defeat mechanics', () => {
  const state = setupPlayingState(3, 2);

  // Normal ghost: 2 hits to defeat (HP 4, attackPower 2)
  const normal = spawnActiveGhost(state, 'normal', 4);
  const normalBounds = getLiveBounds(state, normal);
  const hit1 = handlePointerTap(state, normalBounds.cx, normalBounds.hitCy, createDeterministicRng([0.5]));
  assert.equal(hit1.hit, true);
  assert.equal(normal.hp, 2);
  assert.equal(normal.caught, false);
  assert.equal(state.caughtCount, 0);

  const hit2 = handlePointerTap(state, normalBounds.cx, normalBounds.hitCy, createDeterministicRng([0.5]));
  assert.equal(hit2.hit, true);
  assert.equal(normal.hp, 0);
  assert.equal(normal.caught, true);
  assert.equal(state.caughtCount, 1);

  // Scary ghost: manual partial hit still triggers its one-time counter-attack
  const scary = spawnActiveGhost(state, 'scary', 6);
  const scaryBounds = getLiveBounds(state, scary);
  const scaryHit = handlePointerTap(state, scaryBounds.cx, scaryBounds.hitCy, createDeterministicRng([0.5]));
  assert.equal(scaryHit.hit, true);
  assert.equal(scary.hp, 4);
  assert.equal(scary.scaryCounterUsed, true);
  assert.ok((scary.attackTimer ?? 0) > 0);
});

test('5. Boss attack rules remain unchanged for manual and Hero auto-attacks', () => {
  const state = setupPlayingState(10, 5);
  const boss = spawnBossForLevel(state, createDeterministicRng([0.5]));
  assert.ok(boss, 'expected Level 10 Boss to spawn');
  boss.lifecycle = 'hovering';
  boss.emergeProgress = 1;
  boss.opacity = 1;
  const initialHp = boss.hp;
  const bossBounds = getLiveBounds(state, boss);

  // Manual tap damages Boss normally
  const manualRes = handlePointerTap(
    state,
    bossBounds.cx,
    bossBounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'player' }
  );
  assert.equal(manualRes.hit, true);
  assert.equal(manualRes.bossHit, true);
  assert.equal(boss.hp, initialHp - 5);

  // Hero auto-attack damages Boss normally
  const autoRes = handlePointerTap(
    state,
    bossBounds.cx,
    bossBounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'hero_auto' }
  );
  assert.equal(autoRes.hit, true);
  assert.equal(autoRes.bossHit, true);
  assert.equal(boss.hp, initialHp - 10);
});

test('6. Manual attack does NOT reset or delay Hero auto-attack timer', () => {
  const state = setupPlayingState(5, 2);
  const fiery = spawnActiveGhost(state, 'fiery', 20);
  const bounds = getLiveBounds(state, fiery);

  const expectedTimer = 0.43;
  state.heroAutoAttack.timer = expectedTimer;

  const manualTap = handlePointerTap(
    state,
    bounds.cx,
    bounds.hitCy,
    createDeterministicRng([0.5]),
    { source: 'player' }
  );
  assert.equal(manualTap.hit, true);
  assert.equal(
    state.heroAutoAttack.timer,
    expectedTimer,
    'manual tap must never reset or delay heroAutoAttack.timer'
  );
  assert.equal(state.heroAutoAttack.targetGhostId, fiery.id);
});

test('7. Auto-attack continues at normal cadence and hold-to-attack is prevented in pointer input', () => {
  const state = setupPlayingState(5, 2);
  const fiery = spawnActiveGhost(state, 'fiery', 100);
  const intervalSec = getHeroAutoAttackIntervalSec(0);
  state.heroAutoAttack.intervalSec = intervalSec;
  state.heroAutoAttack.timer = 0;
  state.heroAutoAttack.shotsFired = 0;
  state.heroAutoAttack.targetGhostId = fiery.id;
  state.selectedTargetGhostId = fiery.id;

  // Step through 2.5 full intervals with no manual taps; should fire 2 auto-attack bolts
  const totalTime = intervalSec * 2.5;
  const dt = 0.04;
  for (let t = 0; t < totalTime; t += dt) {
    stepGame(state, dt, createDeterministicRng([0.5]));
  }

  assert.equal(
    state.heroAutoAttack.shotsFired,
    2,
    'Hero auto-attack should fire at normal intervalSec cadence'
  );
  assert.equal(fiery.hp, 96, 'Two Hero auto-attack bolts should deal 4 total damage');
  assert.equal(fiery.fieryDodgeTimer ?? 0, 0, 'Repeated auto-attacks must never trigger fieryDodgeTimer');

  // Verify SwampCanvas pointerdown guard ignores held pointers (no hold-to-attack)
  const canvasSource = readFileSync(
    resolve(process.cwd(), 'src/components/SwampCanvas.tsx'),
    'utf8'
  );
  assert.match(
    canvasSource,
    /if\s*\(\s*activePointerIds\.has\(e\.pointerId\)\s*\)\s*return;/,
    'SwampCanvas must ignore duplicate pointerdown events for held pointers'
  );
  assert.doesNotMatch(
    canvasSource,
    /onPointerMove[\s\S]{0,200}handlePointerTap/,
    'Pointer move/hold must not trigger handlePointerTap'
  );
});
