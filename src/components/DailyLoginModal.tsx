import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarCheck, Check, Clock, Gift, Lock, Sparkles } from 'lucide-react';
import type { GoldWalletState } from '../game/goldEconomy';
import {
  type ClaimEnhancedDailyLoginResult,
  getDailyLoginOverview,
} from '../game/playerSystems';
import { ShopGoldCoinIcon, ShopItemArt } from './ShopItemArt';
import { SwampButton, SwampIconButton } from './SwampButton';

export interface DailyLoginModalProps {
  open: boolean;
  goldWallet: GoldWalletState;
  todayDateKey?: string;
  isAdminTest?: boolean;
  onClaimDailyLogin: () => ClaimEnhancedDailyLoginResult;
  onClose: () => void;
}

function formatCountdownToMidnight(): string {
  const now = new Date();
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    0
  );
  const diffMs = Math.max(0, nextMidnight.getTime() - now.getTime());
  const totalMins = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return `${hours}sa ${String(mins).padStart(2, '0')}dk`;
}

/** Filigree gold corner ornament matching the ornate Swamp Ghost reference frame */
function OrnateCornerFlourish({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      className={`pointer-events-none h-7 w-7 text-[#D4AE58]/80 ${className ?? ''}`}
    >
      <path
        d="M3 33V12C3 7.03 7.03 3 12 3H33"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M7 25C7 17.5 7 14 10.5 10.5C14 7 17.5 7 25 7"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.85"
      />
      <path
        d="M11 16C11 12.8 12.8 11 16 11"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.7"
      />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" />
    </svg>
  );
}

/** Ornate purple-gold Special Treasure Chest icon for Day 7 Grand Reward (1 Özel Sandık) */
function SpecialChestArt({ className = 'h-11 w-11' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" className={className}>
      {/* Soft mystical aura */}
      <ellipse cx="32" cy="34" rx="24" ry="20" fill="#A855F7" opacity="0.22" />
      {/* Chest lid */}
      <path
        d="M11 28C11 19 20 14 32 14C44 14 53 19 53 28V31H11V28Z"
        fill="#581C87"
        stroke="#F6D574"
        strokeWidth="2.4"
      />
      {/* Chest lower body */}
      <rect
        x="12"
        y="31"
        width="40"
        height="21"
        rx="4"
        fill="#3B0764"
        stroke="#F6D574"
        strokeWidth="2.4"
      />
      {/* Vertical gold bands */}
      <rect x="20" y="16" width="4.5" height="35" fill="#EAB308" opacity="0.9" />
      <rect x="39.5" y="16" width="4.5" height="35" fill="#EAB308" opacity="0.9" />
      {/* Horizontal trim */}
      <rect x="11" y="29" width="42" height="4.5" rx="1.5" fill="#FDE047" stroke="#422006" strokeWidth="1.2" />
      {/* Center amethyst gem lock */}
      <rect x="27" y="27" width="10" height="11" rx="2.5" fill="#FACC15" stroke="#422006" strokeWidth="1.5" />
      <polygon points="32,29 35,32.5 32,36 29,32.5" fill="#E879F9" stroke="#581C87" strokeWidth="0.8" />
      {/* Sparkles */}
      <path d="M16 12L17.4 15L20.4 16.4L17.4 17.8L16 20.8L14.6 17.8L11.6 16.4L14.6 15L16 12Z" fill="#FEF08A" />
      <path d="M50 11L51 13.4L53.4 14.4L51 15.4L50 17.8L49 15.4L46.6 14.4L49 13.4L50 11Z" fill="#FDE047" />
    </svg>
  );
}

export function DailyLoginModal({
  open,
  goldWallet,
  todayDateKey,
  isAdminTest = false,
  onClaimDailyLogin,
  onClose,
}: DailyLoginModalProps) {
  const [claimFeedback, setClaimFeedback] = useState<ClaimEnhancedDailyLoginResult | null>(null);
  const [countdown, setCountdown] = useState(() => formatCountdownToMidnight());
  const claimLockRef = useRef(false);

  const overview = useMemo(
    () => getDailyLoginOverview(goldWallet, todayDateKey),
    [goldWallet, todayDateKey]
  );

  useEffect(() => {
    if (!open) {
      setClaimFeedback(null);
      claimLockRef.current = false;
      return;
    }
    claimLockRef.current = false;
    setCountdown(formatCountdownToMidnight());
    const intervalId = window.setInterval(() => {
      setCountdown(formatCountdownToMidnight());
    }, 30000);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const firstSixDays = overview.days.slice(0, 6);
  const daySeven = overview.days[6];

  const handleClaim = () => {
    if (claimLockRef.current || !overview.canClaimToday || isAdminTest) return;
    claimLockRef.current = true;
    const res = onClaimDailyLogin();
    setClaimFeedback(res);
    if (!res.ok) {
      claimLockRef.current = false;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#060E12]/78 p-2 sm:p-4 backdrop-blur-[2px] pointer-events-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="daily-login-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Centered Ornate Dark Navy & Swamp Green Frame with Gold Border */}
      <div
        data-testid="daily-login-modal"
        className="relative flex w-full max-w-[min(100vw-1rem,448px)] max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-[22px] border-[1.5px] border-[#CBA353] bg-gradient-to-b from-[#112329] via-[#0C1A1F] to-[#091317] text-[#EEF5F2] shadow-[0_20px_54px_rgba(0,0,0,0.8),0_0_24px_rgba(203,163,83,0.14)]"
      >
        {/* Subtle inner decorative hairline frame */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-[5px] rounded-[17px] border border-[#CBA353]/35 z-10"
        />

        {/* Delicate ornate gold filigree corner flourishes */}
        <OrnateCornerFlourish className="absolute top-1.5 left-1.5 z-20" />
        <OrnateCornerFlourish className="absolute top-1.5 right-1.5 z-20 rotate-90" />
        <OrnateCornerFlourish className="absolute bottom-1.5 right-1.5 z-20 rotate-180" />
        <OrnateCornerFlourish className="absolute bottom-1.5 left-1.5 z-20 -rotate-90" />

        {/* Header */}
        <header className="relative z-10 shrink-0 border-b border-[#CBA353]/45 bg-gradient-to-b from-[#152B31]/90 to-[#0E1E24]/85 px-3.5 sm:px-4 pt-3.5 pb-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <div className="flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl border border-[#CBA353]/60 bg-[#152D32] text-[#ECCD7E] shadow-inner">
                <CalendarCheck className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2
                  id="daily-login-modal-title"
                  className="font-display text-[14.5px] sm:text-[18px] font-black tracking-[0.02em] sm:tracking-[0.04em] text-[#EED081] leading-tight whitespace-nowrap drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]"
                >
                  GÜNLÜK GİRİŞ ÖDÜLLERİ
                </h2>
                <p className="mt-0.5 text-[10px] sm:text-[11px] font-medium text-[#B8CBC5] leading-snug">
                  Her gün giriş yap, altın, yetenek ve 7. gün Özel Sandık kazan
                </p>
              </div>
            </div>

            <SwampIconButton
              variant="close"
              sizePx={36}
              data-testid="daily-login-close-btn"
              onClick={onClose}
              aria-label="Günlük giriş ekranını kapat"
            />
          </div>
        </header>

        {/* Scrollable Content */}
        <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3.5 space-y-3">
          {/* Streak & Countdown Status Bar */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[#325753] bg-[#0F2328]/95 px-3 py-2 text-[11px] sm:text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-[#D6E6E1] min-w-0">
              <Sparkles className="h-3.5 w-3.5 text-[#3FD38B] shrink-0" aria-hidden="true" />
              <span className="truncate">
                Aktif Seri:{' '}
                <strong
                  data-testid="daily-login-streak-label"
                  className="font-mono-num font-extrabold text-[#4DE09A]"
                >
                  Gün {overview.canClaimToday ? overview.nextStreakDay : overview.currentStreakDay} / 7
                </strong>
              </span>
            </div>
            <div className="flex items-center gap-1 font-mono-num text-[10.5px] sm:text-[11px] font-semibold text-[#B5C9C3] whitespace-nowrap shrink-0">
              <Clock className="h-3.5 w-3.5 text-[#9BB4AE]" aria-hidden="true" />
              <span>Yeni gün: {countdown}</span>
            </div>
          </div>

          {isAdminTest && (
            <div className="rounded-xl border border-[#CBA353]/65 bg-[#292313]/90 px-3 py-2 text-[11px] font-semibold text-[#FDE68A]">
              Admin Test Modu aktif — gerçek günlük giriş ödülü alınamaz ve cüzdan etkilenmez.
            </div>
          )}

          {/* Claim Feedback Banner */}
          {claimFeedback && (
            <div
              data-testid="daily-login-feedback"
              role="status"
              className={`rounded-xl border px-3 py-2.5 flex items-center gap-2.5 ${
                claimFeedback.ok
                  ? 'border-[#38B980]/80 bg-[#14372F] text-[#D1FAE5]'
                  : 'border-[#D9A94E]/75 bg-[#2D2414] text-[#FEF3C7]'
              }`}
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-current/25 bg-black/25">
                {claimFeedback.abilityAwarded ? (
                  <ShopItemArt itemId={claimFeedback.abilityAwarded.abilityId} className="h-7 w-7" />
                ) : claimFeedback.specialChestAwarded > 0 ? (
                  <SpecialChestArt className="h-8 w-8" />
                ) : claimFeedback.goldAwarded > 0 ? (
                  <ShopGoldCoinIcon className="h-7 w-7" />
                ) : (
                  <Gift className="h-4.5 w-4.5" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <div className="font-display text-xs sm:text-sm font-extrabold leading-tight">
                  {claimFeedback.headline}
                </div>
                <p className="mt-0.5 text-[10.5px] opacity-90 leading-snug">
                  {claimFeedback.subtext}
                </p>
              </div>
            </div>
          )}

          {/* Days 1–6 Compact 3×2 Grid */}
          <div className="grid grid-cols-3 gap-2">
            {firstSixDays.map((dayItem) => {
              const isToday = dayItem.status === 'available_today';
              const isClaimed = dayItem.status === 'claimed';

              const cardInner = (
                <>
                  <div className="flex items-center justify-between text-[10px] font-bold tracking-wide">
                    <span
                      className={
                        isToday
                          ? 'text-[#FCE38A]'
                          : isClaimed
                          ? 'text-[#B8F2D5]'
                          : 'text-[#9BB2B6]'
                      }
                    >
                      GÜN {dayItem.day}
                    </span>
                    {isClaimed ? (
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#38C184] text-[#082419]">
                        <Check className="h-2.5 w-2.5 stroke-[3]" aria-hidden="true" />
                      </span>
                    ) : isToday ? (
                      <Sparkles className="h-3.5 w-3.5 text-[#F6D365]" aria-hidden="true" />
                    ) : (
                      <Lock className="h-3 w-3 text-[#7C969B]" aria-hidden="true" />
                    )}
                  </div>

                  <div className="my-2 flex items-center justify-center">
                    {dayItem.rewardKind === 'ability' && dayItem.abilityId ? (
                      <ShopItemArt
                        itemId={dayItem.abilityId}
                        className="h-8 w-8 drop-shadow-[0_2px_4px_rgba(0,0,0,0.45)]"
                      />
                    ) : (
                      <ShopGoldCoinIcon className="h-8 w-8 drop-shadow-[0_2px_4px_rgba(0,0,0,0.45)]" />
                    )}
                  </div>

                  <div className="font-mono-num text-[12px] sm:text-[13px] font-extrabold text-[#F3F8F6] leading-none">
                    {dayItem.shortLabel}
                  </div>
                </>
              );

              if (isToday) {
                return (
                  <button
                    key={dayItem.day}
                    type="button"
                    disabled={isAdminTest}
                    data-testid={`daily-login-day-${dayItem.day}`}
                    data-day-status={dayItem.status}
                    onClick={handleClaim}
                    className="relative rounded-xl border-[1.5px] border-[#E7C25A] bg-gradient-to-b from-[#1B4A3E] to-[#112F29] p-2.5 text-center shadow-[0_0_16px_rgba(231,194,90,0.25)] transition hover:brightness-110 active:scale-[0.98] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {cardInner}
                  </button>
                );
              }

              return (
                <div
                  key={dayItem.day}
                  data-testid={`daily-login-day-${dayItem.day}`}
                  data-day-status={dayItem.status}
                  className={`relative rounded-xl border p-2.5 text-center transition ${
                    isClaimed
                      ? 'border-[#38B980] bg-gradient-to-b from-[#163F36] to-[#102B26] shadow-[0_0_12px_rgba(56,185,128,0.18)]'
                      : 'border-[#314C53] bg-gradient-to-b from-[#13252C] to-[#0F1E24]'
                  }`}
                >
                  {cardInner}
                </div>
              );
            })}
          </div>

          {/* Day 7 Weekly Special Grand Reward Area (1 Özel Sandık) */}
          {daySeven && (() => {
            const isDay7Today = daySeven.status === 'available_today';
            const day7Inner = (
              <>
                <div className="flex items-center gap-3 min-w-0 text-left">
                  {/* Ornate Gold Double-Framed Icon Box */}
                  <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-[#CBA353]/85 bg-gradient-to-b from-[#2E1A42] to-[#1A1029] p-1.5 shadow-inner">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-[3px] rounded-[8px] border border-[#CBA353]/40"
                    />
                    <SpecialChestArt className="h-11 w-11 relative z-10" />
                  </div>

                  <div className="min-w-0">
                    <div className="inline-flex items-center rounded-sm bg-gradient-to-r from-[#D7B257] to-[#B78D38] px-2 py-0.5 text-[9.5px] sm:text-[10px] font-black uppercase tracking-wider text-[#171B14]">
                      GÜN 7 · HAFTALIK BÜYÜK ÖDÜL
                    </div>
                    <div className="mt-1 font-display text-base sm:text-[17px] font-black text-[#F6E8B1] leading-tight">
                      {daySeven.rewardLabel}
                    </div>
                    <p className="mt-0.5 text-[10.5px] font-medium text-[#B9CAC4] leading-snug">
                      Sandıklar bölümüne eklenir; 7. gün sonrası döngü 1. günden yeniden başlar.
                    </p>
                  </div>
                </div>

                {daySeven.status === 'claimed' ? (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#38C184] text-[#082419]">
                    <Check className="h-3.5 w-3.5 stroke-[3]" aria-hidden="true" />
                  </span>
                ) : isDay7Today ? (
                  <Sparkles className="h-4.5 w-4.5 shrink-0 text-[#F6D365]" aria-hidden="true" />
                ) : (
                  <Lock className="h-4 w-4 shrink-0 text-[#8CA2A3]" aria-hidden="true" />
                )}
              </>
            );

            const day7Class = `w-full rounded-xl border p-3 flex items-center justify-between gap-3 transition ${
              isDay7Today
                ? 'border-[#E7C25A] bg-gradient-to-r from-[#193D35] via-[#242848] to-[#342147] shadow-[0_0_18px_rgba(231,194,90,0.24)] hover:brightness-110 active:scale-[0.99] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed'
                : daySeven.status === 'claimed'
                ? 'border-[#38B980] bg-gradient-to-r from-[#153931] to-[#112A26]'
                : 'border-[#6D644B] bg-gradient-to-r from-[#16272B] via-[#1C2C2A] to-[#262B23]'
            }`;

            if (isDay7Today) {
              return (
                <button
                  type="button"
                  disabled={isAdminTest}
                  data-testid="daily-login-day-7"
                  data-day-status={daySeven.status}
                  onClick={handleClaim}
                  className={day7Class}
                >
                  {day7Inner}
                </button>
              );
            }

            return (
              <div
                data-testid="daily-login-day-7"
                data-day-status={daySeven.status}
                className={day7Class}
              >
                {day7Inner}
              </div>
            );
          })()}

          {/* Bottom Claim CTA or Already-Claimed Status Strip */}
          <div className="pt-0.5 pb-1">
            {overview.canClaimToday ? (
              <SwampButton
                variant="reward"
                disabled={isAdminTest}
                data-testid="daily-login-claim-btn"
                onClick={handleClaim}
                className="w-full !h-[52px]"
                textClassName="!text-[12.5px] sm:!text-[13.5px] !normal-case"
              >
                <span>
                  Gün {overview.nextStreakDay} Ödülünü Al ({overview.nextReward.label})
                </span>
              </SwampButton>
            ) : (
              <div
                data-testid="daily-login-already-claimed"
                className="w-full rounded-xl border border-[#38B980]/80 bg-[#13382F]/90 px-3.5 py-2.5 text-center text-xs sm:text-[13px] font-bold text-[#95EBC2] flex items-center justify-center gap-2"
              >
                <Check className="h-4 w-4 shrink-0 text-[#4CE29B]" aria-hidden="true" />
                <span>Bugünün giriş ödülü alındı · Yarın tekrar uğra!</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
