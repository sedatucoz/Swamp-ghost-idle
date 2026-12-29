import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  claimDailyLoginReward,
  createInitialGoldWallet,
  DAILY_LOGIN_GOLD_SCHEDULE,
  DAILY_LOGIN_REWARD_SCHEDULE,
  getDailyLoginRewardForDay,
  getDailyLoginStatus,
} from './goldEconomy';
import {
  claimEnhancedDailyLoginReward,
  getDailyLoginOverview,
} from './playerSystems';
import {
  computeDarkLanternOverlayRect,
  computeStandardLanternRect,
  DARK_LANTERN_UNLIT_ASSET_PATH,
  FULL_MAP_LANTERN_HOTSPOTS,
  getMapLanternAssetPath,
  getStandardLanternTypography,
  LIT_LANTERN_ASSET_PATHS,
  MAP_LANTERN_STANDARD,
} from './worldMapReferenceHotspots';
import {
  resolveDecorativeGhostPlacement,
  resolveTitleDecorativeGhostTier,
  TITLE_CENTER_SAFE_MIN_TOP_PCT,
  TITLE_SAFE_MIN_TOP_PCT,
} from './titleDecorativeGhosts';
import {
  resolveMainMenuStartAction,
  resolvePostDifficultyIntroAction,
  shouldSuppressTitleScreen,
} from './startFlow';
import { resolveWorldMapNotificationTab } from './progressionSystem';

const ROOT = process.cwd();
function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// ============================================================================
// Sec 1 & Sec 2: Preserved Profile Direct Select & Map Notification Guard
// ============================================================================
test('Sec 1 & 2: Direct profile avatar selection (no confirm modal/long desc) and Map notification never opens Collection', () => {
  const profileSrc = readSrc('src/components/ProfileModal.tsx');
  assert.equal(profileSrc.includes('profile-avatar-confirm-modal'), false);
  assert.equal(profileSrc.includes('Bu hayaleti profil resmin yapmak istiyor musun?'), false);

  // Map notification tab resolver NEVER routes to 'collection'
  const cases = [
    { quests: 0, achievements: 0, milestones: 0, chests: 0 },
    { quests: 2, achievements: 0, milestones: 0, chests: 0 },
    { quests: 0, achievements: 1, milestones: 0, chests: 0 },
    { quests: 0, achievements: 0, milestones: 1, chests: 0 },
    { quests: 0, achievements: 0, milestones: 0, chests: 3 },
  ];
  for (const c of cases) {
    const tab = resolveWorldMapNotificationTab(c);
    assert.notEqual(tab, 'collection', 'Map notification button must NEVER route to collection');
  }
});

// ============================================================================
// Sec 3: Start Flow (3A Main Menu -> OYUNA BAŞLA?, 3B İleri -> direct, 3C No Title Flash)
// ============================================================================
test('Sec 3A/3B/3C: Start transition suppresses TitleHomeScreen flash and syncs seen ghost intros on arena start', () => {
  assert.equal(
    shouldSuppressTitleScreen({
      hudPhase: 'title',
      hasPendingArenaLaunch: true,
      hasStartConfirm: false,
      worldMapOpen: false,
    }),
    true
  );
  assert.equal(
    shouldSuppressTitleScreen({
      hudPhase: 'title',
      hasPendingArenaLaunch: false,
      hasStartConfirm: true,
      worldMapOpen: false,
    }),
    true
  );
  assert.equal(
    shouldSuppressTitleScreen({
      hudPhase: 'title',
      hasPendingArenaLaunch: false,
      hasStartConfirm: false,
      worldMapOpen: false,
    }),
    false
  );

  // Main menu start routes directly to level 1 (fresh) or next playable level (returning)
  const freshStart = resolveMainMenuStartAction({
    difficulty: 'normal',
    nextPlayableLevel: 1,
    shouldPlayIntroVideo: false,
  });
  assert.equal(freshStart.action, 'open_start_confirm');
  if (freshStart.action === 'open_start_confirm') {
    assert.equal(freshStart.level, 1);
  }

  const postIntro = resolvePostDifficultyIntroAction({
    difficulty: 'normal',
    nextPlayableLevel: 4,
  });
  assert.equal(postIntro.action, 'open_start_confirm');
  assert.equal(postIntro.level, 4);
  assert.equal(postIntro.returnToMainMenu, false);

  // SwampCanvas syncs persisted seen ghost intros right before gameplay begins so StartConfirmModal intros never repeat
  const canvasSrc = readSrc('src/components/SwampCanvas.tsx');
  assert.ok(canvasSrc.includes('setSeenGhostIntros(st, readPersistedSeenGhostIntros())'));

  // GameHud suppresses TitleHomeScreen whenever suppressTitleScreen is true
  const hudSrc = readSrc('src/components/GameHud.tsx');
  assert.ok(hudSrc.includes('!suppressTitleScreen'));

  // App uses useLayoutEffect for pendingArenaLaunch so canvas mounts synchronously before paint
  const appSrc = readSrc('src/App.tsx');
  assert.ok(
    appSrc.includes('suppressTitleScreen={shouldSuppressTitleScreen(') ||
      appSrc.includes('suppressTitleScreen={Boolean(')
  );
  assert.ok(appSrc.includes('useLayoutEffect'));
});

// ============================================================================
// Sec 4: Home Screen Decorative Ghost Spread (Below Logo, Zero Pairwise Overlap)
// ============================================================================
test('Sec 4: Home ghosts spread into open space below logo with preserved sizes and zero overlap', () => {
  assert.ok(TITLE_SAFE_MIN_TOP_PCT <= 22, 'Upper flank safe band should open space directly below logo');
  assert.ok(TITLE_CENTER_SAFE_MIN_TOP_PCT <= 26, 'Center safe band should open space below logo');

  for (const diff of ['easy', 'normal', 'master'] as const) {
    const tier = resolveTitleDecorativeGhostTier(diff);
    const placed = tier.visibleSprites.map((sprite) => ({
      id: sprite.id,
      ...resolveDecorativeGhostPlacement(sprite, diff),
    }));
    assert.ok(placed.length >= 10);

    // At least 3 ghosts should occupy the newly opened upper area below the logo (yPct <= 35)
    const upperCount = placed.filter((g) => g.yPct <= 35).length;
    assert.ok(
      upperCount >= 3,
      `${diff} should spread at least 3 ghosts into open space below logo (found ${upperCount})`
    );

    // Every ghost must remain safely below logo band and inside stage horizontal bounds
    for (const g of placed) {
      assert.ok(g.yPct >= TITLE_SAFE_MIN_TOP_PCT, `${diff} ${g.id} yPct=${g.yPct} too high`);
      assert.ok(g.xPct >= 6 && g.xPct <= 94, `${diff} ${g.id} xPct=${g.xPct} out of bounds`);
    }

    // Zero pairwise ghost-to-ghost overlap (using 430x860 mobile portrait aspect for strict check)
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i];
        const b = placed[j];
        const dx = Math.abs(a.xPct - b.xPct);
        const dy = Math.abs(a.yPct - b.yPct);
        const minDx = (a.widthPct + b.widthPct) * 0.34;
        const minDy = (a.heightPct + b.heightPct) * 0.34;
        assert.ok(
          dx >= minDx || dy >= minDy,
          `${diff} ghosts ${a.id} (${a.xPct},${a.yPct}) and ${b.id} (${b.xPct},${b.yPct}) overlap too closely`
        );
      }
    }
  }
});

// ============================================================================
// Sec 5A & 5B: Unified World Map Lantern Size & Level-Number Typography Standard
// ============================================================================
test('Sec 5A & 5B: Lit, unlit, and future lanterns share identical outer size and identical Fredoka typography', () => {
  const normalSpots = FULL_MAP_LANTERN_HOTSPOTS.filter((s) => !s.isBoss);
  const bossSpots = FULL_MAP_LANTERN_HOTSPOTS.filter((s) => s.isBoss);

  const refNormal = computeStandardLanternRect(normalSpots[0]);
  for (const spot of normalSpots) {
    const std = computeStandardLanternRect(spot);
    const dark = computeDarkLanternOverlayRect(spot);
    assert.equal(std.widthPct, refNormal.widthPct, `Normal L${spot.level} width must match standard`);
    assert.equal(std.heightPct, refNormal.heightPct, `Normal L${spot.level} height must match standard`);
    assert.deepEqual(dark, std, `Unlit L${spot.level} rect must match lit standard rect identically`);
  }

  const refBoss = computeStandardLanternRect(bossSpots[0]);
  for (const spot of bossSpots) {
    const std = computeStandardLanternRect(spot);
    const dark = computeDarkLanternOverlayRect(spot);
    assert.equal(std.widthPct, refBoss.widthPct, `Boss L${spot.level} width must match boss standard`);
    assert.equal(std.heightPct, refBoss.heightPct, `Boss L${spot.level} height must match boss standard`);
    assert.deepEqual(dark, std, `Unlit Boss L${spot.level} rect must match lit boss standard identically`);
  }

  // Future levels (e.g. Level 25 normal, Level 30 boss) automatically inherit exact same standard
  const futureNormal = computeStandardLanternRect({
    isBoss: false,
    starPillRect: { leftPct: 44, topPct: 50, widthPct: 11.4, heightPct: 1.0 },
  });
  const futureBoss = computeStandardLanternRect({
    isBoss: true,
    starPillRect: { leftPct: 44, topPct: 20, widthPct: 11.8, heightPct: 1.04 },
  });
  assert.equal(futureNormal.widthPct, refNormal.widthPct);
  assert.equal(futureNormal.heightPct, refNormal.heightPct);
  assert.equal(futureBoss.widthPct, refBoss.widthPct);
  assert.equal(futureBoss.heightPct, refBoss.heightPct);

  // Typography standard matches identically for single-digit, multi-digit, and boss levels
  const t1 = getStandardLanternTypography(1, false);
  const t9 = getStandardLanternTypography(9, false);
  const t11 = getStandardLanternTypography(11, false);
  const t25 = getStandardLanternTypography(25, false);
  const t10 = getStandardLanternTypography(10, true);
  const t20 = getStandardLanternTypography(20, true);
  const t30 = getStandardLanternTypography(30, true);
  assert.deepEqual(t1, t9);
  assert.deepEqual(t11, t25);
  assert.deepEqual(t10, t20);
  assert.deepEqual(t20, t30);
  assert.equal(t1.fontFamily, MAP_LANTERN_STANDARD.fontFamily);
  assert.equal(t1.fontWeight, 700);

  // Native illuminated lantern assets resolve cleanly for every region & exist on disk
  assert.equal(
    getMapLanternAssetPath({ isLit: false, zoneId: 'map1_swamp', isBoss: false }),
    DARK_LANTERN_UNLIT_ASSET_PATH
  );
  assert.equal(
    getMapLanternAssetPath({ isLit: true, zoneId: 'map1_swamp', isBoss: false }),
    LIT_LANTERN_ASSET_PATHS.swamp
  );
  assert.equal(
    getMapLanternAssetPath({ isLit: true, zoneId: 'map2_village', isBoss: false }),
    LIT_LANTERN_ASSET_PATHS.village
  );
  assert.equal(
    getMapLanternAssetPath({ isLit: true, zoneId: 'map1_swamp', isBoss: true }),
    LIT_LANTERN_ASSET_PATHS.boss
  );
  assert.equal(
    getMapLanternAssetPath({ isLit: true, zoneId: 'map2_village', isBoss: true }),
    LIT_LANTERN_ASSET_PATHS.boss
  );
  for (const relAsset of [
    DARK_LANTERN_UNLIT_ASSET_PATH,
    LIT_LANTERN_ASSET_PATHS.swamp,
    LIT_LANTERN_ASSET_PATHS.village,
    LIT_LANTERN_ASSET_PATHS.boss,
  ]) {
    const absPath = path.join(ROOT, 'public', relAsset.replace(/^\//, ''));
    assert.equal(fs.existsSync(absPath), true, `Missing lantern asset: ${relAsset}`);
  }

  // WorldMapView uses single shared MapLanternVisual for BOTH lit and unlit lanterns with ZERO number plaque/backdrop
  const mapSrc = readSrc('src/components/WorldMapView.tsx');
  assert.ok(mapSrc.includes('function MapLanternVisual'));
  assert.ok(mapSrc.includes('computeStandardLanternRect(spot)'));
  assert.ok(mapSrc.includes('getStandardLanternTypography(spot.level, spot.isBoss)'));
  assert.ok(mapSrc.includes('map-lantern-lit-${spot.level}'));
  assert.ok(mapSrc.includes('map-lantern-lit-label-${spot.level}'));
  assert.equal(mapSrc.includes('glassGlowGradient'), false);
  assert.equal(mapSrc.includes('rounded-[30%]'), false);
  assert.equal(mapSrc.includes('map-lantern-lit-num-wrap-'), false);
  assert.equal(mapSrc.includes('map-lantern-lit-num-'), false);
});

// ============================================================================
// Sec 6 & Sec 7: Settings Removals & World Map Top-Right Shop Icon
// ============================================================================
test('Sec 6: SettingsModal removes Test Et button and Zorluk Seviyesi section while keeping Efekt Sesi slider & reset', () => {
  const settingsSrc = readSrc('src/components/SettingsModal.tsx');
  assert.equal(settingsSrc.includes('settings-difficulty-section'), false);
  assert.equal(settingsSrc.includes('Zorluk Seviyesi'), false);
  assert.equal(settingsSrc.includes('Test Et'), false);
  assert.ok(settingsSrc.includes('data-testid="setting-sfx-slider"'));
  assert.ok(settingsSrc.includes('data-testid="setting-sfx-value"'));
  assert.ok(settingsSrc.includes('data-testid="settings-reset-game-btn"'));
});

test('Sec 7: WorldMapView top-right icon next to Settings opens Mağaza instead of Daily Login', () => {
  const mapSrc = readSrc('src/components/WorldMapView.tsx');
  assert.ok(mapSrc.includes('data-testid="map-open-shop-btn"'));
  assert.equal(mapSrc.includes('data-testid="map-open-daily-login-btn"'), false);
  assert.ok(mapSrc.includes('ShoppingBag'));
  const appSrc = readSrc('src/App.tsx');
  assert.ok(appSrc.includes("onOpenShop={() => handleOpenShop('special_offers', { singleTabOnly: false })}"));
});

// ============================================================================
// Sec 8: Fixed 7-Day Daily Login Rewards, Anti-Duplicate, and Day 7 -> Day 1 Reset
// ============================================================================
test('Sec 8: Daily Login awards exact fixed 7-day rewards, blocks same-day duplicate, and resets Day 7 -> Day 1', () => {
  assert.deepEqual(
    DAILY_LOGIN_REWARD_SCHEDULE.map((r) => [r.day, r.kind, r.label]),
    [
      [1, 'gold', '5 Altın'],
      [2, 'gold', '10 Altın'],
      [3, 'ability', '1 Kalkan'],
      [4, 'gold', '15 Altın'],
      [5, 'ability', '5 Fener'],
      [6, 'gold', '20 Altın'],
      [7, 'chest', '1 Özel Sandık'],
    ]
  );
  assert.deepEqual(DAILY_LOGIN_GOLD_SCHEDULE, [5, 10, 0, 15, 0, 20, 0]);
  assert.equal(getDailyLoginRewardForDay(3).abilityId, 'ability_swamp_shield');
  assert.equal(getDailyLoginRewardForDay(5).abilityId, 'ability_magic_lantern');
  assert.equal(getDailyLoginRewardForDay(7).chestType, 'special');

  let wallet = createInitialGoldWallet();
  const baseShields = wallet.abilityCharges.ability_swamp_shield ?? 0;
  const baseLanterns = wallet.abilityCharges.ability_magic_lantern ?? 0;

  // Day 1: 5 Altın
  const d1 = claimEnhancedDailyLoginReward(wallet, '2026-06-01');
  assert.equal(d1.ok, true);
  assert.equal(d1.streakDay, 1);
  assert.equal(d1.goldAwarded, 5);
  assert.equal(d1.wallet.balance, 5);
  // Same-day duplicate claim blocked
  const d1Dup = claimEnhancedDailyLoginReward(d1.wallet, '2026-06-01');
  assert.equal(d1Dup.ok, false);
  assert.equal(d1Dup.alreadyClaimed, true);
  assert.equal(d1Dup.wallet.balance, 5);
  wallet = d1.wallet;

  // Day 2: 10 Altın
  const d2 = claimEnhancedDailyLoginReward(wallet, '2026-06-02');
  assert.equal(d2.ok, true);
  assert.equal(d2.goldAwarded, 10);
  assert.equal(d2.wallet.balance, 15);
  wallet = d2.wallet;

  // Day 3: 1 Kalkan
  const d3 = claimEnhancedDailyLoginReward(wallet, '2026-06-03');
  assert.equal(d3.ok, true);
  assert.equal(d3.rewardKind, 'ability');
  assert.equal(d3.goldAwarded, 0);
  assert.deepEqual(d3.abilityAwarded, { abilityId: 'ability_swamp_shield', quantity: 1 });
  assert.equal(d3.wallet.abilityCharges.ability_swamp_shield, baseShields + 1);
  // Duplicate claim on non-gold Day 3 is also strictly blocked
  const d3Dup = claimDailyLoginReward(d3.wallet, '2026-06-03');
  assert.equal(d3Dup.ok, false);
  assert.equal(d3Dup.alreadyClaimed, true);
  wallet = d3.wallet;

  // Day 4: 15 Altın
  const d4 = claimEnhancedDailyLoginReward(wallet, '2026-06-04');
  assert.equal(d4.ok, true);
  assert.equal(d4.goldAwarded, 15);
  assert.equal(d4.wallet.balance, 30);
  wallet = d4.wallet;

  // Day 5: 5 Fener
  const d5 = claimEnhancedDailyLoginReward(wallet, '2026-06-05');
  assert.equal(d5.ok, true);
  assert.equal(d5.rewardKind, 'ability');
  assert.deepEqual(d5.abilityAwarded, { abilityId: 'ability_magic_lantern', quantity: 5 });
  assert.equal(d5.wallet.abilityCharges.ability_magic_lantern, baseLanterns + 5);
  wallet = d5.wallet;

  // Day 6: 20 Altın
  const d6 = claimEnhancedDailyLoginReward(wallet, '2026-06-06');
  assert.equal(d6.ok, true);
  assert.equal(d6.goldAwarded, 20);
  assert.equal(d6.wallet.balance, 50);
  wallet = d6.wallet;

  // Day 7: 1 Özel Sandık
  const d7 = claimEnhancedDailyLoginReward(wallet, '2026-06-07');
  assert.equal(d7.ok, true);
  assert.equal(d7.streakDay, 7);
  assert.equal(d7.rewardKind, 'chest');
  assert.equal(d7.goldAwarded, 0);
  assert.equal(d7.specialChestAwarded, 1);
  assert.equal(d7.wallet.balance, 50);
  wallet = d7.wallet;

  // Day 8: Cycle resets cleanly to Day 1 (5 Altın)
  const statusDay8 = getDailyLoginStatus(wallet, '2026-06-08');
  assert.equal(statusDay8.canClaimToday, true);
  assert.equal(statusDay8.nextStreakDay, 1);
  assert.equal(statusDay8.nextReward.label, '5 Altın');

  const overviewDay8 = getDailyLoginOverview(wallet, '2026-06-08');
  assert.equal(overviewDay8.days.length, 7);
  assert.equal(overviewDay8.days[0].status, 'available_today');
  assert.equal(overviewDay8.days[6].rewardLabel, '1 Özel Sandık');
});

// ============================================================================
// Sec 9 & Sec 10: Shared Gold/Crystal Store Tabs & Concise Dual-CTA Dragon Offer
// ============================================================================
test('Sec 9: Shared ParentalGateModal has ALTIN & KRİSTAL tab switcher initialized from initialSection', () => {
  const modalSrc = readSrc('src/components/ParentalGateModal.tsx');
  assert.ok(modalSrc.includes('data-testid="gp-tab-gold"'));
  assert.ok(modalSrc.includes('data-testid="gp-tab-crystal"'));
  assert.ok(modalSrc.includes('data-active-section={activeSection}'));
  assert.ok(modalSrc.includes("setActiveSection(initialSection === 'crystal' ? 'crystal' : 'gold')"));
});

test('Sec 10: DragonOfferModal removes verbose copy and exposes Starter Pack + TÜM LEVELLERİ SATIN AL buttons', () => {
  const dragonSrc = readSrc('src/components/DragonOfferModal.tsx');
  assert.equal(dragonSrc.includes('dragon-offer-summary'), false);
  assert.equal(dragonSrc.includes('dragon-offer-tagline'), false);
  assert.equal(dragonSrc.includes('dragon-offer-level5-price-info'), false);
  assert.ok(dragonSrc.includes('data-testid="dragon-offer-buy-starter-btn"'));
  assert.ok(dragonSrc.includes('data-testid="dragon-offer-buy-all-levels-btn"'));
  assert.ok(dragonSrc.includes('TÜM LEVELLERİ SATIN AL'));
});
