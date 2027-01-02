/**
 * Pure, zero-GC visual polish & combat-feel evaluators for Swamp Ghost.
 *
 * Strictly visual/audio presentation helpers:
 * - ZERO gameplay/damage/HP/economy/timing mutations.
 * - Strictly preserves Swamp Ghost's flat, matte, clean vector art identity.
 * - Fixed-capacity pools & scratch buffers to avoid per-frame garbage collection on mobile.
 */

export type FloatingTextCategory =
  | 'normal'
  | 'auto'
  | 'combo'
  | 'crit'
  | 'double_strike'
  | 'chain'
  | 'area'
  | 'boss_hit'
  | 'gold'
  | 'status';

export interface FloatingTextMotionSample {
  readonly scale: number;
  readonly alpha: number;
  readonly offsetY: number;
  readonly shakeX: number;
}

export interface OrganicGhostMotionSample {
  readonly breatheScaleX: number;
  readonly breatheScaleY: number;
  readonly microSwayX: number;
  readonly microBobY: number;
  readonly microTilt: number;
}

export interface HitSquashStretchSample {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly recoilLiftY: number;
}

export interface BossEntranceCueSample {
  readonly active: boolean;
  readonly progress: number;
  readonly ringAlpha: number;
  readonly ringRadiusScale: number;
  readonly settleScale: number;
}

export interface BossDefeatChoreographySample {
  readonly active: boolean;
  readonly progress: number;
  readonly shockwave1Progress: number;
  readonly shockwave2Progress: number;
  readonly shockwave3Progress: number;
  readonly crestAlpha: number;
  readonly crestRadiusScale: number;
}

export interface ManualTapImpactSlot {
  active: boolean;
  x: number;
  y: number;
  age: number;
  duration: number;
  scale: number;
  isCrit: boolean;
  isDoubleStrike: boolean;
  isBossHit: boolean;
  comboTier: number;
  angle: number;
}

export interface HpLagEntry {
  lagRatio: number;
  lastHp: number;
  holdTimer: number;
  hitFlash: number;
  lastSeenFrame: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Formats HP values cleanly with Turkish thousands grouping for 4+ digit numbers
 * (e.g. 27550 -> "27.550") while keeping smaller values exact ("10", "420").
 */
export function formatCompactHp(value: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  if (safe < 1000) return String(safe);
  const s = String(safe);
  let out = '';
  const len = s.length;
  for (let i = 0; i < len; i++) {
    if (i > 0 && (len - i) % 3 === 0) {
      out += '.';
    }
    out += s[i];
  }
  return out;
}

/**
 * Renderer-local smooth delayed damage-drain tracker for regular ghost and Boss HP bars.
 * Holds the previous HP ratio for a crisp 110ms beat on damage, then eases smoothly
 * down toward the live HP ratio so every hit visibly carves chunks out of the bar.
 * Auto-prunes despawned entities every frame to guarantee zero memory growth.
 */
export class HpBarLagTracker {
  private readonly entries = new Map<number, HpLagEntry>();
  private frameCounter = 0;

  public beginFrame(): void {
    this.frameCounter += 1;
  }

  public sample(
    entityId: number,
    liveHp: number,
    maxHp: number,
    dt: number
  ): { readonly liveRatio: number; readonly lagRatio: number; readonly hitFlash: number } {
    const safeMax = Math.max(1, maxHp);
    const liveRatio = clamp(liveHp / safeMax, 0, 1);
    const clampedDt = clamp(Number.isFinite(dt) ? dt : 0.016, 0, 0.1);

    let entry = this.entries.get(entityId);
    if (!entry) {
      entry = {
        lagRatio: liveRatio,
        lastHp: liveHp,
        holdTimer: 0,
        hitFlash: 0,
        lastSeenFrame: this.frameCounter,
      };
      this.entries.set(entityId, entry);
      return { liveRatio, lagRatio: liveRatio, hitFlash: 0 };
    }

    entry.lastSeenFrame = this.frameCounter;

    if (liveHp < entry.lastHp) {
      entry.holdTimer = 0.11;
      entry.hitFlash = 0.18;
      entry.lastHp = liveHp;
      if (entry.lagRatio < liveRatio) {
        entry.lagRatio = liveRatio;
      }
    } else if (liveHp > entry.lastHp) {
      entry.lastHp = liveHp;
      entry.lagRatio = liveRatio;
      entry.holdTimer = 0;
    }

    if (entry.hitFlash > 0) {
      entry.hitFlash = Math.max(0, entry.hitFlash - clampedDt);
    }

    if (entry.lagRatio > liveRatio) {
      if (entry.holdTimer > 0) {
        entry.holdTimer = Math.max(0, entry.holdTimer - clampedDt);
      } else {
        const diff = entry.lagRatio - liveRatio;
        const speed = Math.max(0.55, diff * 4.4);
        entry.lagRatio = Math.max(liveRatio, entry.lagRatio - speed * clampedDt);
      }
    } else {
      entry.lagRatio = liveRatio;
    }

    return {
      liveRatio,
      lagRatio: entry.lagRatio,
      hitFlash: entry.hitFlash,
    };
  }

  public pruneStale(): void {
    const cutoff = this.frameCounter - 2;
    for (const [id, entry] of this.entries) {
      if (entry.lastSeenFrame < cutoff) {
        this.entries.delete(id);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
  }

  public get size(): number {
    return this.entries.size;
  }
}

/**
 * Fixed-capacity zero-GC ring buffer for localized manual tap impact accents.
 * Visually separates direct player taps (crisp flat-vector slash/ring at tap point)
 * from Hero Auto-Attack arcane bolts and Helper Companion beams.
 */
export const MAX_MANUAL_TAP_IMPACTS = 12;

export class ManualTapImpactPool {
  public readonly slots: ManualTapImpactSlot[];
  private cursor = 0;

  constructor(capacity = MAX_MANUAL_TAP_IMPACTS) {
    this.slots = Array.from({ length: capacity }, () => ({
      active: false,
      x: 0,
      y: 0,
      age: 0,
      duration: 0.24,
      scale: 1,
      isCrit: false,
      isDoubleStrike: false,
      isBossHit: false,
      comboTier: 1,
      angle: 0,
    }));
  }

  public spawn(params: {
    readonly x: number;
    readonly y: number;
    readonly scale?: number;
    readonly isCrit?: boolean;
    readonly isDoubleStrike?: boolean;
    readonly isBossHit?: boolean;
    readonly comboTier?: number;
    readonly seedAngle?: number;
  }): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;
    const isCrit = Boolean(params.isCrit);
    const isDouble = Boolean(params.isDoubleStrike);
    const isBoss = Boolean(params.isBossHit);

    slot.active = true;
    slot.x = params.x;
    slot.y = params.y;
    slot.age = 0;
    slot.duration = isCrit && isDouble ? 0.34 : isCrit || isBoss ? 0.28 : 0.22;
    slot.scale = clamp(params.scale ?? 1, 0.7, 1.45);
    slot.isCrit = isCrit;
    slot.isDoubleStrike = isDouble;
    slot.isBossHit = isBoss;
    slot.comboTier = Math.max(1, Math.min(5, Math.floor(params.comboTier ?? 1)));
    slot.angle =
      params.seedAngle !== undefined
        ? params.seedAngle
        : ((this.cursor * 1.17 + (params.x + params.y) * 0.013) % (Math.PI * 2));
  }

  public step(dt: number): void {
    const clampedDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    if (clampedDt <= 0) return;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (!slot.active) continue;
      slot.age += clampedDt;
      if (slot.age >= slot.duration) {
        slot.active = false;
      }
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
    }
  }

  public get activeCount(): number {
    let count = 0;
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i].active) count += 1;
    }
    return count;
  }
}

export interface SpeciesMotionProfile {
  readonly freqMul: number;
  readonly breatheMul: number;
  readonly swayMul: number;
  readonly bobMul: number;
  readonly tiltMul: number;
}

/**
 * Returns subtle, silhouette-safe organic cadence multipliers tailored to each ghost species
 * so nimble, heavy, tall, fiery, royal, and Boss ghosts feel genuinely distinct in motion.
 */
export function computeSpeciesMotionProfile(kind?: string): SpeciesMotionProfile {
  switch (kind) {
    case 'small':
    case 'prankster':
      return { freqMul: 1.18, breatheMul: 0.96, swayMul: 1.12, bobMul: 1.15, tiltMul: 1.14 };
    case 'fat':
    case 'giant':
    case 'swamp_monster':
      return { freqMul: 0.78, breatheMul: 1.14, swayMul: 0.74, bobMul: 0.82, tiltMul: 0.72 };
    case 'tall':
    case 'scholar':
      return { freqMul: 0.88, breatheMul: 0.92, swayMul: 0.95, bobMul: 0.88, tiltMul: 1.16 };
    case 'fiery':
    case 'approacher':
    case 'angry_boss':
      return { freqMul: 1.15, breatheMul: 1.04, swayMul: 0.88, bobMul: 1.08, tiltMul: 0.96 };
    case 'wealthy':
    case 'rare':
      return { freqMul: 0.94, breatheMul: 1.02, swayMul: 0.86, bobMul: 1.12, tiltMul: 0.84 };
    case 'scary':
      return { freqMul: 1.08, breatheMul: 1.05, swayMul: 1.08, bobMul: 0.94, tiltMul: 1.06 };
    case 'poison_balloon':
      return { freqMul: 0.84, breatheMul: 1.18, swayMul: 0.92, bobMul: 1.16, tiltMul: 0.82 };
    default:
      return { freqMul: 1.0, breatheMul: 1.0, swayMul: 1.0, bobMul: 1.0, tiltMul: 1.0 };
  }
}

/**
 * Computes subtle, phase-desynchronized organic breathing, micro-sway, and lean so
 * multiple ghosts on screen feel genuinely alive instead of moving in mechanical lockstep.
 * Anchored around the waterline pivot with strictly bounded amplitudes to preserve silhouette & hitbox.
 */
export function computeOrganicGhostMotion(params: {
  readonly ghostId: number;
  readonly wobbleSeed: number;
  readonly nowSeconds: number;
  readonly scale: number;
  readonly kind?: string;
  readonly isBoss?: boolean;
  readonly isApproaching?: boolean;
  readonly emergeProgress?: number;
}): OrganicGhostMotionSample {
  const emerge = clamp(params.emergeProgress ?? 1, 0, 1);
  if (emerge <= 0.05) {
    return {
      breatheScaleX: 1,
      breatheScaleY: 1,
      microSwayX: 0,
      microBobY: 0,
      microTilt: 0,
    };
  }

  const sp = computeSpeciesMotionProfile(params.kind);
  // Per-ghost irrational frequency ratios prevent repetitive lockstep across neighbors
  const idPhase = (params.ghostId * 1.6180339) % (Math.PI * 2);
  const seed = params.wobbleSeed + idPhase;
  const freqScale = (0.86 + ((params.ghostId * 37) % 17) / 60) * sp.freqMul;
  const t = params.nowSeconds * freqScale;

  const strength = emerge * (params.isBoss ? 0.72 : 1.0);
  const breatheWave =
    Math.sin(t * 2.35 + seed) * 0.65 + Math.sin(t * 1.13 + seed * 1.7) * 0.35;
  const breatheAmp = Math.min(0.028, (params.isBoss ? 0.016 : 0.022) * sp.breatheMul) * strength;

  const swayWave =
    Math.sin(t * 1.75 + seed * 0.9) * 0.7 + Math.cos(t * 0.92 + seed * 2.1) * 0.3;
  const bobWave =
    Math.sin(t * 2.6 + seed * 1.3) * 0.65 + Math.sin(t * 1.45 + seed * 0.5) * 0.35;

  const s = clamp(params.scale, 0.55, 1.5);
  const swayPx = (params.isApproaching ? 2.1 : 2.8) * sp.swayMul * s * strength;
  const bobPx = (params.isBoss ? 1.8 : 2.3) * sp.bobMul * s * strength;
  const tiltMax = Math.min(0.038, (params.isBoss ? 0.018 : 0.032) * sp.tiltMul) * strength;

  return {
    breatheScaleX: 1 + breatheWave * breatheAmp,
    breatheScaleY: 1 - breatheWave * breatheAmp * 0.85,
    microSwayX: swayWave * swayPx,
    microBobY: bobWave * bobPx,
    microTilt: swayWave * tiltMax,
  };
}

/**
 * Evaluates a snappy, waterline-anchored squash-and-stretch recoil curve on hit.
 * Crit hits and Boss hits produce a stronger, weightier impact compression without
 * distorting face readability or moving the waterline anchor upward.
 */
export function computeHitSquashStretch(params: {
  readonly hitRecoilTimer: number;
  readonly hitFlash: number;
  readonly isBoss?: boolean;
  readonly bossRecoilTimer?: number;
  readonly scale?: number;
}): HitSquashStretchSample {
  const regularNorm = clamp(params.hitRecoilTimer / 0.22, 0, 1);
  const bossNorm = params.isBoss ? clamp((params.bossRecoilTimer ?? 0) / 0.24, 0, 1) : 0;
  const norm = Math.max(regularNorm, bossNorm);

  if (norm <= 0.01) {
    return { scaleX: 1, scaleY: 1, recoilLiftY: 0 };
  }

  // Initial sharp squash (norm 1 -> 0.55), then brief spring rebound (0.55 -> 0)
  const impactEnv = Math.sin(norm * Math.PI);
  const isHeavyHit = params.hitFlash > 0.145; // Crit hits set hitFlash = 0.18 vs normal 0.13
  const baseAmp = params.isBoss
    ? isHeavyHit
      ? 0.075
      : 0.052
    : isHeavyHit
    ? 0.105
    : 0.068;

  const squash = impactEnv * baseAmp;
  const s = clamp(params.scale ?? 1, 0.6, 1.5);
  // Subtle downward press at peak squash so the ghost feels firmly struck into the swamp
  const recoilLiftY = impactEnv * (params.isBoss ? 2.8 : 2.2) * s;

  return {
    scaleX: 1 + squash,
    scaleY: 1 - squash * 0.82,
    recoilLiftY,
  };
}

/**
 * Computes a short, non-blocking visual Boss entrance water-ripple & scale settle cue
 * as the Boss emerges from the distant swamp (strictly visual, zero gameplay delay).
 */
export function computeBossEntranceCue(
  emergeProgress: number,
  ageSeconds: number
): BossEntranceCueSample {
  const safeAge = Math.max(0, ageSeconds);
  const duration = 1.15;
  if (safeAge >= duration || emergeProgress < 0.05) {
    return {
      active: false,
      progress: 1,
      ringAlpha: 0,
      ringRadiusScale: 1,
      settleScale: 1,
    };
  }

  const p = clamp(safeAge / duration, 0, 1);
  const easeOut = 1 - (1 - p) * (1 - p);
  const ringAlpha = Math.sin(p * Math.PI) * 0.72;
  const ringRadiusScale = 0.78 + easeOut * 1.18;
  // Gentle 1.0 -> 1.045 -> 1.0 arrival presence crest
  const settleScale = 1 + Math.sin(p * Math.PI) * 0.045;

  return {
    active: true,
    progress: p,
    ringAlpha,
    ringRadiusScale,
    settleScale,
  };
}

/**
 * Evaluates staggered flat-matte shockwave rings and radial crest burst during the
 * existing 1.45s Boss defeat timer (strictly visual presentation, zero gameplay change).
 */
export function computeBossDefeatChoreography(
  bossDefeatTimer: number,
  totalDuration = 1.45
): BossDefeatChoreographySample {
  if (!Number.isFinite(bossDefeatTimer) || bossDefeatTimer <= 0 || totalDuration <= 0) {
    return {
      active: false,
      progress: 1,
      shockwave1Progress: 1,
      shockwave2Progress: 1,
      shockwave3Progress: 1,
      crestAlpha: 0,
      crestRadiusScale: 1,
    };
  }
  const p = clamp(1 - bossDefeatTimer / totalDuration, 0, 1);
  const s1 = clamp(p / 0.52, 0, 1);
  const s2 = clamp((p - 0.14) / 0.56, 0, 1);
  const s3 = clamp((p - 0.3) / 0.62, 0, 1);
  const crestAlpha = p < 0.78 ? Math.sin((p / 0.78) * Math.PI) * 0.92 : 0;
  const crestRadiusScale = 0.45 + (1 - (1 - p) * (1 - p)) * 1.45;
  return {
    active: true,
    progress: p,
    shockwave1Progress: s1,
    shockwave2Progress: s2,
    shockwave3Progress: s3,
    crestAlpha,
    crestRadiusScale,
  };
}

/**
 * Evaluates smooth pop-in, brief peak hold, and clean fade-out for floating damage numbers.
 */
export function computeFloatingTextMotion(
  life: number,
  maxLife: number,
  isCrit: boolean,
  isDoubleStrike: boolean
): FloatingTextMotionSample {
  const t = clamp(life / Math.max(0.05, maxLife), 0, 1);
  const popPeak = isCrit && isDoubleStrike ? 1.24 : isCrit ? 1.18 : isDoubleStrike ? 1.12 : 1.06;

  let scale: number;
  if (t < 0.14) {
    const p = t / 0.14;
    const ease = 1 - (1 - p) * (1 - p);
    scale = 0.62 + ease * (popPeak - 0.62);
  } else if (t < 0.3) {
    const p = (t - 0.14) / 0.16;
    scale = popPeak - p * (popPeak - 1.0);
  } else if (t > 0.76) {
    const p = (t - 0.76) / 0.24;
    scale = 1 - p * 0.16;
  } else {
    scale = 1;
  }

  const alpha = t > 0.68 ? clamp(1 - (t - 0.68) / 0.32, 0, 1) : 1;
  const shakeX =
    isCrit && t < 0.22 ? Math.sin(t * 90) * (1 - t / 0.22) * 3.2 : 0;
  // Gentle deceleration arc so numbers settle cleanly into readable positions
  const offsetY = -(1 - (1 - t) * (1 - t)) * (isCrit ? 14 : 9);

  return { scale, alpha, offsetY, shakeX };
}

/**
 * Deterministic fan-out placement resolver for simultaneous floating damage numbers.
 * Spreads rapid consecutive hits horizontally & slightly vertically across clean slots
 * instead of piling identical "-2" labels into a single unreadable column.
 */
export function resolveFloatingTextPlacement(params: {
  readonly desiredX: number;
  readonly desiredY: number;
  readonly width: number;
  readonly height: number;
  readonly minHudSafeY: number;
  readonly existing: ReadonlyArray<{
    readonly active: boolean;
    readonly x: number;
    readonly y: number;
    readonly life: number;
  }>;
  readonly slotIndex: number;
}): { readonly x: number; readonly y: number; readonly vx: number } {
  const safeMarginX = Math.min(68, params.width * 0.2);
  const maxSafeY = Math.max(params.minHudSafeY + 12, params.height - 44);
  const baseX = clamp(params.desiredX, safeMarginX, params.width - safeMarginX);
  const baseY = clamp(params.desiredY, params.minHudSafeY, maxSafeY);

  // Candidate fan offsets: alternating left/right arcs with gentle vertical stagger
  const candidates: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0],
    [-34, -14, -12],
    [34, -14, 12],
    [-54, 10, -18],
    [54, 10, 18],
    [0, -28, 0],
    [-26, 22, -9],
    [26, 22, 9],
  ];

  const startOrder = Math.abs(params.slotIndex) % 3;
  let bestX = baseX;
  let bestY = baseY;
  let bestVx = 0;
  let bestOverlapScore = Infinity;

  for (let idx = 0; idx < candidates.length; idx++) {
    const cIdx = idx === 0 && startOrder === 0 ? 0 : (idx + startOrder) % candidates.length;
    const [ox, oy, vx] = candidates[cIdx];
    const cx = clamp(baseX + ox, safeMarginX, params.width - safeMarginX);
    const cy = clamp(baseY + oy, params.minHudSafeY, maxSafeY);

    let overlapScore = 0;
    for (let i = 0; i < params.existing.length; i++) {
      const other = params.existing[i];
      if (!other.active || other.life > 0.42) continue;
      const dx = Math.abs(other.x - cx);
      const dy = Math.abs(other.y - cy);
      if (dx < 60 && dy < 24) {
        overlapScore += (60 - dx) + (24 - dy) * 2.5;
      }
    }

    if (overlapScore < 0.01) {
      return { x: cx, y: cy, vx };
    }
    if (overlapScore < bestOverlapScore) {
      bestOverlapScore = overlapScore;
      bestX = cx;
      bestY = cy;
      bestVx = vx;
    }
  }

  return { x: bestX, y: bestY, vx: bestVx };
}

/**
 * Classifies a floating popup into a clear visual hierarchy tier without breaking
 * any existing text labels or assertions.
 */
export function classifyFloatingText(
  text: string,
  isCrit?: boolean,
  isDoubleStrike?: boolean
): FloatingTextCategory {
  if (isCrit) return 'crit';
  if (isDoubleStrike || text.startsWith('ÇİFT')) return 'double_strike';
  if (text.startsWith('ZİNCİR')) return 'chain';
  if (text.startsWith('ALAN')) return 'area';
  if (text.includes('Altın') || text.startsWith('+')) return 'gold';
  if (text.startsWith('-')) return 'normal';
  return 'status';
}

/**
 * Pure per-channel cooldown gate preventing harsh audio stacking/clipping when
 * fast manual taps, Hero auto-attacks, secondary procs, and helpers trigger together.
 */
export class AudioCooldownGate {
  private readonly lastPlayedMs = new Map<string, number>();

  public tryAcquire(channel: string, nowMs: number, minIntervalMs: number): boolean {
    const prev = this.lastPlayedMs.get(channel);
    if (prev !== undefined && nowMs - prev < minIntervalMs) {
      return false;
    }
    this.lastPlayedMs.set(channel, nowMs);
    return true;
  }

  public reset(): void {
    this.lastPlayedMs.clear();
  }
}
