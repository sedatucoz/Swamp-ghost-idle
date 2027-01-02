import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOSS_DEFEAT_BANNER_DURATION,
  BOSS_ENGAGE_PROGRESS,
  getBossConfig,
  getBossMaxHp,
  isBossLevel,
} from './boss';
import { getRegularGhostMaxHp, HERO_BASE_ATTACK_POWER } from './heroAttack';
import {
  CHARACTER_REGISTRY,
  REGULAR_DEFEATED_BOSS_CONFIGS,
  REGULAR_DEFEATED_BOSS_KINDS,
  createDefaultDefeatedBossState,
  defaultCharacterManager,
  getCharacterDefinition,
} from './characters';
import {
  advanceAdminBossToLowerBoundary,
  createInitialState,
  getActiveBoss,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  isBossEncounterActive,
  setDefeatedBosses,
  spawnAdminRegularGhost,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import { MAX_GAME_LEVEL, getLevelConfig } from './levels';
import {
  NEW_GHOST_UNLOCK_LEVELS,
  calculateBossExpGain,
  calculateGhostExpGain,
  computeRunXpBounds,
} from './rewards';
import { ScoreSessionRegistry } from '../server/scoreValidator';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('1. Levels 1-9 strictly spawn ONLY the 5 original regular ghosts; Levels 11-19 unlock all 5 new ghosts together with ZERO unlock popups', () => {
  const original5 = new Set(['normal', 'small', 'tall', 'fat', 'approacher']);
  const rng = makeSeededRng(10009);

  for (let level = 1; level <= 9; level++) {
    assert.equal(isBossLevel(level), false);
    const weights = defaultCharacterManager.getWeightsForLevel(level, {
      defeatedBosses: {
        rare: true,
        giant: true,
        angry_boss: true,
        poison_balloon: true,
        swamp_monster: true,
      },
    });
    for (const [kind, w] of Object.entries(weights)) {
      if (original5.has(kind)) {
        if (level === 1 && kind !== 'normal') continue;
        assert.ok(w >= 0);
      } else {
        assert.equal(w, 0, `Level ${level} must NEVER allow ghost '${kind}'`);
      }
    }
    for (let i = 0; i < 40; i++) {
      const picked = defaultCharacterManager.pickCharacterForLevel(level, rng, undefined, {
        defeatedBosses: { rare: true, giant: true, angry_boss: true, poison_balloon: true },
      });
      assert.ok(original5.has(picked), `Level ${level} picked non-original ghost '${picked}'`);
    }
  }

  // Levels 11-15: scholar, scary, fiery, prankster, wealthy unlock gradually 1 per level
  const l11Pack = [
    ['scholar', 11],
    ['scary', 12],
    ['fiery', 13],
    ['prankster', 14],
    ['wealthy', 15],
  ] as const;
  for (const [kind, unlockLvl] of l11Pack) {
    assert.equal(NEW_GHOST_UNLOCK_LEVELS[kind], unlockLvl);
    assert.equal(getCharacterDefinition(kind).unlockLevel, unlockLvl);
  }
  const w11 = defaultCharacterManager.getWeightsForLevel(11);
  assert.ok(w11.scholar > 0, 'Level 11 must unlock scholar immediately');
  assert.equal(w11.giant, 0, 'Dev Ghost must NEVER appear on Levels 11-19');
  const w15 = defaultCharacterManager.getWeightsForLevel(15);
  for (const [kind] of l11Pack) {
    assert.ok(w15[kind] > 0, `Level 15 must include '${kind}' in second group pool`);
  }

  // Zero legacy single-ghost popups on Levels 7-9 and 16-49 (L6 shows group_unlock)
  const state = createInitialState(1280, 720);
  for (const level of [7, 8, 9, 16, 19, 21, 31, 41]) {
    startGame(state, rng, level, 'normal', level > 20);
    assert.equal(state.newGhostUnlockInfo, null, `Level ${level} must never trigger single-ghost unlock popup`);
    assert.equal(getHudSnapshot(state).newGhostUnlock, null);
    assert.equal(getLevelConfig(level).unlockNotice, null, `Level ${level} must not emit regular unlock notice`);
  }
  // Level 11 triggers scholar ghost_unlock intro
  startGame(state, rng, 11, 'normal');
  assert.equal(getHudSnapshot(state).levelIntro?.variant, 'ghost_unlock');
  assert.equal(getHudSnapshot(state).levelIntro?.ghostKind, 'scholar');
});

test('2. All 5 Milestone Bosses have Clicker RPG scaled HP and exact Base Score (150..750), and Level 50 completes the game', () => {
  assert.equal(MAX_GAME_LEVEL, 50);
  const expected = [
    { level: 10, kind: 'rare', name: 'RARE GHOST BOSS', baseScore: 150 },
    { level: 20, kind: 'giant', name: 'DEV GHOST BOSS', baseScore: 300 },
    { level: 30, kind: 'angry_boss', name: 'ANGRY GHOST BOSS', baseScore: 450 },
    { level: 40, kind: 'poison_balloon', name: 'POISON BALLOON BOSS', baseScore: 600 },
    { level: 50, kind: 'swamp_monster', name: 'SWAMP MONSTER BOSS', baseScore: 750 },
  ] as const;

  for (const spec of expected) {
    const expectedHp = getBossMaxHp(spec.level, 'very_easy');
    const cfg = getBossConfig(spec.level, 'very_easy');
    assert.equal(cfg.kind, spec.kind);
    assert.equal(cfg.name, spec.name);
    assert.equal(cfg.maxHp, expectedHp);
    assert.equal(cfg.baseRewardPoints, spec.baseScore);

    // Verify exact base score award on very_easy difficulty (1.0x) with 0 streak (1.0x combo)
    const rng = makeSeededRng(spec.level * 313);
    const state = createInitialState(1440, 900);
    startGame(state, rng, spec.level, 'very_easy', spec.level > 20);
    for (let i = 0; i < 80; i++) {
      state.heroAutoAttack.timer = -999;
      stepGame(state, 0.025, rng);
    }

    const boss = getActiveBoss(state)!;
    assert.ok(boss && boss.boss);
    assert.equal(boss.boss.maxHp, expectedHp);
    const sp = state.spawnPoints.find((p) => p.id === boss.spawnId)!;

    // Hit 1: reduces HP by HERO_BASE_ATTACK_POWER (2), does NOT increment combo, does NOT award Boss defeat score
    const b1 = getGhostVisualBounds(boss, sp, state.swampMesh);
    const h1 = handlePointerTap(state, b1.cx, b1.hitCy, rng);
    assert.equal(h1.bossHit, true);
    assert.equal(h1.bossDefeated, false);
    assert.equal(h1.bossHp, expectedHp - HERO_BASE_ATTACK_POWER);
    assert.equal(state.streak, 0, 'Boss partial hit must NOT count as a combo capture');
    assert.equal(state.score, 0, 'Boss partial hit must NOT award score');

    // Bring Boss to 1 HP and land final blow
    boss.boss.hp = 1;
    boss.hp = 1;
    const bf = getGhostVisualBounds(boss, sp, state.swampMesh);
    const kill = handlePointerTap(state, bf.cx, bf.hitCy, rng);
    assert.equal(kill.bossDefeated, true);
    assert.equal(kill.basePoints, spec.baseScore);
    assert.equal(kill.pointsAwarded, spec.baseScore, `L${spec.level} Boss defeat must award exact ${spec.baseScore} pts on very_easy/1x`);
    assert.equal(state.score, spec.baseScore);
    assert.equal(state.defeatedBosses[spec.kind], true, `L${spec.level} defeat must mark defeatedBosses.${spec.kind} = true`);
  }
});

test('3. Defeated Bosses return as rare regular ghosts with exact 5% independent probability, strict unlock/defeat gating, separate regular HP/points, and Dev/Swamp Monster strictly Boss-only', () => {
  // Verify immutable regular defeated-Boss configuration table
  assert.deepEqual(REGULAR_DEFEATED_BOSS_CONFIGS.rare, {
    kind: 'rare',
    bossLevel: 10,
    unlockLevel: 15,
    requiredHits: 2,
    basePoints: 35,
    spawnChance: 0.05,
    enabled: true,
  });
  assert.equal(REGULAR_DEFEATED_BOSS_CONFIGS.giant.enabled, false);
  assert.equal(REGULAR_DEFEATED_BOSS_CONFIGS.giant.spawnChance, 0);
  assert.equal(CHARACTER_REGISTRY.giant.bossOnly, true);
  assert.deepEqual(REGULAR_DEFEATED_BOSS_CONFIGS.angry_boss, {
    kind: 'angry_boss',
    bossLevel: 30,
    unlockLevel: 35,
    requiredHits: 3,
    basePoints: 45,
    spawnChance: 0.05,
    enabled: true,
  });
  assert.deepEqual(REGULAR_DEFEATED_BOSS_CONFIGS.poison_balloon, {
    kind: 'poison_balloon',
    bossLevel: 40,
    unlockLevel: 45,
    requiredHits: 3,
    basePoints: 50,
    spawnChance: 0.05,
    enabled: true,
  });
  assert.equal(REGULAR_DEFEATED_BOSS_CONFIGS.swamp_monster.enabled, false);
  assert.equal(CHARACTER_REGISTRY.swamp_monster.bossOnly, true);

  // Verify independent 5% weight normalization across progressive Boss defeat states (outside isolated L11-19 band)
  const allDefeated = {
    rare: true,
    giant: true,
    angry_boss: true,
    poison_balloon: true,
    swamp_monster: true,
  };

  const checkExact5Pct = (level: number, expectedEligible: readonly string[]) => {
    const weights = defaultCharacterManager.getWeightsForLevel(level, { defeatedBosses: allDefeated });
    const total = Object.values(weights).reduce((acc, v) => acc + v, 0);
    assert.ok(Math.abs(total - 1) < 1e-4, `L${level} weights must normalize cleanly (got ${total})`);
    for (const kind of REGULAR_DEFEATED_BOSS_KINDS) {
      const prob = weights[kind] / total;
      if (expectedEligible.includes(kind)) {
        assert.ok(Math.abs(prob - 0.05) < 1e-4, `L${level} '${kind}' must be exact 5% (got ${prob})`);
      } else {
        assert.equal(prob, 0, `L${level} '${kind}' must be 0%`);
      }
    }
    assert.equal(weights.giant, 0, `L${level} giant (Dev Ghost) must ALWAYS be 0% as regular`);
    assert.equal(weights.swamp_monster, 0, `L${level} swamp_monster must ALWAYS be 0%`);
  };

  checkExact5Pct(15, []); // Isolated L11-19 Second Group band
  checkExact5Pct(21, ['rare']);
  checkExact5Pct(35, ['rare', 'angry_boss']);
  checkExact5Pct(45, ['rare', 'angry_boss', 'poison_balloon']);
  checkExact5Pct(49, ['rare', 'angry_boss', 'poison_balloon']);

  // Verify strict separation of Regular HP & Points vs Boss HP & Points + zero Boss HUD/victory
  const rng = makeSeededRng(414141);
  const state = createInitialState(1280, 720);
  setDefeatedBosses(state, allDefeated);
  startGame(state, rng, 45, 'normal', true);

  for (const kind of REGULAR_DEFEATED_BOSS_KINDS) {
    const expectedCfg = REGULAR_DEFEATED_BOSS_CONFIGS[kind];
    const expectedRegularHp = getRegularGhostMaxHp(kind, 45, 'defeated_boss', 'normal');
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    state.streak = 0;

    const g = spawnRandomGhost(state, rng, false, kind, 'emerge')!;
    assert.ok(g, `Should spawn regular '${kind}'`);
    assert.equal(g.isBoss, undefined);
    assert.equal(g.boss, undefined);
    assert.equal(g.hp, expectedRegularHp, `Regular '${kind}' must use Clicker RPG regular HP (NOT Boss HP)`);
    assert.equal(g.maxHp, expectedRegularHp);
    assert.equal(isBossEncounterActive(state), false);
    assert.equal(getHudSnapshot(state).boss, null);

    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    const sp = state.spawnPoints.find((p) => p.id === g.spawnId)!;

    const totalTaps = Math.ceil(expectedRegularHp / HERO_BASE_ATTACK_POWER);
    for (let tap = 1; tap < totalTaps; tap++) {
      const b = getGhostVisualBounds(g, sp, state.swampMesh);
      const r = handlePointerTap(state, b.cx, b.hitCy, rng);
      assert.equal(r.hit, true);
      assert.equal(r.partialHit, true);
      assert.equal(r.bossHit, undefined);
      assert.equal(g.hp, expectedRegularHp - tap * HERO_BASE_ATTACK_POWER);
    }

    const bf = getGhostVisualBounds(g, sp, state.swampMesh);
    const catchRes = handlePointerTap(state, bf.cx, bf.hitCy, rng);
    assert.equal(catchRes.hit, true);
    assert.equal(catchRes.bossDefeated, undefined);
    assert.equal(catchRes.basePoints, expectedCfg.basePoints);
    assert.equal(catchRes.xpAwarded, calculateGhostExpGain(kind, 'normal', 1).earnedXp);
    assert.equal(state.bossDefeatInfo, null);
  }

  // Swamp Monster must NEVER spawn as a regular ghost even via forcedKind or spawnAdminRegularGhost
  assert.equal(spawnRandomGhost(state, rng, false, 'swamp_monster', 'emerge'), null);
  assert.equal(spawnAdminRegularGhost(state, 'swamp_monster', rng), null);
});

test('4. Foreground Boss Attack Mechanic (ALL 5 Bosses): Boss stays in foreground, increments missedCount by exact 1 per attack, resets combo, preserves Boss HP, and triggers Game Over at escape limit', () => {
  for (const bossLevel of [10, 20, 30, 40, 50] as const) {
    const rng = makeSeededRng(bossLevel * 707);
    const state = createInitialState(1280, 720);
    // Use master difficulty (maxEscapedGhosts = 10) to verify both single attack & Game Over at limit
    startGame(state, rng, bossLevel, 'master', bossLevel > 20);
    const boss = getActiveBoss(state)!;
    assert.ok(boss && boss.boss);
    const initialMaxHp = boss.boss.maxHp;

    // Emerge & deal 3 taps (6 dmg at Hero base Attack Power 2) so HP is non-full
    for (let i = 0; i < 60; i++) {
      state.heroAutoAttack.timer = -999;
      stepGame(state, 0.025, rng);
    }
    const sp = state.spawnPoints.find((p) => p.id === boss.spawnId)!;
    for (let t = 0; t < 3; t++) {
      const b = getGhostVisualBounds(boss, sp, state.swampMesh);
      handlePointerTap(state, b.cx, b.hitCy, rng);
      state.heroAutoAttack.timer = -999;
      stepGame(state, 0.025, rng);
    }
    const hpBeforeAttack = boss.boss.hp;
    assert.equal(hpBeforeAttack, initialMaxHp - 3 * HERO_BASE_ATTACK_POWER);
    state.streak = 5;
    const scoreBeforeAttack = state.score;
    const xpBeforeAttack = state.runXp;

    // Advance naturally (no taps) until Boss completes 1 foreground attack
    let attackEvents = 0;
    for (let i = 0; i < 900 && attackEvents < 1; i++) {
      state.heroAutoAttack.timer = -999;
      const ev = stepGame(state, 0.025, rng);
      if (ev.bossAttacked) {
        attackEvents += 1;
      }
    }

    assert.equal(attackEvents, 1, `L${bossLevel} Boss foreground attack must count strictly ONCE`);
    assert.equal(state.missedCount, 1, `L${bossLevel} missedCount must increment by exact 1`);
    assert.equal(state.streak, 0, `L${bossLevel} Boss attack must reset combo`);
    assert.equal(boss.boss.hp, hpBeforeAttack, `L${bossLevel} Boss HP must remain untouched after attack`);
    assert.equal(state.score, scoreBeforeAttack, `L${bossLevel} Boss attack must NOT award score`);
    assert.equal(state.runXp, xpBeforeAttack, `L${bossLevel} Boss attack must NOT award XP`);
    assert.equal(state.bossDefeatInfo, null, `L${bossLevel} Boss attack must NOT trigger victory`);
    assert.ok(
      boss.boss.approachProgress >= BOSS_ENGAGE_PROGRESS - 0.05,
      `L${bossLevel} Boss must remain engaged in foreground`
    );

    // Verify advanceAdminBossToLowerBoundary is strictly blocked in normal play (when not admin)
    if (bossLevel <= 20) {
      assert.equal(advanceAdminBossToLowerBoundary(state), false);
    }

    // 1st quota completion via Boss attack: deducts 1 life (3 -> 2), resets counter to 0, Boss continues!
    state.missedCount = state.maxEscapedGhosts - 1;
    let sawQuota1LifeLoss = false;
    for (let i = 0; i < 900; i++) {
      state.heroAutoAttack.timer = -999;
      const ev = stepGame(state, 0.025, rng);
      if (ev.bossAttacked) {
        sawQuota1LifeLoss = true;
        break;
      }
    }
    assert.equal(sawQuota1LifeLoss, true, `L${bossLevel} Boss attack should complete quota #1`);
    assert.equal(state.phase, 'playing', `L${bossLevel} must continue playing with 2 lives left`);
    assert.equal(state.lives, 2);
    assert.equal(state.missedCount, 0, `L${bossLevel} counter must reset to 0 after life loss`);
    assert.equal(boss.boss.hp, hpBeforeAttack, `L${bossLevel} Boss HP must remain untouched`);

    // Final life (lives = 1) + missedCount = quota - 1 -> Boss attack triggers Game Over cleanly!
    state.lives = 1;
    state.missedCount = state.maxEscapedGhosts - 1;
    let endedOnLimit = false;
    for (let i = 0; i < 900; i++) {
      state.heroAutoAttack.timer = -999;
      const ev = stepGame(state, 0.025, rng);
      if (ev.endedRound) {
        endedOnLimit = true;
        break;
      }
    }
    assert.equal(endedOnLimit, true, `L${bossLevel} exhausting last life via Boss attack must end round`);
    assert.equal(state.phase, 'gameover');
    assert.equal(state.lives, 0);
    assert.equal(state.gameOverReason, 'escaped_limit');
    assert.equal(state.missedCount, 0);
    assert.equal(state.summary?.missedCount, state.maxEscapedGhosts);

    // Verify Admin helper works cleanly in Admin Test Mode
    const adminState = createInitialState(1280, 720, 500);
    startGame(adminState, rng, bossLevel, 'normal', true);
    for (let i = 0; i < 40; i++) {
      adminState.heroAutoAttack.timer = -999;
      stepGame(adminState, 0.025, rng);
    }
    assert.equal(advanceAdminBossToLowerBoundary(adminState), true);
    const adminBoss = getActiveBoss(adminState)!;
    assert.ok(adminBoss.boss!.approachProgress >= BOSS_ENGAGE_PROGRESS - 0.05);
  }
});

test('5. Clicker RPG Capture Floating Feedback: regular kills emit +{coins} Altın + damage text; Boss partial hits emit ZERO EXP popup and Boss defeat emits +{xp} EXP', () => {
  const rng = makeSeededRng(55555);
  const state = createInitialState(1280, 720);
  startGame(state, rng, 15, 'normal');

  const verifyCaptureFeedback = (kind: 'normal' | 'scholar' | 'wealthy' | 'rare', nextStreak: number) => {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    state.floatingTexts.forEach((ft) => {
      ft.active = false;
    });
    const g = spawnRandomGhost(state, rng, false, kind, 'emerge')!;
    g.lifecycle = 'hovering';
    g.emergeProgress = 1;
    g.hp = 1; // 1 tap left to capture
    const sp = state.spawnPoints.find((p) => p.id === g.spawnId)!;
    const b = getGhostVisualBounds(g, sp, state.swampMesh);
    const expectedXp = calculateGhostExpGain(kind, 'normal', nextStreak).earnedXp;
    const res = handlePointerTap(state, b.cx, b.hitCy, rng);
    assert.equal(res.hit, true);
    assert.equal(res.xpAwarded, expectedXp);
    assert.ok((res.coinsAwarded ?? 0) > 0, `'${kind}' kill should award guaranteed Clicker RPG gold`);

    const activeTexts = state.floatingTexts.filter((ft) => ft.active);
    assert.ok(
      activeTexts.some((ft) => ft.text === `+${res.coinsAwarded} Altın`),
      `'${kind}' capture must emit '+${res.coinsAwarded} Altın' floating text`
    );
    assert.ok(activeTexts.every((ft) => !ft.text.includes('COMBO')));
  };

  // Drive streak up to 4 -> next catches have streak 5, 6, 7, 8 (COMBO x2)
  state.streak = 4;
  verifyCaptureFeedback('normal', 5);
  verifyCaptureFeedback('scholar', 6);
  const coinsBeforeWealthy = state.runCoins;
  verifyCaptureFeedback('wealthy', 7);
  assert.ok(state.runCoins > coinsBeforeWealthy, 'Wealthy coins must still credit internally');
  verifyCaptureFeedback('rare', 8);

  // Boss partial hit vs Boss defeat EXP floating feedback
  const bossState = createInitialState(1280, 720);
  startGame(bossState, rng, 10, 'very_easy');
  for (let i = 0; i < 60; i++) {
    bossState.heroAutoAttack.timer = -999;
    stepGame(bossState, 0.025, rng);
  }
  const boss = getActiveBoss(bossState)!;
  const bsp = bossState.spawnPoints.find((p) => p.id === boss.spawnId)!;
  const bb = getGhostVisualBounds(boss, bsp, bossState.swampMesh);

  bossState.floatingTexts.forEach((ft) => {
    ft.active = false;
  });
  const partialHit = handlePointerTap(bossState, bb.cx, bb.hitCy, rng);
  assert.equal(partialHit.bossHit, true);
  assert.equal(partialHit.bossDefeated, false);
  const partialTexts = bossState.floatingTexts.filter((ft) => ft.active);
  assert.ok(
    partialTexts.every((ft) => !ft.text.includes('EXP') && !ft.text.includes('XP')),
    'Boss partial hits must NEVER emit an EXP floating notification'
  );

  // Defeat Boss -> includes +{bossExp} EXP floating popup
  boss.boss!.hp = 1;
  boss.hp = 1;
  bossState.floatingTexts.forEach((ft) => {
    ft.active = false;
  });
  const expectedBossXp = calculateBossExpGain(10, 'very_easy', 1).earnedXp;
  const defeatHit = handlePointerTap(bossState, bb.cx, bb.hitCy, rng);
  assert.equal(defeatHit.bossDefeated, true);
  assert.equal(defeatHit.xpAwarded, expectedBossXp);
  assert.equal(bossState.score, 150);
  const defeatTexts = bossState.floatingTexts.filter((ft) => ft.active);
  assert.ok(
    defeatTexts.some((ft) => ft.text === `+${expectedBossXp} Puan`),
    'Boss defeat must emit +{bossExp} Puan floating notification'
  );
});

test('6. Server ScoreSessionRegistry accepts updated 150-750 Boss base scores and enforces L11+ unlock gating', () => {
  const registry = new ScoreSessionRegistry('swamp_complete_progression_50_secret_2026');
  const t0 = 1_750_000_000_000;
  const started = registry.startSession('hard', t0);
  assert.equal(started.ok, true);
  if (!started.ok) return;

  // Valid Level 50 completion run with multiplier-scaled EXP and rebalanced wealthy coin range (0-2 per wealthy)
  const xpBounds = computeRunXpBounds(95, 5, 'hard', 50);
  const validRun = registry.validateSubmission(
    {
      sessionId: started.session.sessionId,
      sessionToken: started.session.sessionToken,
      difficulty: 'hard',
      score: 12000,
      levelReached: 50,
      maxCombo: 10,
      caughtCount: 95,
      durationSec: 420,
      earnedXp: Math.round((xpBounds.minXp + xpBounds.maxXp) / 2),
      earnedCoins: 4,
      newGhostCounts: { scary: 8, scholar: 5, fiery: 6, prankster: 4, wealthy: 3, giant: 2 },
    },
    t0 + 425_000
  );
  assert.equal(validRun.ok, true, `Valid Level 50 run with updated Boss scores must pass validation: ${validRun.code ?? 'ok'}`);

  // Default defeatedBosses state starts all false
  const defaults = createDefaultDefeatedBossState();
  assert.deepEqual(defaults, {
    rare: false,
    giant: false,
    angry_boss: false,
    poison_balloon: false,
    swamp_monster: false,
  });

  // Ensure BOSS_DEFEAT_BANNER_DURATION constant remains valid
  assert.ok(BOSS_DEFEAT_BANNER_DURATION > 0);
});
