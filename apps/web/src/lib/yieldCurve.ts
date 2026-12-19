export interface AkhzaPoint {
  symbol: string;
  insCode: string;
  maturityDate: string;
  dte: number;
  price: number;
  priceSource: 'LAST' | 'CLOSE';
  ytmEarPct: number;
}

export interface YieldCurveResponse {
  status: 'LIVE' | 'OFFLINE' | 'EMPTY';
  updatedAt: string;
  benchmarkYtmPct: number | null;
  points: AkhzaPoint[];
  rawCandidates: number;
  error: string | null;
}

/**
 * Linearly interpolates Effective Annual Yield (%) for any option DTE
 * from live Akhza bills (clamps flat at short/long ends).
 */
export function interpolateAkhzaYtm(
  curve: YieldCurveResponse | null,
  dte: number,
  fallbackPct: number
): number {
  const pts = curve?.points;
  if (!pts || pts.length === 0) return fallbackPct;
  const sorted = [...pts].sort((a, b) => a.dte - b.dte);
  if (dte <= sorted[0].dte) return sorted[0].ytmEarPct;
  const last = sorted[sorted.length - 1];
  if (dte >= last.dte) return last.ytmEarPct;

  for (let i = 1; i < sorted.length; i++) {
    if (dte <= sorted[i].dte) {
      const a = sorted[i - 1];
      const b = sorted[i];
      const w = (dte - a.dte) / Math.max(b.dte - a.dte, 1);
      return Number((a.ytmEarPct + w * (b.ytmEarPct - a.ytmEarPct)).toFixed(2));
    }
  }
  return last.ytmEarPct;
}
