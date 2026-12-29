import {
  classifySpawnZoneFromNx,
  getZoneXRange,
  type RearSpawnZone,
} from './spawnZones';
import type { SpawnPoint } from './types';

export interface SwampSpawnBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  horizonY: number;
  responsiveBase: number;
  minSepX: number;
  minSepY: number;
}

/**
 * Global visual size scale factor applied uniformly across all ghost species,
 * approaching ghosts, and Bosses (~15% smaller visual footprint) while preserving
 * each species' exact widthScale/heightScale ratios and back-to-front perspective depth.
 */
export const GHOST_VISUAL_SCALE_MULTIPLIER = 0.85;

/**
 * Computes the normalized Y coordinate where the lower swamp surface begins.
 * Kept in the lower half of the viewport so ghosts emerge organically from beneath the water.
 */
export const DEPTH_SCALE_BACK = 0.60;
export const DEPTH_SCALE_MID = 0.875;
export const DEPTH_SCALE_FRONT = 1.15;

/**
 * Continuous depth-perspective scale multiplier:
 * - Back depth (depthT = 0.0): ~0.60x (distant, smaller inside upper swamp)
 * - Mid depth  (depthT = 0.5): ~0.875x (medium mid-swamp)
 * - Front depth (depthT = 1.0): ~1.15x (close, prominent foreground)
 */
export function computeDepthScale(depthT: number): number {
  const t = Math.max(0, Math.min(1, depthT));
  return DEPTH_SCALE_BACK + t * (DEPTH_SCALE_FRONT - DEPTH_SCALE_BACK);
}

export function getSwampHorizonRatio(width: number, height: number): number {
  const isPortrait = height > width * 1.05;
  return isPortrait ? 0.50 : 0.56;
}

/**
 * Computes the continuous full-swamp coordinate bounds across the entire bog surface
 * (no fixed slots or restricted zones — ghosts can emerge from anywhere in the swamp).
 */
export function getSwampSpawnBounds(
  width: number,
  height: number,
  ambient = false
): SwampSpawnBounds {
  const safeW = Math.max(320, width);
  const safeH = Math.max(300, height);
  const isPortrait = safeH > safeW * 1.05;
  const isShortLandscape = !isPortrait && safeH < 520;

  const minDim = Math.min(safeW, safeH);
  const rawResponsiveBase = isPortrait
    ? Math.max(0.72, Math.min(1.02, safeW / 410))
    : Math.max(0.52, Math.min(1.14, minDim / 780));
  const responsiveBase = rawResponsiveBase * GHOST_VISUAL_SCALE_MULTIPLIER;

  const horizonY = getSwampHorizonRatio(safeW, safeH) * safeH;
  // Keep full left, center, and right horizontal spawn reach while preventing edge clipping
  // and preserving clean right-edge clearance from the vertical 5-item strip on portrait mobile.
  const leftMarginX = isPortrait
    ? Math.min(safeW * 0.185, Math.max(58 * rawResponsiveBase + 4, safeW * 0.15))
    : Math.min(safeW * 0.17, Math.max(66 * rawResponsiveBase + 8, safeW * 0.075));
  const rightMarginX = isPortrait
    ? Math.min(safeW * 0.25, Math.max(78 * rawResponsiveBase + 8, safeW * 0.215))
    : Math.min(safeW * 0.19, Math.max(78 * rawResponsiveBase + 8, safeW * 0.09));
  const topOffset = ambient
    ? isPortrait
      ? 96
      : isShortLandscape
      ? Math.round(safeH * 0.14)
      : 82
    : isPortrait
    ? 34
    : isShortLandscape
    ? Math.round(Math.max(20, safeH * 0.06))
    : 40;
  const bottomOffset = isPortrait
    ? 38
    : isShortLandscape
    ? Math.round(Math.max(22, safeH * 0.065))
    : 42;

  const minX = leftMarginX;
  const maxX = Math.max(minX + 10, safeW - rightMarginX);
  const minY = Math.min(safeH - bottomOffset - 24, horizonY + topOffset);
  const maxY = Math.max(minY + 12, safeH - bottomOffset);

  // Anchor inter-ghost separation to raw viewport density so 15% smaller ghosts gain real breathing room
  // and spread cleanly across the swamp without crowding or overlapping neighboring sprites.
  const minSepX = isPortrait
    ? Math.max(78, 106 * rawResponsiveBase)
    : Math.max(78, 152 * rawResponsiveBase);
  const minSepY = isPortrait
    ? Math.max(74, 96 * rawResponsiveBase)
    : Math.max(50, 106 * rawResponsiveBase);

  return {
    minX,
    maxX,
    minY,
    maxY,
    horizonY,
    responsiveBase,
    minSepX,
    minSepY,
  };
}

function buildSpawnPointFromCoords(
  id: number,
  x: number,
  y: number,
  width: number,
  height: number,
  bounds: SwampSpawnBounds,
  decorSeed: number,
  spawnZone?: RearSpawnZone
): SpawnPoint {
  const depthT = Math.max(
    0,
    Math.min(1, (y - bounds.minY) / Math.max(1, bounds.maxY - bounds.minY))
  );
  // Authentic perspective depth scaling from distant back (0.60x) -> mid (0.875x) -> near foreground (1.15x)
  const depthScale = computeDepthScale(depthT);
  const scale = bounds.responsiveBase * depthScale;
  const row: 0 | 1 | 2 = depthT < 0.33 ? 0 : depthT < 0.67 ? 1 : 2;
  const nx = x / Math.max(1, width);

  return {
    id,
    nx,
    ny: y / Math.max(1, height),
    x,
    y,
    row,
    scale,
    poolRadiusX: Math.round(58 * scale),
    poolRadiusY: Math.round(18 * scale),
    decorSeed,
    spawnZone: spawnZone ?? classifySpawnZoneFromNx(nx),
  };
}

/**
 * Picks a truly random continuous coordinate anywhere across the entire swamp surface,
 * enforcing comfortable spatial separation from all active ghosts / closing surfaces
 * so simultaneous ghosts never crowd or overlap.
 */
export function pickRandomSwampPoint(
  width: number,
  height: number,
  id: number,
  existingPoints: readonly SpawnPoint[],
  rng: () => number = Math.random,
  options?: {
    ambient?: boolean;
    lastX?: number;
    lastY?: number;
    preferredZone?: RearSpawnZone;
    widthScale?: number;
  }
): SpawnPoint | null {
  const safeW = Math.max(320, width);
  const safeH = Math.max(300, height);
  const isPortrait = safeH > safeW * 1.05;
  const bounds = getSwampSpawnBounds(safeW, safeH, Boolean(options?.ambient));

  const lastX = options?.lastX ?? -1;
  const lastY = options?.lastY ?? -1;
  const hasLast = lastX >= 0 && lastY >= 0;
  const speciesWidthScale = options?.widthScale ?? 1.0;

  const sampleInHorizontalRange = (
    rangeMinX: number,
    rangeMaxX: number,
    attempts: number,
    fallbackMinClearance: number,
    zoneTag?: RearSpawnZone
  ): SpawnPoint | null => {
    let bestX = -1;
    let bestY = -1;
    let bestScore = -Infinity;
    let bestRawClearance = -1;

    for (let i = 0; i < attempts; i++) {
      const cy = bounds.minY + rng() * (bounds.maxY - bounds.minY);
      const depthT = Math.max(
        0,
        Math.min(1, (cy - bounds.minY) / Math.max(1, bounds.maxY - bounds.minY))
      );
      const liveScale = bounds.responsiveBase * computeDepthScale(depthT);
      const speciesMarginX =
        speciesWidthScale > 1.1
          ? Math.min(safeW * 0.40, (52 * speciesWidthScale + 8) * liveScale)
          : bounds.minX;
      const safeMinX = Math.max(bounds.minX, speciesMarginX);
      const wideRightReserve = speciesWidthScale > 1.1 ? (isPortrait ? 28 : 12) : 0;
      const safeMaxX =
        speciesWidthScale > 1.1
          ? Math.min(bounds.maxX, safeW - (speciesMarginX + wideRightReserve))
          : bounds.maxX;
      const effMinX = Math.min(safeMaxX, Math.max(safeMinX, rangeMinX));
      const effMaxX = Math.max(effMinX, Math.min(safeMaxX, rangeMaxX));
      const cx = effMinX + rng() * Math.max(1, effMaxX - effMinX);

      let minNormalizedClearance = Infinity;
      for (let j = 0; j < existingPoints.length; j++) {
        const other = existingPoints[j];
        const dxNorm = Math.abs(cx - other.x) / bounds.minSepX;
        const dyNorm = Math.abs(cy - other.y) / bounds.minSepY;
        // True 2D clearance across both horizontal (left/mid/right) and vertical (back/mid/front) depth
        const normDist = Math.hypot(dxNorm, dyNorm);
        if (normDist < minNormalizedClearance) {
          minNormalizedClearance = normDist;
        }
      }

      // Encourage spreading away from the very last emergence spot so spawns wander naturally across the bog
      let repeatPenalty = 0;
      if (hasLast && existingPoints.length < 4) {
        const lastDist = Math.hypot(
          (cx - lastX) / bounds.minSepX,
          (cy - lastY) / bounds.minSepY
        );
        if (lastDist < 0.85) {
          repeatPenalty = 0.45;
        }
      }

      const score = minNormalizedClearance - repeatPenalty;
      if (minNormalizedClearance >= 1.0 && repeatPenalty === 0) {
        return buildSpawnPointFromCoords(
          id,
          cx,
          cy,
          safeW,
          safeH,
          bounds,
          rng() * 10,
          zoneTag
        );
      }

      if (score > bestScore) {
        bestScore = score;
        bestRawClearance = minNormalizedClearance;
        bestX = cx;
        bestY = cy;
      }
    }

    if (bestX >= 0 && bestRawClearance >= fallbackMinClearance) {
      return buildSpawnPointFromCoords(
        id,
        bestX,
        bestY,
        safeW,
        safeH,
        bounds,
        rng() * 10,
        zoneTag
      );
    }

    return null;
  };

  if (options?.preferredZone) {
    const zoneRange = getZoneXRange(options.preferredZone, bounds.minX, bounds.maxX);
    const zonedPoint = sampleInHorizontalRange(
      zoneRange.min,
      zoneRange.max,
      36,
      0.78,
      options.preferredZone
    );
    if (zonedPoint) {
      return zonedPoint;
    }
    // Graceful full-swamp fallback only if preferred zone is temporarily packed on narrow screens
    return sampleInHorizontalRange(bounds.minX, bounds.maxX, 28, 0.72);
  }

  return sampleInHorizontalRange(bounds.minX, bounds.maxX, 44, 0.72);
}

/**
 * Remaps an active ephemeral SpawnPoint smoothly when the viewport resizes or rotates,
 * keeping its relative swamp position valid inside the updated swamp bounds.
 */
export function remapSwampPoint(
  point: SpawnPoint,
  width: number,
  height: number
): SpawnPoint {
  const safeW = Math.max(320, width);
  const safeH = Math.max(300, height);
  const bounds = getSwampSpawnBounds(safeW, safeH, false);

  const rawX = point.nx * safeW;
  const rawY = point.ny * safeH;
  const x = Math.max(bounds.minX, Math.min(bounds.maxX, rawX));
  const y = Math.max(bounds.minY, Math.min(bounds.maxY, rawY));

  return buildSpawnPointFromCoords(
    point.id,
    x,
    y,
    safeW,
    safeH,
    bounds,
    point.decorSeed,
    point.spawnZone
  );
}
