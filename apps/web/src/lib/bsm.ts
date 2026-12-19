import { OptionContractQuote } from '@/types/market';
import { computeMicrostructure } from '@/lib/microstructure';

export interface GreeksResult {
  ivPct: number | null;
  delta: number | null;
  gamma: number | null;
  vega1Pct: number | null;
  thetaDay: number | null;
  forward: number;
  forwardSource: 'IMPLIED' | 'SPOT_CARRY';
}

export interface SmilePoint {
  strike: number;
  moneyness: number;
  callIvPct: number | null;
  putIvPct: number | null;
  callDelta: number | null;
  putDelta: number | null;
  callSymbol?: string;
  putSymbol?: string;
  callSource?: 'LIQUID' | 'FALLBACK';
  putSource?: 'LIQUID' | 'FALLBACK';
}

export interface ExpiryTermPoint {
  underlying: string;
  expirationDate: string;
  dte: number;
  spot: number;
  forward: number;
  forwardSource: 'IMPLIED' | 'SPOT_CARRY';
  atmIvPct: number | null;
  skewPct: number | null;
  liquidStrikes: number;
  points: SmilePoint[];
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function black76Price(
  optionType: 'CALL' | 'PUT',
  F: number,
  K: number,
  T: number,
  r: number,
  sigma: number
): number {
  const df = Math.exp(-r * T);
  if (T <= 0 || sigma <= 0) {
    return optionType === 'CALL' ? df * Math.max(0, F - K) : df * Math.max(0, K - F);
  }
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;

  if (optionType === 'CALL') {
    return df * (F * normCdf(d1) - K * normCdf(d2));
  }
  return df * (K * normCdf(-d2) - F * normCdf(-d1));
}

export function solveImpliedVol(
  optionType: 'CALL' | 'PUT',
  marketPrice: number,
  F: number,
  K: number,
  T: number,
  r: number
): number | null {
  if (marketPrice <= 0 || F <= 0 || K <= 0 || T <= 0) return null;

  const df = Math.exp(-r * T);
  const intrinsic = optionType === 'CALL' ? df * Math.max(0, F - K) : df * Math.max(0, K - F);
  const upper = optionType === 'CALL' ? df * F : df * K;

  if (marketPrice <= intrinsic + 1e-6 || marketPrice >= upper - 1e-6) {
    return null;
  }

  let lo = 0.001;
  let hi = 5.0;

  const fLo = black76Price(optionType, F, K, T, r, lo) - marketPrice;
  const fHi = black76Price(optionType, F, K, T, r, hi) - marketPrice;
  if (fLo > 0 || fHi < 0) return null;

  const sqrtT = Math.sqrt(T);
  let sigma = 0.45;

  for (let i = 0; i < 60; i++) {
    const price = black76Price(optionType, F, K, T, r, sigma);
    const diff = price - marketPrice;

    if (Math.abs(diff) < 1e-5 * Math.max(1, marketPrice)) {
      return sigma;
    }

    if (diff > 0) hi = sigma;
    else lo = sigma;

    const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * sqrtT);
    const vega = df * F * normPdf(d1) * sqrtT;

    let nextSigma = vega > 1e-8 ? sigma - diff / vega : 0.5 * (lo + hi);
    if (nextSigma <= lo || nextSigma >= hi || !Number.isFinite(nextSigma)) {
      nextSigma = 0.5 * (lo + hi);
    }

    if (Math.abs(nextSigma - sigma) < 1e-6) {
      return nextSigma;
    }
    sigma = nextSigma;
  }

  return 0.5 * (lo + hi);
}

export function computeContractGreeks(
  optionType: 'CALL' | 'PUT',
  priceInput: number | null,
  spot: number | undefined,
  K: number,
  dte: number,
  akhzaEarPct: number,
  overrideForward?: number
): GreeksResult {
  const rCont = Math.log(1 + akhzaEarPct / 100);
  const T = dte / 365;
  const baseSpot = spot && spot > 0 ? spot : 0;
  const forward =
    overrideForward && overrideForward > 0
      ? overrideForward
      : baseSpot > 0
        ? baseSpot * Math.exp(rCont * Math.max(0, T))
        : 0;
  const forwardSource: 'IMPLIED' | 'SPOT_CARRY' =
    overrideForward && overrideForward > 0 ? 'IMPLIED' : 'SPOT_CARRY';

  if (!priceInput || priceInput <= 0 || forward <= 0 || K <= 0 || T <= 0) {
    return {
      ivPct: null,
      delta: null,
      gamma: null,
      vega1Pct: null,
      thetaDay: null,
      forward,
      forwardSource,
    };
  }

  const sigma = solveImpliedVol(optionType, priceInput, forward, K, T, rCont);
  if (sigma == null) {
    return {
      ivPct: null,
      delta: null,
      gamma: null,
      vega1Pct: null,
      thetaDay: null,
      forward,
      forwardSource,
    };
  }

  const df = Math.exp(-rCont * T);
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(forward / K) + 0.5 * sigma * sigma * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = normPdf(d1);

  const effectiveSpot = baseSpot > 0 ? baseSpot : forward * df;

  const delta = optionType === 'CALL' ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = pdfD1 / (effectiveSpot * sigma * sqrtT);
  const vega1Pct = (df * forward * pdfD1 * sqrtT) / 100;

  const commonTheta = -(effectiveSpot * pdfD1 * sigma) / (2 * sqrtT);
  const annualTheta =
    optionType === 'CALL'
      ? commonTheta - rCont * K * df * normCdf(d2)
      : commonTheta + rCont * K * df * normCdf(-d2);

  return {
    ivPct: sigma * 100,
    delta,
    gamma,
    vega1Pct,
    thetaDay: annualTheta / 365,
    forward,
    forwardSource,
  };
}

export function buildImpliedForwardMap(
  contracts: OptionContractQuote[],
  underlyingSpots: Record<string, number>,
  nowMs: number,
  maxSpreadPct: number,
  akhzaEarPct: number
): Record<string, number> {
  const rCont = Math.log(1 + akhzaEarPct / 100);
  const pairs = new Map<string, { call?: OptionContractQuote; put?: OptionContractQuote }>();

  for (const c of contracts) {
    const key = `${c.underlyingSymbol}|${c.expirationDate}|${c.strike}`;
    const entry = pairs.get(key) || {};
    if (c.optionType === 'CALL') entry.call = c;
    else entry.put = c;
    pairs.set(key, entry);
  }

  const grouped = new Map<string, { dist: number; fwd: number }[]>();

  for (const pair of pairs.values()) {
    const { call, put } = pair;
    if (!call || !put || call.dteCalendar <= 0 || call.strike <= 0) continue;
    const spot = underlyingSpots[call.underlyingSymbol];
    if (!spot || spot <= 0) continue;

    const cm = computeMicrostructure(call, nowMs, maxSpreadPct);
    const pm = computeMicrostructure(put, nowMs, maxSpreadPct);
    if (
      cm.liquidityStatus !== 'LIQUID' ||
      pm.liquidityStatus !== 'LIQUID' ||
      cm.microprice == null ||
      pm.microprice == null
    ) {
      continue;
    }

    const T = call.dteCalendar / 365;
    const fwd = call.strike + (cm.microprice - pm.microprice) * Math.exp(rCont * T);
    if (fwd <= 0) continue;

    const expKey = `${call.underlyingSymbol}|${call.expirationDate}`;
    const arr = grouped.get(expKey) || [];
    arr.push({ dist: Math.abs(call.strike - spot), fwd });
    grouped.set(expKey, arr);
  }

  const result: Record<string, number> = {};
  for (const [expKey, list] of grouped.entries()) {
    list.sort((a, b) => a.dist - b.dist);
    const top = list.slice(0, 3).map((x) => x.fwd).sort((a, b) => a - b);
    result[expKey] = top[Math.floor(top.length / 2)];
  }
  return result;
}

function pickVolPrice(
  contract: OptionContractQuote,
  nowMs: number,
  maxSpreadPct: number,
  allowFallback: boolean
): { price: number; source: 'LIQUID' | 'FALLBACK' } | null {
  const m = computeMicrostructure(contract, nowMs, maxSpreadPct);
  if (m.liquidityStatus === 'LIQUID' && m.microprice != null && m.microprice > 0) {
    return { price: m.microprice, source: 'LIQUID' };
  }
  if (!allowFallback) return null;
  if (m.microprice != null && m.microprice > 0) {
    return { price: m.microprice, source: 'FALLBACK' };
  }
  if (contract.lastPrice != null && contract.lastPrice > 0) {
    return { price: contract.lastPrice, source: 'FALLBACK' };
  }
  const oneSide = contract.bids[0]?.price || contract.asks[0]?.price || 0;
  if (oneSide > 0) {
    return { price: oneSide, source: 'FALLBACK' };
  }
  return null;
}

export function buildVolatilitySurface(
  contracts: OptionContractQuote[],
  underlyingSpots: Record<string, number>,
  nowMs: number,
  maxSpreadPct: number,
  akhzaEarPct: number,
  allowFallback = false
): ExpiryTermPoint[] {
  const rCont = Math.log(1 + akhzaEarPct / 100);
  const fwdMap = buildImpliedForwardMap(
    contracts,
    underlyingSpots,
    nowMs,
    maxSpreadPct,
    akhzaEarPct
  );

  const byExpiry = new Map<
    string,
    {
      underlying: string;
      expirationDate: string;
      dte: number;
      strikes: Map<number, { call?: OptionContractQuote; put?: OptionContractQuote }>;
    }
  >();

  for (const c of contracts) {
    if (c.dteCalendar <= 0 || c.strike <= 0) continue;
    const expKey = `${c.underlyingSymbol}|${c.expirationDate}`;
    let group = byExpiry.get(expKey);
    if (!group) {
      group = {
        underlying: c.underlyingSymbol,
        expirationDate: c.expirationDate,
        dte: c.dteCalendar,
        strikes: new Map(),
      };
      byExpiry.set(expKey, group);
    }
    const sEntry = group.strikes.get(c.strike) || {};
    if (c.optionType === 'CALL') sEntry.call = c;
    else sEntry.put = c;
    group.strikes.set(c.strike, sEntry);
  }

  const termPoints: ExpiryTermPoint[] = [];

  for (const [expKey, group] of byExpiry.entries()) {
    let spot = underlyingSpots[group.underlying] ?? 0;
    if (spot <= 0) {
      const ks = Array.from(group.strikes.keys()).sort((a, b) => a - b);
      spot = ks.length > 0 ? ks[Math.floor(ks.length / 2)] : 0;
    }
    if (spot <= 0) continue;

    const T = group.dte / 365;
    const impliedFwd = fwdMap[expKey];
    const forward = impliedFwd && impliedFwd > 0 ? impliedFwd : spot * Math.exp(rCont * T);
    const forwardSource: 'IMPLIED' | 'SPOT_CARRY' =
      impliedFwd && impliedFwd > 0 ? 'IMPLIED' : 'SPOT_CARRY';

    const points: SmilePoint[] = [];

    for (const [strike, pair] of Array.from(group.strikes.entries()).sort((a, b) => a[0] - b[0])) {
      let callIvPct: number | null = null;
      let callDelta: number | null = null;
      let callSource: 'LIQUID' | 'FALLBACK' | undefined;
      let putIvPct: number | null = null;
      let putDelta: number | null = null;
      let putSource: 'LIQUID' | 'FALLBACK' | undefined;

      if (pair.call) {
        const picked = pickVolPrice(pair.call, nowMs, maxSpreadPct, allowFallback);
        if (picked) {
          const g = computeContractGreeks(
            'CALL',
            picked.price,
            spot,
            strike,
            group.dte,
            akhzaEarPct,
            impliedFwd
          );
          if (g.ivPct != null) {
            callIvPct = g.ivPct;
            callDelta = g.delta;
            callSource = picked.source;
          }
        }
      }

      if (pair.put) {
        const picked = pickVolPrice(pair.put, nowMs, maxSpreadPct, allowFallback);
        if (picked) {
          const g = computeContractGreeks(
            'PUT',
            picked.price,
            spot,
            strike,
            group.dte,
            akhzaEarPct,
            impliedFwd
          );
          if (g.ivPct != null) {
            putIvPct = g.ivPct;
            putDelta = g.delta;
            putSource = picked.source;
          }
        }
      }

      if (callIvPct != null || putIvPct != null) {
        points.push({
          strike,
          moneyness: strike / forward,
          callIvPct,
          putIvPct,
          callDelta,
          putDelta,
          callSymbol: pair.call?.symbol,
          putSymbol: pair.put?.symbol,
          callSource,
          putSource,
        });
      }
    }

    if (points.length === 0) continue;

    const atmPoint = [...points].sort(
      (a, b) => Math.abs(a.moneyness - 1) - Math.abs(b.moneyness - 1)
    )[0];
    const atmCandidates = [atmPoint.callIvPct, atmPoint.putIvPct].filter(
      (v): v is number => v != null
    );
    const atmIvPct =
      atmCandidates.length > 0
        ? atmCandidates.reduce((s, v) => s + v, 0) / atmCandidates.length
        : null;

    const otmCalls = points
      .filter((p) => p.moneyness >= 1.05 && p.callIvPct != null)
      .sort((a, b) => Math.abs(a.moneyness - 1.15) - Math.abs(b.moneyness - 1.15));
    const skewPct =
      atmIvPct != null && otmCalls.length > 0 && otmCalls[0].callIvPct != null
        ? otmCalls[0].callIvPct - atmIvPct
        : null;

    termPoints.push({
      underlying: group.underlying,
      expirationDate: group.expirationDate,
      dte: group.dte,
      spot,
      forward,
      forwardSource,
      atmIvPct,
      skewPct,
      liquidStrikes: points.length,
      points,
    });
  }

  return termPoints.sort(
    (a, b) => a.underlying.localeCompare(b.underlying) || a.dte - b.dte
  );
}
