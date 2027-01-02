import React, { useEffect, useRef, useState } from 'react';
import { Link2, Skull, Sword, Swords, Timer } from 'lucide-react';
import type { HeroCombatStatsSnapshot } from '../game/heroAttack';
import { ShopGoldCoinIcon } from './ShopItemArt';
import { HudGoldPouchIcon } from './SwampHudOrnaments';

export interface HeroUpgradeActionResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly error?: string;
  readonly spentGold?: number;
}

interface InGameHeroUpgradeBarProps {
  readonly visible: boolean;
  readonly goldBalance: number;
  readonly combatStats: HeroCombatStatsSnapshot;
  readonly isAdminTest: boolean;
  readonly adminSandboxFreeBuy?: boolean;
  readonly onUpgradeAttackPower: () => HeroUpgradeActionResult;
  readonly onUpgradeCritDamage: () => HeroUpgradeActionResult;
  readonly onUpgradeDoubleStrike: () => HeroUpgradeActionResult;
  readonly onUpgradeGoldMastery: () => HeroUpgradeActionResult;
  readonly onUpgradeAttackSpeed: () => HeroUpgradeActionResult;
  readonly onUpgradeChainAttack: () => HeroUpgradeActionResult;
  readonly onUpgradeAreaDamage: () => HeroUpgradeActionResult;
  readonly onUpgradeComboMastery: () => HeroUpgradeActionResult;
}

type UpgradeCardId =
  | 'attack'
  | 'crit_damage'
  | 'double_strike'
  | 'gold_mastery'
  | 'attack_speed'
  | 'chain_attack'
  | 'area_damage'
  | 'combo_mastery';

interface UpgradeCardDescriptor {
  readonly id: UpgradeCardId;
  readonly testKey: string;
  readonly title: string;
  readonly levelNum: number;
  readonly currentValueAttr: string | number;
  readonly currentDisplay: string;
  readonly nextDisplay: string;
  readonly statUnit: string;
  readonly cost: number;
  readonly affordable: boolean;
  readonly icon: React.ReactNode;
  readonly onBuy: () => HeroUpgradeActionResult;
}

function formatGold(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString('tr-TR');
}

function formatCardPctTr(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '%0';
  if (pct < 10) {
    if (Math.abs(pct - Math.round(pct)) < 1e-6) {
      return `%${Math.round(pct)}`;
    }
    return `%${pct.toFixed(2).replace('.', ',')}`;
  }
  const rounded1 = Math.round(pct * 10) / 10;
  if (Number.isInteger(rounded1)) {
    return `%${rounded1}`;
  }
  return `%${rounded1.toFixed(1).replace('.', ',')}`;
}

function formatIntervalPairTr(currentSec: number, nextSec: number): {
  readonly currentDisplay: string;
  readonly nextDisplay: string;
} {
  const c2 = currentSec.toFixed(2);
  const n2 = nextSec.toFixed(2);
  if (c2 !== n2) {
    return {
      currentDisplay: c2.replace('.', ','),
      nextDisplay: n2.replace('.', ','),
    };
  }
  const c3 = currentSec.toFixed(3);
  const n3 = nextSec.toFixed(3);
  if (c3 !== n3) {
    return {
      currentDisplay: c2.replace('.', ','),
      nextDisplay: n3.replace('.', ','),
    };
  }
  return {
    currentDisplay: c2.replace('.', ','),
    nextDisplay: nextSec.toFixed(4).replace('.', ','),
  };
}

function stopCanvasEvent(e: React.SyntheticEvent): void {
  e.stopPropagation();
}

/** Crisp glowing star-burst icon matching the reference Kritik Hasar glyph */
function CritBurstIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none">
      <path
        d="M12 1.8L14.4 8.2L21.2 6.5L16.3 11.7L22 15.8L15 15.5L14.2 22.2L10.9 16.2L4.2 19.3L7.8 13.1L2 9.4L9 9.1L12 1.8Z"
        fill="url(#crit-burst-fill)"
        stroke="#FEF08A"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.7" fill="#FFFBEB" />
      <defs>
        <linearGradient id="crit-burst-fill" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="55%" stopColor="#FB923C" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** Crisp purple-magenta magical explosion icon matching the reference Alan Hasarı glyph */
function MagicBlastIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none">
      <path
        d="M12 2L14 8.4L20.5 5.6L16.4 11.3L22.2 14.5L15.6 15.2L17.4 21.5L12 17.2L6.6 21.5L8.4 15.2L1.8 14.5L7.6 11.3L3.5 5.6L10 8.4L12 2Z"
        fill="url(#area-blast-fill)"
        stroke="#F5D0FE"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12.3" r="2.6" fill="#FDF4FF" />
      <defs>
        <linearGradient id="area-blast-fill" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F5D0FE" />
          <stop offset="52%" stopColor="#E879F9" />
          <stop offset="100%" stopColor="#9333EA" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export const InGameHeroUpgradeBar: React.FC<InGameHeroUpgradeBarProps> = ({
  visible,
  goldBalance,
  combatStats,
  isAdminTest,
  adminSandboxFreeBuy = false,
  onUpgradeAttackPower,
  onUpgradeCritDamage,
  onUpgradeDoubleStrike,
  onUpgradeGoldMastery,
  onUpgradeAttackSpeed,
  onUpgradeChainAttack,
  onUpgradeAreaDamage,
  onUpgradeComboMastery,
}) => {
  const [flashCard, setFlashCard] = useState<{ id: UpgradeCardId; seq: number } | null>(null);
  const [inlineFeedback, setInlineFeedback] = useState<{
    text: string;
    tone: 'ok' | 'warn';
    seq: number;
  } | null>(null);
  const seqRef = useRef(0);
  const feedbackTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  if (!visible) {
    return null;
  }

  const safeGold = Math.max(0, Math.floor(goldBalance));
  const blockedByAdmin = isAdminTest && !adminSandboxFreeBuy;

  const triggerFeedback = (cardId: UpgradeCardId, text: string, tone: 'ok' | 'warn') => {
    seqRef.current += 1;
    const seq = seqRef.current;
    setInlineFeedback({ text, tone, seq });
    if (tone === 'ok') {
      setFlashCard({ id: cardId, seq });
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        setFlashCard(null);
        flashTimerRef.current = null;
      }, 360);
    }
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setInlineFeedback(null);
      feedbackTimerRef.current = null;
    }, 1350);
  };

  const handleBuy = (cardId: UpgradeCardId, action: () => HeroUpgradeActionResult) => {
    const res = action();
    if (res.ok) {
      triggerFeedback(cardId, res.message || 'Geliştirildi!', 'ok');
    } else if (res.error) {
      triggerFeedback(cardId, res.error, 'warn');
    }
  };

  const canAfford = (cost: number): boolean =>
    !blockedByAdmin && (adminSandboxFreeBuy || safeGold >= cost);

  const attackCost = combatStats.nextAttackUpgradeCost;
  const critDamageCost = combatStats.nextCritDamageUpgradeCost;
  const doubleStrikeCost = combatStats.nextDoubleStrikeUpgradeCost;
  const goldMasteryCost = combatStats.nextGoldMasteryUpgradeCost;
  const attackSpeedCost = combatStats.nextAttackSpeedUpgradeCost;
  const chainAttackCost = combatStats.nextChainAttackUpgradeCost;
  const areaDamageCost = combatStats.nextAreaDamageUpgradeCost;
  const comboMasteryCost = combatStats.nextComboMasteryUpgradeCost;
  const speedIntervalDisplay = formatIntervalPairTr(
    combatStats.autoAttackIntervalSec,
    combatStats.nextAutoAttackIntervalSec
  );

  // Strict 4×2 (8 Unlimited Upgrade Cards) Order & Icons Matching Reference Visual:
  // Top Row:    1. Saldırı Gücü | 2. Kritik Hasar | 3. Çift Vuruş | 4. Altın Ustalığı
  // Bottom Row: 5. Saldırı Hızı | 6. Zincirleme Saldırı | 7. Alan Hasarı | 8. Kombo Ustalığı
  const cards: readonly UpgradeCardDescriptor[] = [
    {
      id: 'attack',
      testKey: 'attack',
      title: 'Saldırı Gücü',
      levelNum: combatStats.attackUpgradeLevel,
      currentValueAttr: combatStats.attackPower,
      currentDisplay: `${combatStats.attackPower}`,
      nextDisplay: `${combatStats.nextAttackPower}`,
      statUnit: 'Hasar',
      cost: attackCost,
      affordable: canAfford(attackCost),
      icon: (
        <Sword
          className="h-[11px] w-[11px] sm:h-[15px] sm:w-[15px] text-[#E2E8F0] drop-shadow-[0_0_4px_rgba(226,232,240,0.65)]"
          strokeWidth={2.4}
          aria-hidden="true"
        />
      ),
      onBuy: onUpgradeAttackPower,
    },
    {
      id: 'crit_damage',
      testKey: 'crit-damage',
      title: 'Kritik Hasar',
      levelNum: combatStats.critDamageUpgradeLevel,
      currentValueAttr: Number(combatStats.critCardChancePct.toFixed(4)),
      currentDisplay: formatCardPctTr(combatStats.critCardChancePct),
      nextDisplay: formatCardPctTr(combatStats.nextCritCardChancePct),
      statUnit: 'İhtimal',
      cost: critDamageCost,
      affordable: canAfford(critDamageCost),
      icon: (
        <CritBurstIcon className="h-[12px] w-[12px] sm:h-[16px] sm:w-[16px] drop-shadow-[0_0_5px_rgba(251,146,60,0.75)]" />
      ),
      onBuy: onUpgradeCritDamage,
    },
    {
      id: 'double_strike',
      testKey: 'double-strike',
      title: 'Çift Vuruş',
      levelNum: combatStats.doubleStrikeUpgradeLevel,
      currentValueAttr: Number(combatStats.doubleStrikeChancePct.toFixed(4)),
      currentDisplay: formatCardPctTr(combatStats.doubleStrikeChancePct),
      nextDisplay: formatCardPctTr(combatStats.nextDoubleStrikeChancePct),
      statUnit: 'İhtimal',
      cost: doubleStrikeCost,
      affordable: canAfford(doubleStrikeCost),
      icon: (
        <Swords
          className="h-[11px] w-[11px] sm:h-[15px] sm:w-[15px] text-[#D8B4FE] drop-shadow-[0_0_5px_rgba(216,180,254,0.7)]"
          strokeWidth={2.3}
          aria-hidden="true"
        />
      ),
      onBuy: onUpgradeDoubleStrike,
    },
    {
      id: 'gold_mastery',
      testKey: 'gold-mastery',
      title: 'Altın Ustalığı',
      levelNum: combatStats.goldMasteryUpgradeLevel,
      currentValueAttr: combatStats.goldMasteryPct,
      currentDisplay: `%${combatStats.goldMasteryPct}`,
      nextDisplay: `%${combatStats.nextGoldMasteryPct}`,
      statUnit: 'Bonus',
      cost: goldMasteryCost,
      affordable: canAfford(goldMasteryCost),
      icon: (
        <HudGoldPouchIcon className="h-[12px] w-[12px] sm:h-[16px] sm:w-[16px] drop-shadow-[0_0_5px_rgba(250,204,21,0.65)]" />
      ),
      onBuy: onUpgradeGoldMastery,
    },
    {
      id: 'attack_speed',
      testKey: 'attack-speed',
      title: 'Saldırı Hızı',
      levelNum: combatStats.attackSpeedUpgradeLevel,
      currentValueAttr: Number(combatStats.autoAttackIntervalSec.toFixed(4)),
      currentDisplay: speedIntervalDisplay.currentDisplay,
      nextDisplay: speedIntervalDisplay.nextDisplay,
      statUnit: 'sn',
      cost: attackSpeedCost,
      affordable: canAfford(attackSpeedCost),
      icon: (
        <Timer
          className="h-[11px] w-[11px] sm:h-[15px] sm:w-[15px] text-[#86EFAC] drop-shadow-[0_0_5px_rgba(134,239,172,0.7)]"
          strokeWidth={2.4}
          aria-hidden="true"
        />
      ),
      onBuy: onUpgradeAttackSpeed,
    },
    {
      id: 'chain_attack',
      testKey: 'chain-attack',
      title: 'Zincirleme Saldırı',
      levelNum: combatStats.chainAttackUpgradeLevel,
      currentValueAttr: Number(combatStats.chainAttackPct.toFixed(4)),
      currentDisplay: formatCardPctTr(combatStats.chainAttackPct),
      nextDisplay: formatCardPctTr(combatStats.nextChainAttackPct),
      statUnit: 'İhtimal',
      cost: chainAttackCost,
      affordable: canAfford(chainAttackCost),
      icon: (
        <Link2
          className="h-[11px] w-[11px] sm:h-[15px] sm:w-[15px] text-[#93C5FD] drop-shadow-[0_0_5px_rgba(147,197,253,0.7)]"
          strokeWidth={2.5}
          aria-hidden="true"
        />
      ),
      onBuy: onUpgradeChainAttack,
    },
    {
      id: 'area_damage',
      testKey: 'area-damage',
      title: 'Alan Hasarı',
      levelNum: combatStats.areaDamageUpgradeLevel,
      currentValueAttr: Number(combatStats.areaDamagePct.toFixed(4)),
      currentDisplay: formatCardPctTr(combatStats.areaDamagePct),
      nextDisplay: formatCardPctTr(combatStats.nextAreaDamagePct),
      statUnit: 'Hasar',
      cost: areaDamageCost,
      affordable: canAfford(areaDamageCost),
      icon: (
        <MagicBlastIcon className="h-[12px] w-[12px] sm:h-[16px] sm:w-[16px] drop-shadow-[0_0_5px_rgba(232,121,249,0.75)]" />
      ),
      onBuy: onUpgradeAreaDamage,
    },
    {
      id: 'combo_mastery',
      testKey: 'combo-mastery',
      title: 'Kombo Ustalığı',
      levelNum: combatStats.comboMasteryUpgradeLevel,
      currentValueAttr: combatStats.comboMasteryBonusPerStep,
      currentDisplay: `+${combatStats.comboMasteryBonusPerStep}`,
      nextDisplay: `+${combatStats.nextComboMasteryBonusPerStep}`,
      statUnit: 'Hasar',
      cost: comboMasteryCost,
      affordable: canAfford(comboMasteryCost),
      icon: (
        <Skull
          className="h-[11px] w-[11px] sm:h-[15px] sm:w-[15px] text-[#F1F5F9] drop-shadow-[0_0_5px_rgba(241,245,249,0.65)]"
          strokeWidth={2.3}
          aria-hidden="true"
        />
      ),
      onBuy: onUpgradeComboMastery,
    },
  ];

  return (
    <div
      data-testid="ingame-hero-upgrade-bar"
      aria-label="Kahraman Gelişimi"
      onPointerDown={stopCanvasEvent}
      onPointerUp={stopCanvasEvent}
      onTouchStart={stopCanvasEvent}
      onMouseDown={stopCanvasEvent}
      onClick={stopCanvasEvent}
      className="pointer-events-auto relative w-full select-none bg-gradient-to-b from-[#171128] via-[#120D21] to-[#0B0816] pt-[5px] pb-[max(0.35rem,env(safe-area-inset-bottom))]"
    >
      {/* Non-blocking ephemeral toast floating above the bar strictly when triggered */}
      {inlineFeedback && (
        <div className="pointer-events-none absolute -top-7 left-1/2 z-40 -translate-x-1/2">
          <span
            key={`ig-fb-${inlineFeedback.seq}`}
            data-testid="ingame-upgrade-feedback"
            role="status"
            aria-live="polite"
            className={`inline-block max-w-[92vw] truncate rounded-md border px-2.5 py-0.5 text-[9.5px] sm:text-[10.5px] font-extrabold leading-tight shadow-[0_4px_12px_rgba(0,0,0,0.75)] ${
              inlineFeedback.tone === 'ok'
                ? 'border-[#4ADE80]/80 bg-[#0F2F23]/95 text-[#BBF7D0]'
                : 'border-[#FCA5A5]/75 bg-[#3B131C]/95 text-[#FECACA]'
            }`}
          >
            {inlineFeedback.text}
          </span>
        </div>
      )}

      {/* Screen-reader live gold readout for automated test compatibility */}
      <span data-testid="ingame-upgrade-bar-gold" className="sr-only">
        {formatGold(safeGold)}
      </span>

      <div className="mx-auto w-full max-w-[780px] px-1 sm:px-2.5">
        {/* Strict Fixed 4-Column × 2-Row Compact Tap-To-Buy Grid (Identical Dimensions Preserved) */}
        <div
          data-testid="ingame-hero-upgrade-panel"
          className="grid grid-cols-4 gap-[4px] sm:gap-[6px]"
        >
          {cards.map((card) => {
            const isFlashing = flashCard?.id === card.id;
            return (
              <button
                key={card.id}
                type="button"
                tabIndex={-1}
                data-testid={`ingame-upgrade-card-${card.testKey}`}
                data-upgrade-level={card.levelNum}
                data-current-value={card.currentValueAttr}
                data-maxed="false"
                data-cost={card.cost}
                data-affordable={card.affordable ? 'true' : 'false'}
                aria-label={`${card.title}, Seviye ${card.levelNum}, ${card.currentDisplay} → ${card.nextDisplay} ${card.statUnit}, Maliyet ${
                  adminSandboxFreeBuy ? 'Ücretsiz' : `${formatGold(card.cost)} altın`
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  e.currentTarget.blur();
                  handleBuy(card.id, card.onBuy);
                }}
                className={`group relative flex h-[48px] min-[390px]:h-[50px] sm:h-[46px] w-full min-w-0 flex-col justify-between sm:flex-row sm:items-center sm:justify-between overflow-hidden rounded-[7px] border px-[4px] py-[2.5px] sm:px-2 sm:py-[3px] text-left transition-all duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#FDE047] ${
                  isFlashing
                    ? 'border-[#FEF08A] bg-gradient-to-b from-[#3E2866] to-[#24153E] ring-1 ring-[#FDE047]/90 scale-[0.98]'
                    : card.affordable
                    ? 'border-[#D4A64A]/85 bg-gradient-to-b from-[#291E42] via-[#1F1634] to-[#170F29] shadow-[inset_0_1px_0_rgba(255,236,179,0.16),0_2px_6px_rgba(0,0,0,0.45)] hover:border-[#FDE047] hover:brightness-110 active:scale-[0.96]'
                    : 'border-[#8D6E39]/55 bg-gradient-to-b from-[#1E1632] via-[#171128] to-[#120D20] opacity-90 active:scale-[0.98]'
                }`}
              >
                {/* Row 1 (Mobile) / Left Block (Desktop): Icon + Upgrade Name (+ Desktop Stat Preview) */}
                <div className="flex min-w-0 w-full sm:w-auto sm:flex-1 items-center gap-[3px] sm:gap-1.5">
                  <span className="flex h-[12px] w-[12px] sm:h-[17px] sm:w-[17px] shrink-0 items-center justify-center">
                    {card.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-1 min-w-0">
                      <span className="truncate font-display text-[7.5px] min-[390px]:text-[8px] sm:text-[10.5px] font-extrabold leading-none tracking-[-0.01em] sm:tracking-[-0.01em] text-[#F8F3FF] drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]">
                        {card.title}
                      </span>
                      {/* Desktop inline level right beside title */}
                      <span className="hidden sm:inline shrink-0 font-mono-num text-[8px] font-bold leading-none text-[#BEB0DB] tabular-nums">
                        Sv.{card.levelNum}
                      </span>
                    </div>
                    {/* Desktop single-line current → next stat preview */}
                    <div
                      data-testid={`ingame-upgrade-stat-desktop-${card.testKey}`}
                      className="hidden sm:flex items-center gap-[2px] mt-[2px] truncate font-mono-num text-[8.5px] font-bold leading-none tracking-[-0.01em] tabular-nums whitespace-nowrap"
                    >
                      <span className="text-[#E6DFF5]">{card.currentDisplay}</span>
                      <span className="text-[#FDE68A]" aria-hidden="true">→</span>
                      <span className="text-[#6EE7B7] font-extrabold">{card.nextDisplay}</span>
                      <span className="text-[#C7B8E2] ml-[1px]">{card.statUnit}</span>
                    </div>
                  </div>
                </div>

                {/* Row 2 (Mobile Only): Compact Single-Line Current → Next Stat Info */}
                <div
                  data-testid={`ingame-upgrade-value-${card.testKey}`}
                  className="sm:hidden w-full truncate font-mono-num text-[6.5px] min-[390px]:text-[7px] font-bold leading-none tracking-[-0.015em] tabular-nums whitespace-nowrap"
                >
                  <span className="text-[#E6DFF5]">{card.currentDisplay}</span>
                  <span className="text-[#FDE68A] mx-[1px]" aria-hidden="true">→</span>
                  <span className="text-[#6EE7B7] font-extrabold">{card.nextDisplay}</span>
                  <span className="text-[#C7B8E2] ml-[1.5px]">{card.statUnit}</span>
                </div>

                {/* Row 3 (Mobile) / Right Side (Desktop): Level (mobile) + Golden Cost Badge */}
                <div className="flex w-full sm:w-auto items-center justify-between sm:justify-end gap-1 min-w-0">
                  <span
                    data-testid={`ingame-upgrade-level-${card.testKey}`}
                    className="sm:hidden font-mono-num text-[7px] min-[390px]:text-[7.5px] font-bold leading-none text-[#C4B5E0] tabular-nums whitespace-nowrap"
                  >
                    Sv.{card.levelNum}
                  </span>

                  <span
                    data-testid={`ingame-upgrade-btn-${card.testKey}`}
                    className={`inline-flex h-[16px] sm:h-[22px] shrink-0 items-center justify-center gap-[2px] sm:gap-1 rounded-[4px] border px-[4px] sm:px-1.5 font-mono-num text-[8px] min-[390px]:text-[8.5px] sm:text-[11px] font-black leading-none tabular-nums whitespace-nowrap transition-colors ${
                      card.affordable
                        ? 'border-[#FFF1B8]/90 bg-gradient-to-b from-[#F8CE5D] via-[#E5AA33] to-[#C88818] text-[#221103] shadow-[0_1px_4px_rgba(245,197,74,0.4)]'
                        : 'border-[#967A45]/70 bg-gradient-to-b from-[#7E663A] to-[#584524] text-[#F5E7C4]'
                    }`}
                  >
                    <ShopGoldCoinIcon className="h-[8.5px] w-[8.5px] sm:h-[12px] sm:w-[12px] shrink-0" />
                    <span data-testid={`ingame-upgrade-cost-${card.testKey}`}>
                      {adminSandboxFreeBuy ? 'ÜCR' : formatGold(card.cost)}
                    </span>
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
