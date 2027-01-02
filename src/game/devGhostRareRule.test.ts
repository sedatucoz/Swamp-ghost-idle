import test from 'node:test';
import assert from 'node:assert/strict';
import { BOSS_DEFEAT_BANNER_DURATION, getBossConfig, getBossMaxHp, isBossLevel } from './boss';
import { CHARACTER_REGISTRY, defaultCharacterManager, REGULAR_DEFEATED_BOSS_CONFIGS } from './characters';
import {
  createInitialState,
  getActiveBoss,
  getGhostVisualBounds,
  getHudSnapshot,
  handlePointerTap,
  isBossEncounterActive,
  spawnRandomGhost,
  startGame,
  stepGame,
} from './engine';
import { getHeroAttackPower, getRegularGhostMaxHp } from './heroAttack';
import { isCoreReferenceGhostKind, REFERENCE_GHOST_SPRITES } from './referenceGhostSprites';
import { calculateGhostExpGain } from './rewards';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('1. Before Level 20 Boss is defeated, Dev Ghost NEVER spawns as a regular ghost at ANY level (1-49)', () => {
  const rng = makeSeededRng(20262101);

  for (let level = 1; level <= 49; level++) {
    if (isBossLevel(level)) continue;
    const weights = defaultCharacterManager.getWeightsForLevel(level, { devBossDefeated: false });
    assert.equal(weights.giant, 0, `Level ${level} must have giant weight=0 before L20 Boss defeat`);
  }

  // Even live engine spawning on Level 21, 25, 35, 45 with devBossDefeated=false produces ZERO Dev Ghosts
  for (const level of [11, 15, 19, 21, 25, 35, 45]) {
    const state = createInitialState(1280, 720);
    startGame(state, rng, level, 'normal');
    assert.equal(state.devBossDefeated, false);

    for (let i = 0; i < 200; i++) {
      state.ghosts = [];
      state.spawnPoints = [];
      state.poolSurfaces = [];
      const spawned = spawnRandomGhost(state, rng, false);
      assert.ok(spawned);
      assert.notEqual(
        spawned.kind,
        'giant',
        `Level ${level} spawned regular Dev Ghost before Level 20 Boss was defeated`
      );
    }
  }
});

test('2. Even AFTER Level 20 Boss is defeated, Dev Ghost NEVER spawns in regular encounters before Level 21', () => {
  const rng = makeSeededRng(20262102);

  for (let level = 1; level <= 19; level++) {
    if (isBossLevel(level)) continue;
    const weights = defaultCharacterManager.getWeightsForLevel(level, { devBossDefeated: true });
    assert.equal(
      weights.giant,
      0,
      `Level ${level} must have giant weight=0 even after L20 Boss defeat`
    );

    const state = createInitialState(1280, 720);
    state.devBossDefeated = true;
    startGame(state, rng, level, 'normal');
    for (let i = 0; i < 80; i++) {
      state.ghosts = [];
      state.spawnPoints = [];
      state.poolSurfaces = [];
      const spawned = spawnRandomGhost(state, rng, false);
      assert.ok(spawned);
      assert.notEqual(spawned.kind, 'giant', `Level ${level} must never spawn regular Dev Ghost`);
    }
  }
});

test('3. Defeating Level 20 DEV GHOST BOSS unlocks extremely rare Level 21+ regular encounters (Admin L21+)', () => {
  const rng = makeSeededRng(20262103);
  const baseDmg = getHeroAttackPower(0);
  const expectedBossHp = getBossMaxHp(20, 'normal');
  const state = createInitialState(1440, 900);
  startGame(state, rng, 20, 'normal', true);

  assert.equal(state.devBossDefeated, false);
  const boss = getActiveBoss(state);
  assert.ok(boss && boss.boss);
  assert.equal(boss.kind, 'giant');
  assert.equal(boss.boss.maxHp, expectedBossHp);
  assert.equal(getBossConfig(20).maxHp, expectedBossHp);

  for (let i = 0; i < 160; i++) {
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  const bossSpawn = state.spawnPoints.find((sp) => sp.id === boss.spawnId)!;

  const totalHitsNeeded = Math.ceil(expectedBossHp / baseDmg);
  for (let hit = 1; hit < totalHitsNeeded; hit++) {
    const b = getGhostVisualBounds(boss, bossSpawn, state.swampMesh);
    const res = handlePointerTap(state, b.cx, b.hitCy, rng);
    assert.equal(res.bossHit, true);
    assert.equal(res.bossDefeated, false);
    state.heroAutoAttack.timer = -999;
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.devBossDefeated, false, 'Dev Boss must not unlock before HP reaches 0');

  // Final hit -> Defeats Level 20 Boss & unlocks Dev Ghost rare regular encounters
  const finalB = getGhostVisualBounds(boss, bossSpawn, state.swampMesh);
  const kill = handlePointerTap(state, finalB.cx, finalB.hitCy, rng);
  assert.equal(kill.bossDefeated, true);
  assert.equal(state.devBossDefeated, true, 'Defeating Level 20 Boss must unlock devBossDefeated');

  // Step through Boss defeat banner -> Level 21 starts cleanly in Admin L21+ test mode
  for (let i = 0; i < Math.ceil((BOSS_DEFEAT_BANNER_DURATION + 2.4) / 0.025); i++) {
    stepGame(state, 0.025, rng);
  }
  assert.equal(state.level, 21);
  assert.equal(state.devBossDefeated, true);

  // Current rule: Dev Ghost ('giant') is strictly Boss-only (REGULAR_DEFEATED_BOSS_CONFIGS.giant.enabled === false),
  // whereas defeated returnable Bosses (e.g. 'rare' at L15+) retain exact 5% independent probability.
  assert.equal(REGULAR_DEFEATED_BOSS_CONFIGS.giant.enabled, false);
  for (const level of [21, 25, 35, 45]) {
    const weights = defaultCharacterManager.getWeightsForLevel(level, {
      devBossDefeated: true,
      defeatedBosses: { rare: true, giant: true },
    });
    assert.equal(weights.giant, 0, `L${level} giant must stay 0 under Boss-only Dev Ghost rule`);
    const total = Object.values(weights).reduce((acc, v) => acc + v, 0);
    const rareProb = weights.rare / total;
    assert.ok(
      Math.abs(rareProb - 0.05) < 0.001,
      `L${level} defeated rare Boss probability ${rareProb} must equal exact 5% (0.05)`
    );
  }
});

test('4. Post-defeat Level 21+ regular spawning keeps Dev Ghost Boss-only and produces ~5% non-consecutive rare returns', () => {
  const rng = makeSeededRng(20262104);
  const state = createInitialState(1280, 720);
  state.devBossDefeated = true;
  state.defeatedBosses.giant = true;
  state.defeatedBosses.rare = true;
  startGame(state, rng, 25, 'normal', true);

  let giantCount = 0;
  let defeatedBossRareCount = 0;
  let specialRareCount = 0;
  let lastWasDefeatedBossRare = false;
  let lastWasSpecialRare = false;
  let minGapBetweenDefeatedBossRares = Infinity;
  let spawnsSinceLastDefeatedBossRare = 999;

  const totalSamples = 2500;
  for (let i = 0; i < totalSamples; i++) {
    state.ghosts = [];
    state.spawnPoints = [];
    state.poolSurfaces = [];
    const g = spawnRandomGhost(state, rng, false);
    assert.ok(g);
    if (g.kind === 'giant') {
      giantCount += 1;
    }
    if (g.kind === 'rare' && g.encounterCategory === 'defeated_boss') {
      assert.equal(
        lastWasDefeatedBossRare,
        false,
        'Returnable rare Boss must NEVER spawn consecutively'
      );
      if (defeatedBossRareCount > 0) {
        minGapBetweenDefeatedBossRares = Math.min(
          minGapBetweenDefeatedBossRares,
          spawnsSinceLastDefeatedBossRare
        );
      }
      defeatedBossRareCount += 1;
      lastWasDefeatedBossRare = true;
      spawnsSinceLastDefeatedBossRare = 0;
    } else {
      lastWasDefeatedBossRare = false;
      spawnsSinceLastDefeatedBossRare += 1;
    }

    if (g.encounterCategory === 'rare_special') {
      assert.equal(
        lastWasSpecialRare,
        false,
        'Special Rare Ghost encounter must NEVER spawn consecutively'
      );
      specialRareCount += 1;
      lastWasSpecialRare = true;
    } else {
      lastWasSpecialRare = false;
    }
  }

  assert.equal(giantCount, 0, 'Dev Ghost must remain strictly Boss-only in regular Level 25 spawning');
  assert.ok(
    defeatedBossRareCount >= 50,
    `Expected ~5% returnable rare Boss in ${totalSamples} L25 samples, got ${defeatedBossRareCount}`
  );
  assert.ok(
    defeatedBossRareCount / totalSamples <= 0.065,
    `Returnable rare Boss rate ${((defeatedBossRareCount / totalSamples) * 100).toFixed(2)}% must remain bounded around 5%`
  );
  assert.ok(
    minGapBetweenDefeatedBossRares >= 1,
    `Expected >= 1 non-rare spawn between returnable rare Boss appearances, got min gap ${minGapBetweenDefeatedBossRares}`
  );
  assert.ok(specialRareCount > 0, 'Special Rare Ghost should also appear at Level 25');
});

test('5. Regular Dev Ghost uses original reference artwork, scaled regular HP (NOT Boss HP), and triggers ZERO Boss HUD/music/defeat logic', () => {
  assert.equal(isCoreReferenceGhostKind('giant'), true);
  assert.equal(REFERENCE_GHOST_SPRITES.giant.url, '/assets/ghosts/giant.png');
  assert.equal(CHARACTER_REGISTRY.giant.requiredHits, 4);

  const rng = makeSeededRng(20262105);
  const baseDmg = getHeroAttackPower(0);
  const state = createInitialState(1280, 720);
  state.devBossDefeated = true;
  startGame(state, rng, 21, 'normal', true);
  state.ghosts = [];
  state.spawnPoints = [];
  state.poolSurfaces = [];

  const regularGiant = spawnRandomGhost(state, rng, false, 'giant', 'emerge');
  assert.ok(regularGiant);
  const expectedRegularHp = getRegularGhostMaxHp('giant', 21, 'standard', 'normal');
  assert.equal(regularGiant.kind, 'giant');
  assert.equal(regularGiant.isBoss, undefined);
  assert.equal(regularGiant.boss, undefined);
  assert.equal(
    regularGiant.hp,
    expectedRegularHp,
    `Regular Dev Ghost must use balanced Clicker RPG regular HP (${expectedRegularHp}), NOT Boss health`
  );
  assert.ok(regularGiant.hp < getBossMaxHp(20, 'normal'));
  assert.equal(regularGiant.maxHp, expectedRegularHp);
  assert.equal(getActiveBoss(state), null, 'Regular Dev Ghost must NOT register as active Boss');
  assert.equal(isBossEncounterActive(state), false, 'Regular Dev Ghost must NOT activate Boss encounter');
  assert.equal(getHudSnapshot(state).boss, null, 'Regular Dev Ghost must NOT trigger Boss health bar HUD');

  // Make it hover and tap until lethal hit -> survives partial hits with zero Boss flags
  regularGiant.lifecycle = 'hovering';
  regularGiant.emergeProgress = 1;
  const sp = state.spawnPoints.find((s) => s.id === regularGiant.spawnId)!;
  const totalTapsNeeded = Math.ceil(expectedRegularHp / baseDmg);

  for (let tap = 1; tap < totalTapsNeeded; tap++) {
    const b = getGhostVisualBounds(regularGiant, sp, state.swampMesh);
    const res = handlePointerTap(state, b.cx, b.hitCy, rng);
    assert.equal(res.hit, true);
    assert.equal(res.partialHit, true);
    assert.equal(res.bossHit, undefined, 'Regular Dev Ghost tap must NOT set bossHit');
    assert.equal(res.bossDefeated, undefined, 'Regular Dev Ghost tap must NOT set bossDefeated');
    assert.equal(regularGiant.hp, expectedRegularHp - tap * baseDmg);
    assert.equal(regularGiant.caught, false);
    assert.equal(state.bossDefeatTimer, 0);
    assert.equal(state.bossDefeatInfo, null);
  }

  // Final tap catches regular Dev Ghost cleanly as a normal ghost
  const bFinal = getGhostVisualBounds(regularGiant, sp, state.swampMesh);
  const catchRes = handlePointerTap(state, bFinal.cx, bFinal.hitCy, rng);
  assert.equal(catchRes.hit, true);
  assert.equal(catchRes.bossHit, undefined);
  assert.equal(catchRes.bossDefeated, undefined);
  assert.equal(catchRes.ghostKind, 'giant');
  assert.equal(catchRes.basePoints, 60);
  assert.equal(catchRes.xpAwarded, calculateGhostExpGain('giant', 'normal', 1).earnedXp);
  assert.equal(regularGiant.caught, true);
  assert.equal(state.newGhostCounts.giant, 1);
  assert.equal(state.bossDefeatTimer, 0, 'Regular Dev Ghost catch must NEVER trigger Boss victory sequence');
  assert.equal(state.bossDefeatInfo, null, 'Regular Dev Ghost catch must NEVER trigger Boss defeat banner');
});
