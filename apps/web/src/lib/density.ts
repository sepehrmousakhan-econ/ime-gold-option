import { black76Price, ExpiryTermPoint } from '@/lib/bsm';

export interface DensityPoint {
  strike: number;
  density: number;        // Normalized probability density f(K)
  probWeight: number;     // f(K) * dK (sums to 1)
  cdf: number;            // P(S_T <= K) in [0, 1]
  probAbove: number;      // P(S_T > K) in [0, 1]
  ivPct: number;
}

export interface RiskNeutralDensityResult {
  underlying: string;
  expirationDate: string;
  dte: number;
  spot: number;
  forward: number;
  points: DensityPoint[];
  mean: number;
  mode: number;
  stdDev: number;
  skewness: number;
  excessKurtosis: number;
  probAboveSpotPct: number;
  probUp10Pct: number;
  probDown10Pct: number;
  p10: number;
  p16: number;
  p50: number;
  p84: number;
  p90: number;
}

export interface GoldMacroDecomposition {
  xauUsd: number | null;
  usdIrr: number | null;
  coinSpot: number | null;
  goldBarSpot: number | null;
  coinIntrinsicIrr: number | null;
  coinBubbleIrr: number | null;
  coinBubblePct: number | null;
  impliedUsdInCoin: number | null;
  impliedUsdInBar: number | null;
  barUnitLabel: string;
}

const COIN_PURE_OZ = (8.133 * 0.9) / 31.1034768; // ~0.235334 troy oz
const BAR_01G_PURE_OZ = (0.1 * 0.995) / 31.1034768; // 0.1g 995-purity Gold Bar CD

function interpolateSmileIv(
  anchors: { k: number; iv: number }[],
  k: number
): number {
  if (anchors.length === 0) return 45;
  if (anchors.length === 1) return anchors[0].iv;
  if (k <= anchors[0].k) return anchors[0].iv;
  const last = anchors[anchors.length - 1];
  if (k >= last.k) return last.iv;

  for (let i = 1; i < anchors.length; i++) {
    if (k <= anchors[i].k) {
      const a = anchors[i - 1];
      const b = anchors[i];
      const w = (k - a.k) / Math.max(b.k - a.k, 1e-9);
      return a.iv + w * (b.iv - a.iv);
    }
  }
  return last.iv;
}

function percentileFromGrid(points: DensityPoint[], q: number): number {
  for (let i = 0; i < points.length; i++) {
    if (points[i].cdf >= q) {
      if (i === 0) return points[0].strike;
      const p0 = points[i - 1];
      const p1 = points[i];
      const span = Math.max(p1.cdf - p0.cdf, 1e-9);
      const frac = (q - p0.cdf) / span;
      return p0.strike + frac * (p1.strike - p0.strike);
    }
  }
  return points[points.length - 1]?.strike ?? 0;
}

export function probAboveTarget(points: DensityPoint[], target: number): number {
  if (points.length === 0) return 0;
  if (target <= points[0].strike) return 100;
  if (target >= points[points.length - 1].strike) return 0;
  for (let i = 1; i < points.length; i++) {
    if (target <= points[i].strike) {
      const p0 = points[i - 1];
      const p1 = points[i];
      const frac = (target - p0.strike) / Math.max(p1.strike - p0.strike, 1e-9);
      const cdf = p0.cdf + frac * (p1.cdf - p0.cdf);
      return Math.max(0, Math.min(100, (1 - cdf) * 100));
    }
  }
  return 0;
}

/**
 * Computes the Breeden-Litzenberger Risk-Neutral Probability Density
 * by interpolating the Volatility Smile across a dense grid and evaluating
 * e^(rT) * d^2C/dK^2 using Black-76.
 */
export function computeRiskNeutralDensity(
  slice: ExpiryTermPoint,
  akhzaEarPct: number
): RiskNeutralDensityResult | null {
  if (!slice || slice.forward <= 0 || slice.dte <= 0) return null;

  const rCont = Math.log(1 + akhzaEarPct / 100);
  const T = slice.dte / 365;
  const erT = Math.exp(rCont * T);

  // Build clean strike -> IV anchor pairs from the slice
  const anchors: { k: number; iv: number }[] = [];
  for (const pt of slice.points) {
    const vals = [pt.callIvPct, pt.putIvPct].filter(
      (v): v is number => v != null && v > 1 && v < 400
    );
    if (vals.length > 0) {
      const avgIv = vals.reduce((s, v) => s + v, 0) / vals.length;
      anchors.push({ k: pt.strike, iv: avgIv });
    }
  }
  anchors.sort((a, b) => a.k - b.k);

  const baseIv = slice.atmIvPct && slice.atmIvPct > 1 ? slice.atmIvPct : (anchors[0]?.iv ?? 45);
  const sigmaApprox = Math.min(2.5, Math.max(0.1, baseIv / 100));
  const stdMove = sigmaApprox * Math.sqrt(T);

  // Span ~3.2 standard deviations around Forward
  const minK = Math.max(slice.forward * 0.2, slice.forward * Math.exp(-3.0 * stdMove));
  const maxK = slice.forward * Math.exp(3.2 * stdMove);

  const N = 120;
  const dK = (maxK - minK) / N;
  if (dK <= 0) return null;

  const rawDensities: { strike: number; raw: number; ivPct: number }[] = [];

  for (let i = 0; i <= N; i++) {
    const K = minK + i * dK;
    const kMinus = Math.max(1e-3, K - dK);
    const kPlus = K + dK;

    const ivMinus = interpolateSmileIv(anchors, kMinus) / 100;
    const ivMid = interpolateSmileIv(anchors, K) / 100;
    const ivPlus = interpolateSmileIv(anchors, kPlus) / 100;

    const cMinus = black76Price('CALL', slice.forward, kMinus, T, rCont, ivMinus);
    const cMid = black76Price('CALL', slice.forward, K, T, rCont, ivMid);
    const cPlus = black76Price('CALL', slice.forward, kPlus, T, rCont, ivPlus);

    // Breeden-Litzenberger: f_Q(K) = e^(rT) * d^2C/dK^2
    const secondDeriv = (cPlus - 2 * cMid + cMinus) / (dK * dK);
    const density = Math.max(0, erT * secondDeriv);
    rawDensities.push({ strike: K, raw: density, ivPct: ivMid * 100 });
  }

  const totalMass = rawDensities.reduce((sum, p) => sum + p.raw * dK, 0);
  if (totalMass <= 1e-12) return null;

  let cum = 0;
  const points: DensityPoint[] = rawDensities.map((p) => {
    const normDensity = p.raw / totalMass;
    const weight = normDensity * dK;
    cum = Math.min(1, cum + weight);
    return {
      strike: p.strike,
      density: normDensity,
      probWeight: weight,
      cdf: cum,
      probAbove: Math.max(0, 1 - cum),
      ivPct: p.ivPct,
    };
  });

  // Moments: Mean, Mode, StdDev, Skewness, Excess Kurtosis
  const mean = points.reduce((s, p) => s + p.strike * p.probWeight, 0);
  const modePt = points.reduce((best, p) => (p.density > best.density ? p : best), points[0]);
  const variance = points.reduce((s, p) => s + Math.pow(p.strike - mean, 2) * p.probWeight, 0);
  const stdDev = Math.sqrt(Math.max(variance, 1e-9));

  const m3 = points.reduce((s, p) => s + Math.pow((p.strike - mean) / stdDev, 3) * p.probWeight, 0);
  const m4 = points.reduce((s, p) => s + Math.pow((p.strike - mean) / stdDev, 4) * p.probWeight, 0);

  return {
    underlying: slice.underlying,
    expirationDate: slice.expirationDate,
    dte: slice.dte,
    spot: slice.spot,
    forward: slice.forward,
    points,
    mean,
    mode: modePt.strike,
    stdDev,
    skewness: m3,
    excessKurtosis: m4 - 3,
    probAboveSpotPct: probAboveTarget(points, slice.spot),
    probUp10Pct: probAboveTarget(points, slice.spot * 1.1),
    probDown10Pct: 100 - probAboveTarget(points, slice.spot * 0.9),
    p10: percentileFromGrid(points, 0.1),
    p16: percentileFromGrid(points, 0.16),
    p50: percentileFromGrid(points, 0.5),
    p84: percentileFromGrid(points, 0.84),
    p90: percentileFromGrid(points, 0.9),
  };
}

export function computeGoldMacroDecomposition(
  spots: Record<string, number>,
  xauUsd: number | null,
  usdIrr: number | null
): GoldMacroDecomposition {
  const coinSpot = spots['GOLD_COIN'] ?? null;
  const goldBarSpot = spots['GOLD_BAR'] ?? null;

  let coinIntrinsicIrr: number | null = null;
  let coinBubbleIrr: number | null = null;
  let coinBubblePct: number | null = null;
  let impliedUsdInCoin: number | null = null;
  let impliedUsdInBar: number | null = null;
  let barUnitLabel = '0.1g CD';

  if (xauUsd && xauUsd > 0 && usdIrr && usdIrr > 0) {
    coinIntrinsicIrr = COIN_PURE_OZ * xauUsd * usdIrr;
    if (coinSpot && coinSpot > 0) {
      coinBubbleIrr = coinSpot - coinIntrinsicIrr;
      coinBubblePct = (coinBubbleIrr / coinIntrinsicIrr) * 100;
      impliedUsdInCoin = coinSpot / (COIN_PURE_OZ * xauUsd);
    }
    if (goldBarSpot && goldBarSpot > 0) {
      // Auto-detect whether IME Gold Bar CD quote is per 0.1g or per 1g
      const est01g = BAR_01G_PURE_OZ * xauUsd * usdIrr;
      const isOneGram = goldBarSpot > est01g * 5;
      barUnitLabel = isOneGram ? '1.0g CD' : '0.1g CD';
      const ozPerUnit = isOneGram ? BAR_01G_PURE_OZ * 10 : BAR_01G_PURE_OZ;
      impliedUsdInBar = goldBarSpot / (ozPerUnit * xauUsd);
    }
  }

  return {
    xauUsd,
    usdIrr,
    coinSpot,
    goldBarSpot,
    coinIntrinsicIrr,
    coinBubbleIrr,
    coinBubblePct,
    impliedUsdInCoin,
    impliedUsdInBar,
    barUnitLabel,
  };
}
