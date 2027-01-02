import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioCooldownGate,
  classifyFloatingText,
  computeBossDefeatChoreography,
  computeBossEntranceCue,
  computeFloatingTextMotion,
  computeHitSquashStretch,
  computeOrganicGhostMotion,
  computeSpeciesMotionProfile,
  formatCompactHp,
  HpBarLagTracker,
  ManualTapImpactPool,
  MAX_MANUAL_TAP_IMPACTS,
  resolveFloatingTextPlacement,
} from './combatVisualPolish';
import { PERFORMANCE_PROFILES } from './performanceProfile';
import {
  createCosmeticEffectsRuntime,
  recordCosmeticTrailPoint,
  spawnCosmeticCatchBurst,
  stepCosmeticEffects,
} from './cosmeticEffects';
import {
  createInitialState,
  getGhostVisualBounds,
  handlePointerTap,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import type { EffectId } from './cosmetics';

test('1. formatCompactHp formats large Boss/ghost HP cleanly with Turkish thousands separators', () => {
  assert.equal(formatCompactHp(0), '0');
  assert.equal(formatCompactHp(10), '10');
  assert.equal(formatCompactHp(999), '999');
  assert.equal(formatCompactHp(1000), '1.000');
  assert.equal(formatCompactHp(27550), '27.550');
  assert.equal(formatCompactHp(1234567), '1.234.567');
});

test('2. HpBarLagTracker holds briefly on damage, smoothly eases down, and prunes despawned entities', () => {
  const tracker = new HpBarLagTracker();
  tracker.beginFrame();
  const s0 = tracker.sample(101, 100, 100, 0.016);
  assert.equal(s0.liveRatio, 1);
  assert.equal(s0.lagRatio, 1);

  // Deal 40 damage -> lagRatio stays at 1.0 during initial hold beat
  tracker.beginFrame();
  const s1 = tracker.sample(101, 60, 100, 0.016);
  assert.equal(s1.liveRatio, 0.6);
  assert.equal(s1.lagRatio, 1.0);
  assert.ok(s1.hitFlash > 0.1, 'Damage hit triggers brief HP bar flash');

  // Step forward past hold window -> lagRatio smoothly drains toward liveRatio
  let lastLag = s1.lagRatio;
  for (let i = 0; i < 40; i++) {
    tracker.beginFrame();
    const s = tracker.sample(101, 60, 100, 0.03);
    assert.ok(s.lagRatio <= lastLag + 1e-6);
    assert.ok(s.lagRatio >= 0.6 - 1e-6);
    lastLag = s.lagRatio;
  }
  assert.ok(Math.abs(lastLag - 0.6) < 0.01, 'Lag bar converges cleanly to live HP ratio');

  // Advance frames without sampling entity 101 -> stale entry pruned (zero memory leak)
  for (let i = 0; i < 4; i++) {
    tracker.beginFrame();
    tracker.pruneStale();
  }
  assert.equal(tracker.size, 0, 'Despawned entities are automatically pruned');
});

test('3. ManualTapImpactPool maintains fixed zero-GC capacity and expires active rings cleanly', () => {
  const pool = new ManualTapImpactPool();
  assert.equal(pool.slots.length, MAX_MANUAL_TAP_IMPACTS);

  for (let i = 0; i < 20; i++) {
    pool.spawn({
      x: 100 + i * 5,
      y: 220,
      isCrit: i % 3 === 0,
      isDoubleStrike: i % 4 === 0,
      isBossHit: i % 5 === 0,
    });
  }
  assert.equal(pool.slots.length, MAX_MANUAL_TAP_IMPACTS);
  assert.equal(pool.activeCount, MAX_MANUAL_TAP_IMPACTS);

  for (let step = 0; step < 25; step++) {
    pool.step(0.02);
  }
  assert.equal(pool.activeCount, 0, 'All manual tap impacts expire cleanly within 0.5s');
});

test('4. Organic ghost motion desynchronizes neighboring ghosts and stays zero when submerged', () => {
  const submerged = computeOrganicGhostMotion({
    ghostId: 1,
    wobbleSeed: 0.5,
    nowSeconds: 4.2,
    scale: 1,
    emergeProgress: 0,
  });
  assert.equal(submerged.breatheScaleX, 1);
  assert.equal(submerged.microSwayX, 0);
  assert.equal(submerged.microBobY, 0);

  const g1 = computeOrganicGhostMotion({
    ghostId: 1,
    wobbleSeed: 0.5,
    nowSeconds: 4.2,
    scale: 1,
    emergeProgress: 1,
  });
  const g2 = computeOrganicGhostMotion({
    ghostId: 2,
    wobbleSeed: 0.5,
    nowSeconds: 4.2,
    scale: 1,
    emergeProgress: 1,
  });
  assert.notEqual(
    g1.microSwayX.toFixed(4),
    g2.microSwayX.toFixed(4),
    'Neighboring ghosts must move with distinct organic phase rather than lockstep'
  );
  assert.ok(Math.abs(g1.breatheScaleX - 1) <= 0.03, 'Breathing scale stays subtle & silhouette-safe');
  assert.ok(Math.abs(g1.microTilt) <= 0.04, 'Micro tilt stays subtle & face-readable');
});

test('5. Hit squash-and-stretch and Boss entrance cue produce bounded tactile curves', () => {
  const normalHit = computeHitSquashStretch({
    hitRecoilTimer: 0.11,
    hitFlash: 0.13,
    isBoss: false,
    scale: 1,
  });
  const critHit = computeHitSquashStretch({
    hitRecoilTimer: 0.11,
    hitFlash: 0.18,
    isBoss: false,
    scale: 1,
  });
  assert.ok(normalHit.scaleX > 1 && normalHit.scaleY < 1);
  assert.ok(critHit.scaleX > normalHit.scaleX, 'Crit hit produces stronger squash than normal hit');
  assert.ok(critHit.scaleX <= 1.12, 'Squash stays bounded so character faces stay clean');

  const bossEntryEarly = computeBossEntranceCue(0.45, 0.35);
  assert.equal(bossEntryEarly.active, true);
  assert.ok(bossEntryEarly.ringAlpha > 0.2);
  assert.ok(bossEntryEarly.settleScale > 1 && bossEntryEarly.settleScale <= 1.05);

  const bossEntryDone = computeBossEntranceCue(1, 1.5);
  assert.equal(bossEntryDone.active, false);
  assert.equal(bossEntryDone.settleScale, 1);
});

test('6. Floating damage number fan-out separates simultaneous hits without overlapping or clipping HUD', () => {
  const existing: Array<{ active: boolean; x: number; y: number; life: number }> = [];
  for (let i = 0; i < 6; i++) {
    const pos = resolveFloatingTextPlacement({
      desiredX: 195,
      desiredY: 260,
      width: 390,
      height: 844,
      minHudSafeY: 136,
      existing,
      slotIndex: i,
    });
    assert.ok(pos.y >= 136, 'Mobile damage popup stays strictly below top HUD');
    existing.push({ active: true, x: pos.x, y: pos.y, life: 0.05 });
  }

  // Verify not all 6 popups share the same X column (horizontal fan-out active)
  const uniqueXs = new Set(existing.map((e) => Math.round(e.x)));
  assert.ok(uniqueXs.size >= 3, 'Simultaneous damage numbers fan across distinct horizontal lanes');

  // Verify motion curve & classification
  const critMotion = computeFloatingTextMotion(0.08, 0.92, true, false);
  assert.ok(critMotion.scale > 1, 'Crit number pops above 1.0x scale early');
  assert.equal(classifyFloatingText('KRİTİK -12!', true, false), 'crit');
  assert.equal(classifyFloatingText('ÇİFT -4', false, true), 'double_strike');
  assert.equal(classifyFloatingText('ZİNCİR -4', false, false), 'chain');
  assert.equal(classifyFloatingText('ALAN -3', false, false), 'area');
  assert.equal(classifyFloatingText('+8 Altın', false, false), 'gold');
});

test('7. AudioCooldownGate prevents rapid overlapping triggers while allowing spaced events', () => {
  const gate = new AudioCooldownGate();
  assert.equal(gate.tryAcquire('manual_hit', 1000, 40), true);
  assert.equal(gate.tryAcquire('manual_hit', 1015, 40), false);
  assert.equal(gate.tryAcquire('manual_hit', 1045, 40), true);
  // Independent channels never block each other
  assert.equal(gate.tryAcquire('proc_chain', 1045, 85), true);
});

test('8. All 5 cosmetic effect styles pool cleanly and engine floating texts keep exact combat balance', () => {
  const allEffects: EffectId[] = [
    'fx_golden_sparkle',
    'fx_blue_magic',
    'fx_purple_star',
    'fx_green_nature',
    'fx_rainbow_trail',
  ];
  const rt = createCosmeticEffectsRuntime();
  for (let idx = 0; idx < allEffects.length; idx++) {
    const fx = allEffects[idx];
    spawnCosmeticCatchBurst(rt, 200 + idx * 25, 300, fx, 1);
    recordCosmeticTrailPoint(rt, 180 + idx * 25, 290, fx);
    recordCosmeticTrailPoint(rt, 210 + idx * 25, 310, fx);
  }
  stepCosmeticEffects(rt, 0.1, true);
  assert.ok(rt.bursts.some((b) => b.active));
  assert.ok(rt.trail.some((t) => t.active));

  // Verify rapid taps in real engine fan out damage numbers cleanly without altering HP/damage math
  const state = createInitialState(390, 844);
  startGame(state, () => 0.5, 5);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;

  const g = spawnRandomGhost(state, () => 0.5, false, 'normal', 'emerge')!;
  g.lifecycle = 'hovering';
  g.emergeProgress = 1;
  g.maxHp = 20;
  g.hp = 20;
  const sp = state.spawnPoints.find((p) => p.id === g.spawnId)!;
  const b = getGhostVisualBounds(g, sp, state.swampMesh);

  for (let i = 0; i < 4; i++) {
    state.hitstopTimer = 0;
    const res = handlePointerTap(state, b.cx, b.hitCy, () => 0.99);
    assert.equal(res.hit, true);
  }
  assert.equal(g.hp, 12, '4 taps at base 2 dmg deal exact 8 damage (20 -> 12 HP preserved)');
  const active = state.floatingTexts.filter((ft) => ft.active);
  assert.equal(active.length, 4);
  stepGame(state, 0.05, () => 0.5);
  assert.ok(active.every((ft) => ft.y >= 110));
});

test('9. Species-tailored organic motion gives nimble, heavy, tall, and buoyant ghosts distinct bounded cadences', () => {
  const nimble = computeSpeciesMotionProfile('small');
  const heavy = computeSpeciesMotionProfile('fat');
  const tall = computeSpeciesMotionProfile('tall');
  const balloon = computeSpeciesMotionProfile('poison_balloon');

  assert.ok(nimble.freqMul > heavy.freqMul, 'Small ghosts oscillate faster than heavy fat ghosts');
  assert.ok(heavy.breatheMul > nimble.breatheMul, 'Heavy ghosts heave deeper than small ghosts');
  assert.ok(tall.tiltMul > heavy.tiltMul, 'Tall ghosts sway with gentler pendulum tilt than heavy ghosts');
  assert.ok(balloon.breatheMul >= 1.15, 'Poison balloon keeps elastic buoyant breathing');

  const species = [
    'normal',
    'small',
    'tall',
    'fat',
    'approacher',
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
  for (let i = 0; i < species.length; i++) {
    const sample = computeOrganicGhostMotion({
      ghostId: 10 + i,
      wobbleSeed: 1.1,
      nowSeconds: 3.7,
      scale: 1.0,
      kind: species[i],
      isBoss: species[i] === 'giant' || species[i] === 'swamp_monster',
      emergeProgress: 1.0,
    });
    assert.ok(Number.isFinite(sample.breatheScaleX));
    assert.ok(Math.abs(sample.breatheScaleX - 1) <= 0.03, `Bounded breathing for ${species[i]}`);
    assert.ok(Math.abs(sample.microTilt) <= 0.04, `Bounded tilt for ${species[i]}`);
  }
});

test('10. Boss defeat choreography produces staggered shockwaves cleanly over 1.45s and stops at 0', () => {
  const inactive = computeBossDefeatChoreography(0);
  assert.equal(inactive.active, false);
  assert.equal(inactive.crestAlpha, 0);

  const early = computeBossDefeatChoreography(1.3, 1.45);
  assert.equal(early.active, true);
  assert.ok(early.shockwave1Progress > early.shockwave2Progress);
  assert.ok(early.shockwave2Progress >= early.shockwave3Progress);
  assert.ok(early.crestAlpha > 0.1);

  const mid = computeBossDefeatChoreography(0.75, 1.45);
  assert.equal(mid.active, true);
  assert.ok(mid.shockwave2Progress > 0.3);
  assert.ok(mid.shockwave3Progress > 0.1);
  assert.ok(mid.crestRadiusScale > early.crestRadiusScale);
});

test('11. ManualTapImpactPool stores clamped comboTier (1..5) and engine tags combo & boss_hit popups cleanly', () => {
  const pool = new ManualTapImpactPool();
  pool.spawn({ x: 120, y: 260, comboTier: 4 });
  pool.spawn({ x: 140, y: 260, comboTier: 99 });
  assert.equal(pool.slots[0].comboTier, 4);
  assert.equal(pool.slots[1].comboTier, 5);

  // Regular ghost hit under active X2+ combo tags floating text category as 'combo' without altering damage math
  const state = createInitialState(390, 844);
  startGame(state, () => 0.5, 5);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];
  state.spawnCooldown = 999;
  state.streak = 6; // X2 combo active

  const g = spawnRandomGhost(state, () => 0.5, false, 'normal', 'emerge')!;
  g.lifecycle = 'hovering';
  g.emergeProgress = 1;
  g.maxHp = 20;
  g.hp = 20;
  const sp = state.spawnPoints.find((p) => p.id === g.spawnId)!;
  const b = getGhostVisualBounds(g, sp, state.swampMesh);

  const res = handlePointerTap(state, b.cx, b.hitCy, () => 0.99);
  assert.equal(res.hit, true);
  assert.equal(g.hp, 18, 'Damage stays exact (20 -> 18) under visual category tagging');
  const active = state.floatingTexts.filter((ft) => ft.active);
  assert.equal(active.length, 1);
  assert.equal(active[0].category, 'combo');

  // Pool invariants strictly preserved
  assert.equal(state.particles.length, 220);
  assert.equal(state.ripples.length, 48);
  assert.equal(state.floatingTexts.length, 24);
  assert.equal(state.ambientBubbles.length, 28);
});

test('12. Performance profiles scale particle/ripple density monotonically across high -> balanced -> eco', () => {
  assert.ok(PERFORMANCE_PROFILES.high.particleScale >= PERFORMANCE_PROFILES.balanced.particleScale);
  assert.ok(PERFORMANCE_PROFILES.balanced.particleScale > PERFORMANCE_PROFILES.eco.particleScale);
  assert.equal(PERFORMANCE_PROFILES.high.enableSecondaryRipples, true);
  assert.equal(PERFORMANCE_PROFILES.eco.enableSecondaryRipples, false);
});

