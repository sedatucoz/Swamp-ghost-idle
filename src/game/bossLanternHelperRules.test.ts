import assert from 'node:assert/strict';
import test from 'node:test';

import { MAGIC_LANTERN_DURATION_SEC } from './abilities';
import {
  activateAbility,
  createInitialState,
  enterLevelCompleteRetreat,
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

function createRng(values: readonly number[] = [0.5]): () => number {
  let idx = 0;
  return () => {
    const v = values[idx % values.length];
    idx += 1;
    return v;
  };
}

function getBounds(state: GameState, ghost: GhostEntity) {
  const sp = state.spawnPoints.find((s) => s.id === ghost.spawnId);
  assert.ok(sp, `expected spawn point for ghost ${ghost.id}`);
  return getGhostVisualBounds(ghost, sp, state.swampMesh);
}

function setupArena(level = 5, attackPower = 2, difficulty: 'easy' | 'normal' = 'normal') {
  const state = createInitialState(480, 820, 0, difficulty);
  startGame(state, createRng([0.45]), level, difficulty, true);
  state.levelPrepTimer = 0;
  state.ghosts = [];
  state.heroAutoAttack.bolts = [];
  state.heroAutoAttack.targetGhostId = null;
  state.heroAutoAttack.timer = 0;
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

function spawnRegular(
  state: GameState,
  kind: 'normal' | 'fiery' | 'scary' | 'tall',
  hp: number,
  nx = 0.5
) {
  const g = spawnAdminRegularGhost(state, kind, createRng([0.5]), { nx });
  assert.ok(g, `expected ${kind} ghost`);
  g.lifecycle = 'hovering';
  g.emergeProgress = 1;
  g.opacity = 1;
  g.hp = hp;
  g.maxHp = hp;
  g.phaseTime = 0;
  g.phaseDuration = 20;
  g.dodgeOffsetX = 0;
  g.fieryDodgeTimer = 0;
  g.fieryDodgedOnce = false;
  return g;
}

function spawnActiveBoss(state: GameState, hpOverride?: number) {
  const boss = spawnBossForLevel(state, createRng([0.5]));
  assert.ok(boss && boss.boss, 'expected active Boss');
  boss.lifecycle = 'hovering';
  boss.emergeProgress = 1;
  boss.opacity = 1;
  boss.phaseTime = 0;
  boss.phaseDuration = 30;
  boss.age = 2.0;
  boss.boss.reemergeDelay = 0;
  boss.boss.approachProgress = 0.5;
  if (hpOverride !== undefined) {
    boss.hp = hpOverride;
    boss.maxHp = hpOverride;
    boss.boss.hp = hpOverride;
    boss.boss.maxHp = hpOverride;
  }
  return boss;
}

test('1. Sihirli Fener freezes normal ghosts without self-damage and preserves normal manual/auto hit rules', () => {
  const state = setupArena(5, 2);
  const ghost = spawnRegular(state, 'normal', 10, 0.5);

  const act = activateAbility(state, 'ability_magic_lantern');
  assert.equal(act.ok, true);
  assert.equal(state.abilities.lanternRemaining, MAGIC_LANTERN_DURATION_SEC);

  // Duplicate activation while active is rejected (never stacks/doubles)
  const dup = activateAbility(state, 'ability_magic_lantern');
  assert.equal(dup.ok, false);
  assert.ok(dup.reason === 'on_cooldown' || dup.reason === 'already_active');

  // Lantern itself does not deal damage; ghost timer stays frozen
  assert.equal(ghost.hp, 10);
  const phaseBefore = ghost.phaseTime;
  state.heroAutoAttack.timer = 0;
  stepGame(state, 0.1, createRng([0.5]));
  assert.equal(ghost.phaseTime, phaseBefore, 'Normal ghost must remain frozen under Sihirli Fener');
  assert.equal(ghost.hp, 10, 'Sihirli Fener itself must not deal damage');

  // Manual tap damages frozen normal ghost normally
  const b = getBounds(state, ghost);
  const manual = handlePointerTap(state, b.cx, b.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(manual.hit, true);
  assert.equal(ghost.hp, 8);

  // Hero auto-attack still damages frozen normal ghost normally
  const auto = handlePointerTap(state, b.cx, b.hitCy, createRng([0.5]), {
    source: 'hero_auto',
    targetGhostId: ghost.id,
  });
  assert.equal(auto.hit, true);
  assert.equal(ghost.hp, 6);
});

test('2. Sihirli Fener NEVER damages Boss directly, via in-flight bolts, or via secondary splash/chain/double hits', () => {
  const state = setupArena(10, 4);
  setHeroCombatStats(state, {
    attackPower: 4,
    critChancePct: 0,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 100,
    chainAttackPct: 100,
    areaDamagePct: 50,
    attackSpeedUpgradeLevel: 0,
  });

  // Spawn normal ghost first (spawnAdminRegularGhost clears existing Bosses) then spawn Boss
  const normal = spawnRegular(state, 'normal', 20, 0.35);
  const boss = spawnActiveBoss(state, 100);

  // Queue an in-flight Hero auto-attack bolt targeting the Boss BEFORE Lantern activates
  state.heroAutoAttack.targetGhostId = boss.id;
  state.heroAutoAttack.bolts.push({
    id: 901,
    targetGhostId: boss.id,
    startX: 240,
    startY: 700,
    x: 240,
    y: 500,
    targetX: 240,
    targetY: 300,
    progress: 0.9,
    duration: HERO_AUTO_ATTACK_BOLT_DURATION_SEC,
  });

  const act = activateAbility(state, 'ability_magic_lantern');
  assert.equal(act.ok, true);
  assert.equal(state.heroAutoAttack.bolts.length, 0, 'Activating Lantern must purge in-flight Boss bolts');
  assert.equal(state.heroAutoAttack.targetGhostId, null, 'Activating Lantern must clear Boss auto-lock');
  assert.equal(boss.boss!.hp, 100);

  // Hitting the nearby normal ghost with 100% Double Strike / Chain / Area Damage MUST NOT splash onto Boss under Lantern
  const nb = getBounds(state, normal);
  const tapNormal = handlePointerTap(state, nb.cx, nb.hitCy, createRng([0.01]), {
    source: 'player',
  });
  assert.equal(tapNormal.hit, true);
  assert.equal(normal.hp, 16);
  assert.equal(boss.boss!.hp, 100, 'Secondary splash/chain/double hits must NEVER damage Boss while Sihirli Fener is active');
});

test('3. Forbidden automated Hero & Helper attacks deal ZERO Boss damage while Sihirli Fener is active, while manual tap works', () => {
  const state = setupArena(10, 5);
  const boss = spawnActiveBoss(state, 100);
  setActiveHelperCompanion(state, 'helper_dragon', 5, true);

  const act = activateAbility(state, 'ability_magic_lantern');
  assert.equal(act.ok, true);

  const bb = getBounds(state, boss);
  // Direct hero_auto and phoenix_helper hits must be rejected
  const autoDirect = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), {
    source: 'hero_auto',
    targetGhostId: boss.id,
  });
  assert.equal(autoDirect.hit, false);
  assert.equal(boss.boss!.hp, 100);

  const helperDirect = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), {
    source: 'phoenix_helper',
    targetGhostId: boss.id,
  });
  assert.equal(helperDirect.hit, false);
  assert.equal(boss.boss!.hp, 100);

  // Live stepGame loop with ready Hero auto-attack and ready Dragon helper must still deal 0 Boss damage
  state.heroAutoAttack.timer = state.heroAutoAttack.intervalSec;
  state.helperCompanion.autoAttackTimerSec = state.helperCompanion.autoAttackIntervalSec;
  for (let i = 0; i < 40; i += 1) {
    stepGame(state, 0.04, createRng([0.5]));
  }
  assert.equal(boss.boss!.hp, 100, 'Zero automated Boss damage allowed during active Sihirli Fener');

  // Manual tap on frozen Boss still deals exact Hero Attack Power
  const manual = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(manual.hit, true);
  assert.equal(manual.bossHit, true);
  assert.equal(boss.boss!.hp, 95);
});

test('4. Helper companion Boss behavior: no auto-catch, no normal-ghost freeze/stun/slow CC on Boss, allowed timed damage when unshielded', () => {
  const state = setupArena(10, 2);
  const boss = spawnActiveBoss(state, 50);

  // 4A. Buzul Hayalet (freeze_burst) timed strike deals helper damage when Lantern is OFF,
  //     but MUST NEVER freeze or slow the Boss!
  setActiveHelperCompanion(state, 'helper_frost', 5, true);
  state.heroAutoAttack.timer = 0;
  state.helperCompanion.autoAttackTimerSec = state.helperCompanion.autoAttackIntervalSec - 0.01;
  stepGame(state, 0.04, createRng([0.5]));

  assert.ok(boss.boss!.hp < 50, 'Timed helper can deal base helper damage to Boss when Sihirli Fener is inactive');
  assert.equal(boss.helperFreezeTimer ?? 0, 0, 'Buzul helper must NEVER apply freeze CC to a Boss');
  assert.equal(boss.helperSlowTimer ?? 0, 0, 'Buzul helper must NEVER apply slow CC to a Boss');

  // 4B. Elektrik Hayalet (electric_field) MUST NEVER stun a Boss
  setActiveHelperCompanion(state, 'helper_electric', 5, true);
  state.heroAutoAttack.timer = 0;
  state.helperCompanion.autoAttackTimerSec = state.helperCompanion.autoAttackIntervalSec - 0.01;
  stepGame(state, 0.04, createRng([0.5]));
  assert.equal(boss.helperStunTimer ?? 0, 0, 'Elektrik helper must NEVER apply stun CC to a Boss');

  // 4C. Even if helperFreeze/Stun/Slow timers were somehow set on Boss, Boss motion is NOT frozen by normal helper CC
  boss.helperFreezeTimer = 2.0;
  boss.helperStunTimer = 2.0;
  const ageBefore = boss.age;
  state.heroAutoAttack.timer = 0;
  state.helperCompanion.autoAttackTimerSec = 0;
  stepGame(state, 0.05, createRng([0.5]));
  assert.ok(boss.age > ageBefore, 'Boss movement must ignore normal-ghost helper freeze/stun timers');

  // 4D. Makinist 8-tap support respects Sihirli Fener Boss block and never blocks player manual tap
  setActiveHelperCompanion(state, 'helper_machinist', 1, true);
  activateAbility(state, 'ability_magic_lantern');
  const hpUnderLantern = boss.boss!.hp;
  const bb = getBounds(state, boss);
  state.helperCompanion.validTapCount = 7;
  const manual8th = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(manual8th.hit, true);
  assert.equal(boss.boss!.hp, hpUnderLantern - 2, 'Only manual tap damage applied; Machinist must not hit Boss under Lantern');
});

test('5. Delayed in-flight Hero bolts NEVER damage a dead target or redirect to a different ghost', () => {
  const state = setupArena(5, 5);
  const target = spawnRegular(state, 'normal', 5, 0.35);
  const bystander = spawnRegular(state, 'normal', 20, 0.72);

  // Fire a Hero auto-attack bolt toward `target`
  state.selectedTargetGhostId = target.id;
  state.heroAutoAttack.timer = state.heroAutoAttack.intervalSec;
  stepGame(state, 0.02, createRng([0.5]));
  assert.equal(state.heroAutoAttack.bolts.length, 1);
  assert.equal(state.heroAutoAttack.bolts[0].targetGhostId, target.id);

  // Player kills `target` manually while the bolt is still in flight
  const tb = getBounds(state, target);
  const manualKill = handlePointerTap(state, tb.cx, tb.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(manualKill.hit, true);
  assert.equal(target.caught, true);
  const scoreAfterKill = state.score;
  const xpAfterKill = state.runXp;
  const caughtAfterKill = state.caughtCount;

  // Step until the in-flight bolt finishes traveling (preventing a brand-new bolt from firing)
  const steps = Math.ceil((HERO_AUTO_ATTACK_BOLT_DURATION_SEC + 0.08) / 0.04);
  for (let i = 0; i < steps; i += 1) {
    state.heroAutoAttack.timer = 0;
    stepGame(state, 0.04, createRng([0.5]));
  }

  assert.equal(state.heroAutoAttack.bolts.length, 0);
  assert.equal(state.score, scoreAfterKill, 'Delayed bolt must not score dead target twice');
  assert.equal(state.runXp, xpAfterKill, 'Delayed bolt must not award duplicate XP');
  assert.equal(state.caughtCount, caughtAfterKill, 'Delayed bolt must not increment caughtCount');
  assert.equal(bystander.hp, 20, 'Delayed bolt must NEVER redirect onto an unrelated living ghost');
});

test('6. Boss death is processed strictly ONCE and completes Boss encounter state cleanly', () => {
  const state = setupArena(10, 10);
  const boss = spawnActiveBoss(state, 10);

  // Stage an in-flight bolt aimed at the Boss right before the lethal manual tap
  state.heroAutoAttack.bolts.push({
    id: 777,
    targetGhostId: boss.id,
    startX: 240,
    startY: 700,
    x: 240,
    y: 450,
    targetX: 240,
    targetY: 260,
    progress: 0.95,
    duration: HERO_AUTO_ATTACK_BOLT_DURATION_SEC,
  });

  const bb = getBounds(state, boss);
  const lethal = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(lethal.hit, true);
  assert.equal(lethal.bossDefeated, true);
  assert.equal(boss.boss!.hp, 0);
  assert.equal(boss.caught, true);
  assert.equal(boss.lifecycle, 'dying');
  assert.ok(state.bossDefeatTimer > 0, 'Boss defeat state must start cleanly');
  assert.ok(state.bossDefeatInfo !== null && state.bossDefeatInfo.level === 10);
  assert.equal(state.heroAutoAttack.bolts.length, 0, 'Boss death must immediately purge in-flight bolts');

  // Follow-up manual, hero_auto, and phoenix_helper hits on dead Boss MUST all be rejected
  for (const source of ['player', 'hero_auto', 'phoenix_helper'] as const) {
    const extra = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), {
      source,
      targetGhostId: boss.id,
    });
    assert.equal(extra.hit, false, `${source} follow-up hit after Boss death must be rejected`);
  }

  // Advancing past bossDefeatTimer cleanly transitions to Level 11
  const remaining = state.bossDefeatTimer + 0.1;
  const steps = Math.ceil(remaining / 0.05);
  let leveledUpTo: number | undefined;
  for (let i = 0; i < steps; i += 1) {
    const ev = stepGame(state, 0.05, createRng([0.5]));
    if (ev.leveledUpTo !== null && ev.leveledUpTo !== undefined) {
      leveledUpTo = ev.leveledUpTo;
    }
  }
  assert.equal(leveledUpTo, 11);
  assert.equal(state.level, 11);
  assert.equal(state.bossDefeatTimer, 0);
  assert.equal(state.bossDefeatInfo, null);
});

test('7. Boss and normal ghost rewards are awarded strictly ONCE even under repeated/delayed hits', () => {
  const state = setupArena(10, 10);
  const boss = spawnActiveBoss(state, 10);
  const bb = getBounds(state, boss);

  const lethal = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(lethal.hit, true);
  assert.equal(lethal.bossDefeated, true);

  const scoreOnce = state.score;
  const xpOnce = state.runXp;
  const caughtOnce = state.caughtCount;
  const levelCaughtOnce = state.levelCaught;
  const completionIdOnce = state.lastCompletedLevelStats?.completionId;
  assert.ok(scoreOnce > 0);
  assert.ok(xpOnce > 0);

  // Even if bossDefeatTimer is manually zeroed out while Boss is already dead/scored, extra hits grant ZERO rewards
  state.bossDefeatTimer = 0;
  for (const source of ['player', 'hero_auto', 'phoenix_helper'] as const) {
    const late = handlePointerTap(state, bb.cx, bb.hitCy, createRng([0.5]), {
      source,
      targetGhostId: boss.id,
    });
    assert.equal(late.hit, false);
    assert.equal(late.pointsAwarded, 0);
    assert.equal(late.xpAwarded ?? 0, 0);
  }
  assert.equal(state.score, scoreOnce);
  assert.equal(state.runXp, xpOnce);
  assert.equal(state.caughtCount, caughtOnce);
  assert.equal(state.levelCaught, levelCaughtOnce);
  assert.equal(state.lastCompletedLevelStats?.completionId, completionIdOnce);
});

test('8. Level transitions and retreat cleanly purge prior Lantern, bolts, helper cooldowns, and block modal-hold attacks', () => {
  const state = setupArena(9, 10);
  setActiveHelperCompanion(state, 'helper_mushroom', 1, true);
  const g1 = spawnRegular(state, 'normal', 10, 0.5);

  // Activate Sihirli Fener + stage an in-flight bolt + prime helper cooldown on Level 9
  assert.equal(activateAbility(state, 'ability_magic_lantern').ok, true);
  assert.ok(state.abilities.lanternRemaining > 0);
  state.heroAutoAttack.bolts.push({
    id: 501,
    targetGhostId: g1.id,
    startX: 240,
    startY: 700,
    x: 240,
    y: 500,
    targetX: 240,
    targetY: 320,
    progress: 0.8,
    duration: HERO_AUTO_ATTACK_BOLT_DURATION_SEC,
  });
  state.helperCompanion.autoAttackTimerSec = state.helperCompanion.autoAttackIntervalSec;

  // Complete Level 9 via 10th kill -> triggers advanceToNextLevel(10)
  state.levelCaught = 9;
  const b1 = getBounds(state, g1);
  const finishTap = handlePointerTap(state, b1.cx, b1.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(finishTap.hit, true);
  assert.equal(finishTap.leveledUpTo, 10);
  assert.equal(state.level, 10);
  assert.equal(state.abilities.lanternRemaining, 0, 'Prior level Sihirli Fener must NOT carry into Level 10');
  assert.equal(state.heroAutoAttack.bolts.length, 0, 'Prior level in-flight bolts must NOT carry into Level 10');
  assert.equal(state.heroAutoAttack.targetGhostId, null);
  assert.equal(state.helperCompanion.autoAttackTimerSec, 0, 'Helper cooldown must reset on level transition');

  // Verify enterLevelCompleteRetreat + awaitingLevelCompleteModal blocks abilities, helpers, and taps
  const state2 = setupArena(5, 5);
  setActiveHelperCompanion(state2, 'helper_frost', 3, true);
  const g2 = spawnRegular(state2, 'normal', 20, 0.5);
  assert.equal(activateAbility(state2, 'ability_magic_lantern').ok, true);
  state2.heroAutoAttack.bolts.push({
    id: 502,
    targetGhostId: g2.id,
    startX: 240,
    startY: 700,
    x: 240,
    y: 500,
    targetX: 240,
    targetY: 320,
    progress: 0.5,
    duration: HERO_AUTO_ATTACK_BOLT_DURATION_SEC,
  });
  enterLevelCompleteRetreat(state2, 1.0);
  assert.equal(state2.abilities.lanternRemaining, 0, 'Retreat must clear leftover Lantern timer');
  assert.equal(state2.heroAutoAttack.bolts.length, 0, 'Retreat must purge leftover bolts');
  assert.equal(state2.awaitingLevelCompleteModal, true);

  // Even after retreat timer reaches 0 (modal still open), ability activation & helper attacks remain blocked
  state2.levelCompleteRetreatTimer = 0;
  assert.equal(activateAbility(state2, 'ability_magic_lantern').ok, false);
  state2.helperCompanion.autoAttackTimerSec = state2.helperCompanion.autoAttackIntervalSec;
  stepGame(state2, 0.05, createRng([0.5]));
  assert.equal(g2.hp, 20, 'Helpers and auto-attack must not damage targets while awaitingLevelCompleteModal is true');
});

test('9. Normal ghost combat, secondary effects, and helper CC on normal ghosts remain intact', () => {
  const state = setupArena(5, 4);
  setHeroCombatStats(state, {
    attackPower: 4,
    critChancePct: 0,
    critDamageMultiplier: 2,
    doubleStrikeChancePct: 100,
    chainAttackPct: 100,
    areaDamagePct: 50,
    attackSpeedUpgradeLevel: 0,
  });

  const g1 = spawnRegular(state, 'normal', 20, 0.35);
  const g2 = spawnRegular(state, 'normal', 20, 0.65);

  const b1 = getBounds(state, g1);
  const tap = handlePointerTap(state, b1.cx, b1.hitCy, createRng([0.01]), { source: 'player' });
  assert.equal(tap.hit, true);
  assert.equal(g1.hp, 16);
  assert.ok(g2.hp < 20, 'Normal ghost secondary effects (Double/Chain/Area) must still hit other normal ghosts');

  // Buzul Hayalet STILL freezes/slows normal ghosts cleanly
  setActiveHelperCompanion(state, 'helper_frost', 1, true);
  state.heroAutoAttack.timer = 0;
  state.helperCompanion.autoAttackTimerSec = state.helperCompanion.autoAttackIntervalSec - 0.01;
  stepGame(state, 0.04, createRng([0.5]));
  assert.ok(
    (g1.helperFreezeTimer ?? 0) > 0 || (g2.helperFreezeTimer ?? 0) > 0,
    'Buzul helper must still freeze normal ghosts'
  );
});

test('10. Manual and automatic attacks run independently without interfering with each other', () => {
  const state = setupArena(5, 2);
  const ghost = spawnRegular(state, 'normal', 40, 0.5);
  const intervalSec = getHeroAutoAttackIntervalSec(0);
  state.heroAutoAttack.intervalSec = intervalSec;
  state.heroAutoAttack.timer = 0.55;
  state.selectedTargetGhostId = ghost.id;

  // Manual tap does NOT reset or delay heroAutoAttack.timer
  const b = getBounds(state, ghost);
  const manual = handlePointerTap(state, b.cx, b.hitCy, createRng([0.5]), { source: 'player' });
  assert.equal(manual.hit, true);
  assert.equal(ghost.hp, 38);
  assert.equal(state.heroAutoAttack.timer, 0.55);

  // Remaining (intervalSec - 0.55)s fires the scheduled auto-attack bolt right on time
  const remaining = intervalSec - 0.55 + HERO_AUTO_ATTACK_BOLT_DURATION_SEC + 0.08;
  const steps = Math.ceil(remaining / 0.04);
  for (let i = 0; i < steps; i += 1) {
    stepGame(state, 0.04, createRng([0.5]));
  }
  assert.equal(ghost.hp, 36, 'Auto-attack fires on its own cadence independently of manual tap');
});
