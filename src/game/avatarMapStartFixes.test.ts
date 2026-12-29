import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createInitialProgressionState,
  resolveWorldMapNotificationTab,
} from './progressionSystem';
import {
  DEFAULT_PROFILE_AVATAR_ID,
  makeCollectionAvatarId,
  selectProfileAvatar,
} from './profileAvatar';
import {
  createInitialMapProgress,
  recordLevelCompletion,
} from './mapProgress';
import { resolveNextPlayableLevel } from './worldMapPath';
import {
  resolveMainMenuStartAction,
  resolveMapLevelSelectAction,
  resolvePostDifficultyIntroAction,
  shouldShowStartConfirmBetweenLevels,
} from './startFlow';

const ROOT = process.cwd();

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// ============================================================================
// Item 1: Profile Avatar Direct Selection & Removal of Long Ghost Descriptions
// ============================================================================
test('Item 1: Profile/Collection avatar selection applies immediately with zero second confirmation modal and no long ghost descriptions', () => {
  const hubSrc = readSrc('src/components/ProgressionHubModal.tsx');

  // Second confirmation dialog and all its handlers must be completely gone
  assert.equal(hubSrc.includes('avatar-confirm-modal'), false);
  assert.equal(hubSrc.includes('avatar-confirm-ok-btn'), false);
  assert.equal(hubSrc.includes('avatar-confirm-cancel-btn'), false);
  assert.equal(hubSrc.includes('Bu hayaleti profil resmin yapmak istiyor musun?'), false);
  assert.equal(hubSrc.includes('openAvatarConfirmForCollectionEntry'), false);
  assert.equal(hubSrc.includes('openAvatarConfirmForHelperOption'), false);
  assert.equal(hubSrc.includes('openDefaultAvatarConfirm'), false);

  // Long ghost descriptions must NOT be rendered in profile avatar cards or detail info area
  const collectionPanelStart = hubSrc.indexOf('data-testid="progression-panel-collection"');
  const questsPanelStart = hubSrc.indexOf('data-testid="progression-panel-quests"');
  assert.ok(collectionPanelStart > 0 && questsPanelStart > collectionPanelStart);
  const collectionPanelSlice = hubSrc.slice(collectionPanelStart, questsPanelStart);
  assert.equal(collectionPanelSlice.includes('{entry.description}'), false);

  const detailStart = hubSrc.indexOf('data-testid="collection-detail-close-btn"');
  const chestOverlayStart = hubSrc.indexOf('data-testid="chest-open-overlay"');
  assert.ok(detailStart > 0 && chestOverlayStart > detailStart);
  const detailSlice = hubSrc.slice(detailStart, chestOverlayStart);
  assert.equal(detailSlice.includes('{entry.description}'), false);
  assert.equal(hubSrc.includes('collection-detail-description'), false);

  // Existing direct selection & persistence system works cleanly
  const prog = createInitialProgressionState();
  const normalAvatarId = makeCollectionAvatarId('ghost_normal');
  const res = selectProfileAvatar(normalAvatarId, prog, []);
  assert.equal(res.ok, true);
  assert.equal(res.avatarId, DEFAULT_PROFILE_AVATAR_ID);

  // Direct handler calls exist for collection cards, helper cards, detail CTA, and default reset
  assert.ok(hubSrc.includes('handleChooseProfileAvatar(collectionAvatarId, entry.name)'));
  assert.ok(hubSrc.includes('handleChooseProfileAvatar(option.id, option.name)'));
  assert.ok(hubSrc.includes('handleChooseProfileAvatar(avatarId, entry.name)'));
  assert.ok(hubSrc.includes("handleChooseProfileAvatar(\n                                    DEFAULT_PROFILE_AVATAR_ID,\n                                    'Normal Hayalet'\n                                  )"));
});

// ============================================================================
// Item 2: World Map Notification MUST NEVER Open Collection
// ============================================================================
test('Item 2: World Map notification resolves strictly to quests/achievements/chests and NEVER opens Collection', () => {
  // Quests badge takes priority
  assert.equal(
    resolveWorldMapNotificationTab({ quests: 2, achievements: 1, milestones: 1, chests: 3 }),
    'quests'
  );
  // Achievements next when no claimable quests
  assert.equal(
    resolveWorldMapNotificationTab({ quests: 0, achievements: 1, milestones: 0, chests: 2 }),
    'achievements'
  );
  // Chests/milestones next
  assert.equal(
    resolveWorldMapNotificationTab({ quests: 0, achievements: 0, milestones: 1, chests: 0 }),
    'chests'
  );
  assert.equal(
    resolveWorldMapNotificationTab({ quests: 0, achievements: 0, milestones: 0, chests: 4 }),
    'chests'
  );
  // Zero badges falls back to quests — NEVER collection
  const fallbackTab = resolveWorldMapNotificationTab({
    quests: 0,
    achievements: 0,
    milestones: 0,
    chests: 0,
  });
  assert.equal(fallbackTab, 'quests');
  assert.notEqual(fallbackTab as string, 'collection');

  // Verify App.tsx WorldMapView wiring uses resolveWorldMapNotificationTab instead of 'collection'
  const appSrc = readSrc('src/App.tsx');
  const wmStart = appSrc.indexOf('<WorldMapView');
  assert.ok(wmStart > 0);
  const wmSlice = appSrc.slice(wmStart, appSrc.indexOf('/>', wmStart));
  assert.ok(
    wmSlice.includes('resolveWorldMapNotificationTab(progressionBadges)'),
    'WorldMapView onOpenProgression must route via resolveWorldMapNotificationTab'
  );
  assert.equal(
    wmSlice.includes("handleOpenProgression('collection')"),
    false,
    'WorldMapView must NEVER hardcode handleOpenProgression(\'collection\')'
  );
});

// ============================================================================
// Item 3: Main Menu BAŞLAT Direct-to-Level + Restored OYUNA BAŞLA? Flow
// ============================================================================
test('Item 3: First-install and returning-player Main Menu BAŞLAT both load target level directly with OYUNA BAŞLA? (zero World Map detour, zero repeat between levels)', () => {
  // 1. First install (fresh progress -> Level 1)
  const freshProgress = createInitialMapProgress();
  const freshNextLevel = resolveNextPlayableLevel(freshProgress);
  assert.equal(freshNextLevel, 1);

  // First install with unseen per-difficulty Video 2 -> plays Video 2 first, then opens Level 1 + OYUNA BAŞLA?
  assert.deepEqual(
    resolveMainMenuStartAction({
      difficulty: 'normal',
      nextPlayableLevel: freshNextLevel,
      shouldPlayIntroVideo: true,
    }),
    { action: 'play_difficulty_intro', difficulty: 'normal' }
  );
  assert.deepEqual(
    resolvePostDifficultyIntroAction({
      difficulty: 'normal',
      nextPlayableLevel: freshNextLevel,
    }),
    {
      action: 'open_start_confirm',
      difficulty: 'normal',
      level: 1,
      showStartConfirm: true,
      returnToMainMenu: false,
    }
  );

  // First install when intro video already seen -> opens Level 1 + OYUNA BAŞLA? directly
  assert.deepEqual(
    resolveMainMenuStartAction({
      difficulty: 'normal',
      nextPlayableLevel: freshNextLevel,
      shouldPlayIntroVideo: false,
    }),
    {
      action: 'open_start_confirm',
      difficulty: 'normal',
      level: 1,
      showStartConfirm: true,
    }
  );

  // 2. Returning player (completed Levels 1-3 -> next playable Level 4)
  let savedProgress = createInitialMapProgress();
  for (let lvl = 1; lvl <= 3; lvl += 1) {
    savedProgress = recordLevelCompletion(savedProgress, lvl, 3, 1200 + lvl * 100).next;
  }
  const returningNextLevel = resolveNextPlayableLevel(savedProgress);
  assert.equal(returningNextLevel, 4);

  assert.deepEqual(
    resolveMainMenuStartAction({
      difficulty: 'normal',
      nextPlayableLevel: returningNextLevel,
      shouldPlayIntroVideo: false,
    }),
    {
      action: 'open_start_confirm',
      difficulty: 'normal',
      level: 4,
      showStartConfirm: true,
    }
  );

  // 3. World Map level selection still opens OYUNA BAŞLA?, and between-level continuation still skips it
  assert.deepEqual(
    resolveMapLevelSelectAction({ difficulty: 'hard', level: 8 }),
    {
      action: 'open_start_confirm',
      difficulty: 'hard',
      level: 8,
      showStartConfirm: true,
    }
  );
  assert.equal(shouldShowStartConfirmBetweenLevels(), false);

  // 4. App.tsx calls prepareArenaWithStartConfirm (never launchArenaLevelDirect) from handleStart & handleDifficultyIntroComplete
  const appSrc = readSrc('src/App.tsx');
  const startFnStart = appSrc.indexOf('const handleStart = useCallback');
  const startFnEnd = appSrc.indexOf('const handleConfirmStartContinue = useCallback', startFnStart);
  assert.ok(startFnStart > 0 && startFnEnd > startFnStart);
  const handleStartSlice = appSrc.slice(startFnStart, startFnEnd);
  assert.ok(handleStartSlice.includes('prepareArenaWithStartConfirm(decision.difficulty, decision.level)'));
  assert.ok(handleStartSlice.includes("'start_confirm'"));
  assert.equal(handleStartSlice.includes('launchArenaLevelDirect'), false);
  assert.ok(handleStartSlice.includes('startConfirmState'), 'handleStart must guard against opening OYUNA BAŞLA? twice');

  const introFnStart = appSrc.indexOf('const handleDifficultyIntroComplete = useCallback');
  const introFnEnd = appSrc.indexOf('const handleStart = useCallback', introFnStart);
  assert.ok(introFnStart > 0 && introFnEnd > introFnStart);
  const introSlice = appSrc.slice(introFnStart, introFnEnd);
  assert.ok(introSlice.includes('prepareArenaWithStartConfirm(decision.difficulty, decision.level)'));
  assert.ok(introSlice.includes("'start_confirm'"));
  assert.equal(introSlice.includes('launchArenaLevelDirect'), false);
});
