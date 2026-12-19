import { OptionContractQuote } from '@/types/market';
import { computeMicrostructure } from '@/lib/microstructure';

export interface ParityParams {
  akhzaEarPct: number;
  optionFeePct: number;
  spotFeePct: number;
  maxSpreadPct: number;
  strictLiquidOnly?: boolean;
}

export interface ParityOpportunity {
  id: string;
  underlying: string;
  expirationDate: string;
  dte: number;
  strike: number;
  spot: number;
  call: OptionContractQuote;
  put: OptionContractQuote;
  callBid: number;
  callAsk: number;
  putBid: number;
  putAsk: number;
  quoteMode: 'LIVE' | 'INDICATIVE';
  impliedForward: number;
  impliedRateEarPct: number | null;
  convCost: number;
  convYieldEarPct: number | null;
  convYieldContPct: number | null;
  convSpreadBps: number | null;
  revCashFreed: number;
  revImpliedBorrowEarPct: number | null;
  revBonusAtExpiryIrr: number;
  signal: 'CONVERSION_ARB' | 'SYNTHETIC_UPGRADE' | 'BOUND_VIOLATION' | 'FAIR';
}

function getBestPrices(c: OptionContractQuote): {
  bid: number;
  ask: number;
  mid: number;
  isTwoSided: boolean;
} {
  const b = c.bids[0]?.price ?? 0;
  const a = c.asks[0]?.price ?? 0;
  if (b > 0 && a > 0) {
    return { bid: b, ask: a, mid: 0.5 * (b + a), isTwoSided: true };
  }
  const fallback = b > 0 ? b : a > 0 ? a : (c.lastPrice ?? 0);
  return { bid: fallback, ask: fallback, mid: fallback, isTwoSided: false };
}

export function scanPutCallParity(
  contracts: OptionContractQuote[],
  underlyingSpots: Record<string, number>,
  nowMs: number,
  params: ParityParams
): ParityOpportunity[] {
  const { akhzaEarPct, optionFeePct, spotFeePct, maxSpreadPct, strictLiquidOnly = false } = params;
  const fOpt = optionFeePct / 100;
  const fSpot = spotFeePct / 100;
  const rCont = Math.log(1 + akhzaEarPct / 100);

  const pairs = new Map<string, { call?: OptionContractQuote; put?: OptionContractQuote }>();
  const strikesByUa = new Map<string, number[]>();

  for (const c of contracts) {
    if (c.strike > 0) {
      const arr = strikesByUa.get(c.underlyingSymbol) || [];
      arr.push(c.strike);
      strikesByUa.set(c.underlyingSymbol, arr);
    }
    const key = `${c.underlyingSymbol}|${c.expirationDate}|${c.strike}`;
    const entry = pairs.get(key) || {};
    if (c.optionType === 'CALL') entry.call = c;
    else entry.put = c;
    pairs.set(key, entry);
  }

  const results: ParityOpportunity[] = [];

  for (const [key, pair] of pairs.entries()) {
    const { call, put } = pair;
    if (!call || !put || call.strike <= 0) continue;

    const dte = Math.max(call.dteCalendar, put.dteCalendar, 1);
    const T = dte / 365;

    let spot = underlyingSpots[call.underlyingSymbol] ?? 0;
    if (spot <= 0) {
      const sList = (strikesByUa.get(call.underlyingSymbol) || []).sort((a, b) => a - b);
      spot = sList.length > 0 ? sList[Math.floor(sList.length / 2)] : call.strike;
    }

    const cm = computeMicrostructure(call, nowMs, maxSpreadPct);
    const pm = computeMicrostructure(put, nowMs, maxSpreadPct);
    const isStrictLiquid = cm.liquidityStatus === 'LIQUID' && pm.liquidityStatus === 'LIQUID';

    if (strictLiquidOnly && !isStrictLiquid) continue;

    const cp = getBestPrices(call);
    const pp = getBestPrices(put);
    if (cp.mid <= 0 || pp.mid <= 0) continue;

    const callMid = cm.microprice ?? cp.mid;
    const putMid = pm.microprice ?? pp.mid;
    const quoteMode: 'LIVE' | 'INDICATIVE' = isStrictLiquid ? 'LIVE' : 'INDICATIVE';

    const impliedForward = call.strike + (callMid - putMid) * Math.exp(rCont * T);
    const impliedRateEarPct =
      impliedForward > 0 && spot > 0
        ? (Math.pow(impliedForward / spot, 1 / T) - 1) * 100
        : null;

    // Conversion: Buy Spot + Sell Call (at Bid) + Buy Put (at Ask)
    const convCost =
      spot * (1 + fSpot) - cp.bid * (1 - fOpt) + pp.ask * (1 + fOpt);

    let convYieldEarPct: number | null = null;
    let convYieldContPct: number | null = null;
    let convSpreadBps: number | null = null;

    if (convCost > 0) {
      const ratio = call.strike / convCost;
      if (ratio > 0) {
        convYieldEarPct = (Math.pow(ratio, 1 / T) - 1) * 100;
        convYieldContPct = (Math.log(ratio) / T) * 100;
        convSpreadBps = (convYieldEarPct - akhzaEarPct) * 100;
      }
    }

    // Synthetic Upgrade: Sell Spot + Buy Call (at Ask) + Sell Put (at Bid)
    const revCashFreed =
      spot * (1 - fSpot) - cp.ask * (1 + fOpt) + pp.bid * (1 - fOpt);
    const revImpliedBorrowEarPct =
      revCashFreed > 0
        ? (Math.pow(call.strike / revCashFreed, 1 / T) - 1) * 100
        : null;
    const revBonusAtExpiryIrr =
      revCashFreed * Math.pow(1 + akhzaEarPct / 100, T) - call.strike;

    let signal: ParityOpportunity['signal'] = 'FAIR';
    if (convCost <= 0 || impliedForward <= 0) {
      signal = 'BOUND_VIOLATION';
    } else if (convSpreadBps != null && convSpreadBps > 50) {
      signal = 'CONVERSION_ARB';
    } else if (revBonusAtExpiryIrr > 0) {
      signal = 'SYNTHETIC_UPGRADE';
    }

    results.push({
      id: key,
      underlying: call.underlyingSymbol,
      expirationDate: call.expirationDate,
      dte,
      strike: call.strike,
      spot,
      call,
      put,
      callBid: cp.bid,
      callAsk: cp.ask,
      putBid: pp.bid,
      putAsk: pp.ask,
      quoteMode,
      impliedForward,
      impliedRateEarPct,
      convCost,
      convYieldEarPct,
      convYieldContPct,
      convSpreadBps,
      revCashFreed,
      revImpliedBorrowEarPct,
      revBonusAtExpiryIrr,
      signal,
    });
  }

  return results.sort((a, b) => {
    if (a.quoteMode !== b.quoteMode) return a.quoteMode === 'LIVE' ? -1 : 1;
    return (b.convSpreadBps ?? -99999) - (a.convSpreadBps ?? -99999);
  });
}
