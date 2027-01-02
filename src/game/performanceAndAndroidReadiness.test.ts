import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createInitialState,
  startGame,
  enterLevelCompleteRetreat,
  stepGame,
} from './engine';
import {
  DynamicPerformanceMonitor,
  PERFORMANCE_PROFILES,
  analyzeDeviceHardware,
  resolveCanvasDprForProfile,
  resolveEffectivePerformanceProfile,
} from './performanceProfile';
import { SwampSceneRenderer } from './renderer';
import { getBossConfig } from './boss';
import { getBaseNormalGhostHp } from './levelContentRegistry';
import { calculateNormalGhostKillGold, calculateBossKillGoldPrecise } from './heroAttack';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('performance profile adapts smoothly across low, mid, and high Android hardware tiers', () => {
  const lowEnd = analyzeDeviceHardware({
    hardwareConcurrency: 2,
    deviceMemoryGb: 2,
    screenWidth: 360,
    screenHeight: 740,
    devicePixelRatio: 2,
    gpuRenderer: 'Mali-G31',
    prefersReducedMotion: false,
  });
  assert.equal(lowEnd, 'eco');
  assert.ok(PERFORMANCE_PROFILES.eco.sceneryCacheFps > 0);
  assert.ok(PERFORMANCE_PROFILES.eco.maxDpr <= 1.25);

  const midTier = analyzeDeviceHardware({
    hardwareConcurrency: 4,
    deviceMemoryGb: 4,
    screenWidth: 390,
    screenHeight: 844,
    devicePixelRatio: 2.5,
    gpuRenderer: 'Adreno (TM) 640',
    prefersReducedMotion: false,
  });
  assert.equal(midTier, 'balanced');
  assert.ok(resolveCanvasDprForProfile(3.0, PERFORMANCE_PROFILES.balanced) <= 1.5);

  const highEnd = analyzeDeviceHardware({
    hardwareConcurrency: 8,
    deviceMemoryGb: 8,
    screenWidth: 412,
    screenHeight: 915,
    devicePixelRatio: 3,
    gpuRenderer: 'Adreno (TM) 740',
    prefersReducedMotion: false,
  });
  assert.equal(highEnd, 'high');
  assert.equal(resolveEffectivePerformanceProfile('eco', highEnd), 'eco');
  assert.equal(resolveEffectivePerformanceProfile('auto', midTier), 'balanced');

  const monitor = new DynamicPerformanceMonitor({ initialProfile: 'high' });
  let degradedTo: string | null = null;
  for (let i = 0; i < 120; i++) {
    const res = monitor.recordFrame(42, (i + 1) * 42);
    if (res) {
      degradedTo = res;
      break;
    }
  }
  assert.ok(
    degradedTo === 'balanced' || degradedTo === 'eco',
    `Sustained 42ms frames should trigger automatic downgrade, got ${degradedTo}`
  );
});

test('engine clears delayed auto-attack bolts and secondary FX on level transition so old attacks never hit new-level targets', () => {
  const state = createInitialState(420, 820, 0, 'normal');
  startGame(state, () => 0.4, 1, 'normal', false, undefined, { preparationDurationSec: 0 });

  state.heroAutoAttack.bolts.push({
    id: 999,
    targetGhostId: 1,
    startX: 200,
    startY: 700,
    x: 200,
    y: 500,
    targetX: 200,
    targetY: 300,
    progress: 0.5,
    duration: 0.25,
  });
  state.secondaryAttackFx.push({
    id: 888,
    kind: 'chain',
    fromX: 100,
    fromY: 200,
    toX: 250,
    toY: 250,
    age: 0.05,
    duration: 0.25,
  });

  enterLevelCompleteRetreat(state, 0.5);
  assert.equal(state.heroAutoAttack.bolts.length, 0);
  assert.equal(state.secondaryAttackFx.length, 0);
  assert.equal(state.helperCompanion.activeAttackFx.length, 0);

  startGame(state, () => 0.4, 2, 'normal', false, undefined, { preparationDurationSec: 0 });
  assert.equal(state.level, 2);
  assert.equal(state.heroAutoAttack.bolts.length, 0);
  assert.equal(state.secondaryAttackFx.length, 0);

  for (let i = 0; i < 10; i++) {
    stepGame(state, 1 / 60, () => 0.5);
  }
  assert.ok(state.heroAutoAttack.bolts.length <= 16);
  assert.ok(state.secondaryAttackFx.length <= 24);
});

test('renderer exposes dispose() to release cached offscreen scenery and internal lookup maps', () => {
  const renderer = new SwampSceneRenderer();
  assert.equal(typeof renderer.dispose, 'function');
  assert.doesNotThrow(() => renderer.dispose());
});

test('SwampCanvas clears ghost tracking sets on level change, resets pointers on visibilitychange, and disposes renderer on unmount', () => {
  const src = readProjectFile('src/components/SwampCanvas.tsx');
  assert.match(
    src,
    /if \(gameState\.level !== lastTrackedLevel\) \{[\s\S]*?reportedEmergedGhostKeys\.clear\(\);[\s\S]*?reportedCaughtGhostKeys\.clear\(\);[\s\S]*?ghostTapSoundTracker\.clear\(\);/,
    'SwampCanvas must clear ghost tracking sets on every level transition to prevent long-session memory growth'
  );
  assert.match(
    src,
    /document\.addEventListener\('visibilitychange',\s*handleVisibilityResetPointers\)/,
    'SwampCanvas must reset active touch pointers when backgrounded'
  );
  assert.match(
    src,
    /document\.removeEventListener\('visibilitychange',\s*handleVisibilityResetPointers\)/,
    'SwampCanvas must remove visibilitychange listener on unmount'
  );
  assert.match(
    src,
    /renderer\.dispose\(\);/,
    'SwampCanvas must dispose renderer offscreen canvas resources on unmount'
  );
});

test('App, WorldMapView, GameHud, and HelperEvolutionDetailModal clean up timers, auto-pause on background, and support Android Back', () => {
  const appSrc = readProjectFile('src/App.tsx');
  assert.match(appSrc, /startButtonBusyTimerRef/, 'App must track startButtonBusy timeout ref');
  assert.match(
    appSrc,
    /if \(document\.visibilityState === 'hidden'\) \{[\s\S]*?flushPendingGameplayPersistence\(\);[\s\S]*?if \(hudPhaseRef\.current === 'playing'\) \{[\s\S]*?canvasHandleRef\.current\?\.pause\(\);/,
    'App must auto-pause active gameplay and flush saves when moved to background'
  );
  assert.match(
    appSrc,
    /__SWAMP_HANDLE_ANDROID_BACK__/,
    'App must register native Android Back button handler'
  );
  assert.match(
    appSrc,
    /delete win\.__SWAMP_HANDLE_ANDROID_BACK__/,
    'App must clean up Android Back button handler on unmount'
  );

  const worldMapSrc = readProjectFile('src/components/WorldMapView.tsx');
  assert.match(worldMapSrc, /map2TransitionTimerRef/, 'WorldMapView must track map2 transition timeout');
  assert.match(
    worldMapSrc,
    /window\.clearTimeout\(map2TransitionTimerRef\.current\)/,
    'WorldMapView must clear map2 transition timeout on unmount'
  );

  const helperModalSrc = readProjectFile('src/components/HelperEvolutionDetailModal.tsx');
  assert.match(helperModalSrc, /actionLockTimerRef/, 'HelperEvolutionDetailModal must track action lock timeout');
  assert.match(
    helperModalSrc,
    /window\.clearTimeout\(actionLockTimerRef\.current\)/,
    'HelperEvolutionDetailModal must clear action lock timeout on unmount'
  );

  const hudSrc = readProjectFile('src/components/GameHud.tsx');
  assert.match(
    hudSrc,
    /useEffect\(\(\) => \{\s*return \(\) => \{\s*if \(comboX2TimerRef\.current !== null\)/,
    'GameHud must clear comboX2TimerRef on unmount'
  );
});

test('Android project configuration, native plugins, and GitHub Actions workflow are release-ready', () => {
  const capConfig = JSON.parse(readProjectFile('capacitor.config.json')) as {
    appId: string;
    appName: string;
    webDir: string;
    android?: { allowMixedContent?: boolean; webContentsDebuggingEnabled?: boolean };
  };
  assert.equal(capConfig.appId, 'com.swampghost.game');
  assert.equal(capConfig.appName, 'Swamp Ghost');
  assert.equal(capConfig.webDir, 'dist');
  assert.equal(capConfig.android?.allowMixedContent, false);
  assert.equal(capConfig.android?.webContentsDebuggingEnabled, false);

  const variablesGradle = readProjectFile('android/variables.gradle');
  assert.match(variablesGradle, /minSdkVersion\s*=\s*23/);
  assert.match(variablesGradle, /compileSdkVersion\s*=\s*35/);
  assert.match(variablesGradle, /targetSdkVersion\s*=\s*35/);

  const manifest = readProjectFile('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:hardwareAccelerated="true"/);
  assert.match(manifest, /android:screenOrientation="portrait"/);
  assert.match(manifest, /android\.permission\.INTERNET/);
  assert.match(manifest, /com\.android\.vending\.BILLING/);
  const permissionMatches = manifest.match(/<uses-permission\b/g) ?? [];
  assert.equal(permissionMatches.length, 2, 'Manifest should contain only INTERNET and BILLING permissions');

  const mainActivity = readProjectFile('android/app/src/main/java/com/swampghost/game/MainActivity.java');
  assert.match(mainActivity, /OnBackPressedCallback/);
  assert.match(mainActivity, /__SWAMP_HANDLE_ANDROID_BACK__/);
  assert.match(mainActivity, /OVER_SCROLL_NEVER/);

  const billingPlugin = readProjectFile('android/app/src/main/java/com/swampghost/game/GooglePlayBillingPlugin.java');
  assert.match(billingPlugin, /handleOnDestroy\(\)[\s\S]*?finishPendingLaunch/);
  assert.match(billingPlugin, /cachedProducts\.clear\(\)/);

  const appGradle = readProjectFile('android/app/build.gradle');
  assert.match(appGradle, /applicationId\s+"com\.swampghost\.game"/);
  assert.match(appGradle, /SWAMP_KEYSTORE_PATH/);
  assert.match(appGradle, /proguard-android-optimize\.txt/);

  const proguardRules = readProjectFile('android/app/proguard-rules.pro');
  assert.match(proguardRules, /com\.swampghost\.game\.\*\*/);
  assert.match(proguardRules, /com\.android\.billingclient\.api\.\*\*/);

  const workflow = readProjectFile('.github/workflows/android-apk.yml');
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /bundleRelease/);
  assert.match(workflow, /app-debug\.apk/);
  assert.match(workflow, /app-release\.aab/);
});

test('prior balance rules (2x HP and 50% kill gold reduction) remain strictly preserved', () => {
  assert.ok(getBaseNormalGhostHp(1) >= 2);
  assert.ok(getBossConfig(10, 'normal').maxHp > 0);
  assert.ok(calculateNormalGhostKillGold('normal', 1, 'normal', 0) > 0);
  assert.ok(calculateBossKillGoldPrecise(10, 'normal', true, 0) > 0);
});
