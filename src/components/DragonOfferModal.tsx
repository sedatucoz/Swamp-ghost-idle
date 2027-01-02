import React, { useEffect } from 'react';
import { Crown, Flame, ShoppingBag, Star, X } from 'lucide-react';
import { DRAGON_FULL_EVOLUTION_OFFERS } from '../game/economyConfig';

export interface DragonOfferModalProps {
  readonly open: boolean;
  readonly displayPrice?: string;
  readonly fullEvolutionLevel5Price?: string;
  readonly dragonOwned?: boolean;
  readonly dragonEvolutionLevel?: number;
  readonly billingBusy?: boolean;
  readonly statusMessage?: {
    readonly tone: 'info' | 'warn' | 'success';
    readonly text: string;
  } | null;
  readonly onBuyStarterPack?: () => void;
  readonly onBuyAllLevels?: () => void;
  readonly onOpenDragonDetails?: () => void;
  readonly onClose: () => void;
}

const DEFAULT_DRAGON_FULL_LEVEL5_PRICE =
  DRAGON_FULL_EVOLUTION_OFFERS[0]?.defaultTargetPriceTry ?? '529,99 TL';

/**
 * Concise Legendary Dragon Ghost offer notification:
 * - Removes verbose paragraphs and extra info cards
 * - Displays Dragon title, framed portrait, direct Starter Pack purchase CTA,
 *   and direct "TÜM LEVELLERİ SATIN AL" CTA using real catalog/Play pricing.
 */
export function DragonOfferModal({
  open,
  displayPrice = '249,99 TL',
  fullEvolutionLevel5Price = DEFAULT_DRAGON_FULL_LEVEL5_PRICE,
  dragonOwned = false,
  dragonEvolutionLevel = 1,
  billingBusy = false,
  statusMessage = null,
  onBuyStarterPack,
  onBuyAllLevels,
  onOpenDragonDetails,
  onClose,
}: DragonOfferModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !billingBusy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, billingBusy, onClose]);

  if (!open) return null;

  const isMaxDragon = dragonOwned && dragonEvolutionLevel >= 5;

  return (
    <div
      data-testid="dragon-offer-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Efsanevi Ejderha Paketi"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#070B12]/80 backdrop-blur-[3px] animate-fadeIn"
      onClick={(e) => {
        if (e.target === e.currentTarget && !billingBusy) onClose();
      }}
    >
      <div className="relative w-full max-w-[344px] mx-auto">
        {/* Close button */}
        <button
          type="button"
          data-testid="dragon-offer-close-btn"
          aria-label="Ejderha Paketini Kapat"
          disabled={billingBusy}
          onClick={onClose}
          className="absolute -top-2.5 -right-2 z-30 w-8 h-8 rounded-full bg-[#1C1412] border-2 border-[#E6B856] text-[#FDE68A] hover:bg-[#2F1D17] flex items-center justify-center shadow-[0_4px_12px_rgba(0,0,0,0.65)] cursor-pointer transition disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Top Ornate Scrolled Ribbon Header */}
        <div className="relative z-20 mx-auto w-[96%] -mb-3.5">
          <div className="relative rounded-xl border-2 border-[#F5C95B] bg-gradient-to-b from-[#6B2A14] via-[#4C1A0C] to-[#321008] px-3 py-2 text-center shadow-[0_6px_18px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,235,160,0.45)]">
            <div className="absolute -top-2.5 left-1/2 -translate-x-1/2 w-5 h-5 rotate-45 rounded-[4px] border-2 border-[#FDE047] bg-gradient-to-br from-[#F97316] to-[#B91C1C] shadow-[0_0_10px_rgba(249,115,22,0.8)]" />
            <h2
              data-testid="dragon-offer-title"
              className="font-display text-[17px] sm:text-[18px] font-black tracking-[0.04em] text-[#FFF3D1] drop-shadow-[0_2px_2px_rgba(32,12,4,0.95)] pt-0.5"
            >
              EFSANEVİ EJDERHA HAYALETİ
            </h2>
          </div>
        </div>

        {/* Main Golden Ornate Card Frame */}
        <div className="relative rounded-[22px] p-[3px] bg-gradient-to-b from-[#FDE68A] via-[#EA580C] to-[#7C2D12] shadow-[0_18px_48px_rgba(0,0,0,0.75),0_0_32px_rgba(249,115,22,0.3)]">
          <div className="relative rounded-[19px] bg-gradient-to-b from-[#2A140D] via-[#1C0D0A] to-[#120807] border border-[#F5C95B]/45 px-3.5 pt-6 pb-3.5 overflow-hidden">
            {/* Corner Ember Diamonds */}
            <span className="pointer-events-none absolute top-2 left-2 w-2.5 h-2.5 rotate-45 bg-gradient-to-br from-[#FB923C] to-[#991B1B] border border-[#FDE68A]" />
            <span className="pointer-events-none absolute top-2 right-2 w-2.5 h-2.5 rotate-45 bg-gradient-to-br from-[#FB923C] to-[#991B1B] border border-[#FDE68A]" />
            <span className="pointer-events-none absolute bottom-2 left-2 w-2.5 h-2.5 rotate-45 bg-gradient-to-br from-[#FB923C] to-[#991B1B] border border-[#FDE68A]" />
            <span className="pointer-events-none absolute bottom-2 right-2 w-2.5 h-2.5 rotate-45 bg-gradient-to-br from-[#FB923C] to-[#991B1B] border border-[#FDE68A]" />

            {/* Compact Badge + 3 Stars */}
            <div className="relative z-10 flex flex-col items-center">
              <div
                data-testid="dragon-offer-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-[#FFF3B0] bg-gradient-to-b from-[#F9D673] via-[#EA580C] to-[#9A3412] px-4 py-0.5 text-[11px] font-black tracking-[0.1em] text-[#FFF8E7] shadow-[0_3px_10px_rgba(249,115,22,0.5)]"
              >
                <Flame className="w-3 h-3 fill-[#FDE68A] text-[#FDE68A]" />
                <span>EFSANEVİ PAKET</span>
                <Flame className="w-3 h-3 fill-[#FDE68A] text-[#FDE68A]" />
              </div>
              <div
                className="mt-1.5 flex items-center justify-center gap-1"
                aria-label="3 Yıldız Efsanevi"
              >
                {[0, 1, 2].map((idx) => (
                  <Star
                    key={idx}
                    className={`fill-[#FFD166] text-[#8A4614] drop-shadow-[0_0_6px_rgba(255,190,60,0.85)] ${
                      idx === 1 ? 'w-5 h-5 -mt-0.5' : 'w-4 h-4'
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* Framed Dragon Ghost Portrait */}
            <div className="relative mt-2.5 mx-auto w-full max-w-[238px] aspect-[1.12/1] rounded-2xl border-2 border-[#E6AD49]/70 bg-[radial-gradient(circle_at_50%_48%,rgba(249,115,22,0.34),rgba(54,20,11,0.86)_62%,rgba(19,9,7,0.98)_100%)] overflow-hidden shadow-[inset_0_0_24px_rgba(249,115,22,0.3)] flex items-center justify-center p-3">
              <img
                src="/assets/helpers/ejderha_level_1.png"
                alt="Efsanevi Ejderha Hayaleti"
                className="w-full h-full object-contain drop-shadow-[0_10px_18px_rgba(249,115,22,0.55)] select-none pointer-events-none"
              />
              <div className="pointer-events-none absolute inset-0 rounded-2xl shadow-[inset_0_0_20px_8px_rgba(22,10,7,0.55)]" />
            </div>

            {statusMessage && (
              <div
                data-testid="dragon-offer-status"
                role="status"
                className={`relative z-10 mt-2.5 rounded-xl border px-2.5 py-2 text-center text-[11px] font-bold leading-snug ${
                  statusMessage.tone === 'success'
                    ? 'border-[#34D399]/70 bg-[#0D2E25] text-[#A7F3D0]'
                    : statusMessage.tone === 'warn'
                    ? 'border-[#F59E0B]/70 bg-[#321C0A] text-[#FDE68A]'
                    : 'border-[#F5C95B]/55 bg-[#26140E] text-[#FFF3D1]'
                }`}
              >
                {statusMessage.text}
              </div>
            )}

            {/* Direct Purchase Actions */}
            <div className="relative z-10 mt-3 space-y-2">
              {/* Button 1: Existing Starter Pack Direct Purchase */}
              <button
                type="button"
                data-testid="dragon-offer-buy-starter-btn"
                disabled={billingBusy || dragonOwned}
                onClick={onBuyStarterPack ?? onOpenDragonDetails}
                className="w-full rounded-xl border-2 border-[#FFF3B0] bg-gradient-to-b from-[#FDE28A] via-[#EA580C] to-[#9A3412] px-3 py-2.5 text-center shadow-[0_6px_18px_rgba(249,115,22,0.45),inset_0_1px_0_rgba(255,255,255,0.65)] hover:brightness-105 active:scale-[0.98] transition cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
              >
                <div className="inline-flex items-center justify-center gap-1.5 font-display text-[14px] font-black tracking-wide text-[#FFF9EB] drop-shadow-[0_1px_2px_rgba(42,17,4,0.85)]">
                  <ShoppingBag className="w-4 h-4 text-[#FDE68A]" />
                  <span>{dragonOwned ? 'BAŞLANGIÇ PAKETİ SAHİPSİN' : 'EJDERHA PAKETİNİ AL'}</span>
                </div>
                {!dragonOwned && (
                  <div
                    data-testid="dragon-offer-starter-price"
                    className="mt-0.5 font-mono-num text-[12px] font-black text-[#FEF3C7]"
                  >
                    {billingBusy ? 'İşleniyor...' : displayPrice}
                  </div>
                )}
              </button>

              {/* Button 2: TÜM LEVELLERİ SATIN AL (Full Level 5 Evolution Pack) */}
              <button
                type="button"
                data-testid="dragon-offer-buy-all-levels-btn"
                disabled={billingBusy || isMaxDragon}
                onClick={onBuyAllLevels ?? onOpenDragonDetails}
                className="w-full rounded-xl border-2 border-[#FDE047] bg-gradient-to-b from-[#7E22CE] via-[#581C87] to-[#3B0764] px-3 py-2.5 text-center shadow-[0_6px_18px_rgba(126,34,206,0.42),inset_0_1px_0_rgba(255,244,189,0.45)] hover:brightness-110 active:scale-[0.98] transition cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
              >
                <div className="inline-flex items-center justify-center gap-1.5 font-display text-[14px] font-black tracking-wide text-[#FEF08A] drop-shadow-[0_1px_2px_rgba(15,4,30,0.9)]">
                  <Crown className="w-4 h-4 text-[#FDE047]" />
                  <span>{isMaxDragon ? 'TÜM LEVELLER AÇIK (SV.5)' : 'TÜM LEVELLERİ SATIN AL'}</span>
                </div>
                {!isMaxDragon && (
                  <div
                    data-testid="dragon-offer-all-levels-price"
                    className="mt-0.5 font-mono-num text-[12px] font-black text-[#F5D0FE]"
                  >
                    {billingBusy ? 'İşleniyor...' : fullEvolutionLevel5Price}
                  </div>
                )}
              </button>
            </div>

            {/* Footer Dismiss Action */}
            <div className="mt-2 flex items-center justify-center">
              <button
                type="button"
                data-testid="dragon-offer-later-btn"
                disabled={billingBusy}
                onClick={onClose}
                className="text-[11px] font-bold text-[#C8AD8B] hover:text-[#FFF3D1] cursor-pointer px-3 py-1 disabled:opacity-50"
              >
                Daha Sonra
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
