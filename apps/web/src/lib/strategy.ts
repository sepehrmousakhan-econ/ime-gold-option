import { OptionContractQuote } from '@/types/market';
import { black76Price, computeContractGreeks } from '@/lib/bsm';

export type LegSide = 'BUY' | 'SELL';

export interface StrategyLeg {
  id: string;
  kind: 'OPTION' | 'SPOT';
  side: LegSide;
  quantity: number;
  entryPrice: number;
  contractSize: number;
  symbol: string;
  optionType?: 'CALL' | 'PUT';
  strike?: number;
  dte?: number;
  ivPct?: number;
}

export interface PayoffCurvePoint {
  spot: number;
  pctMove: number;
  expiryPnl: number;
  t0Pnl: number;
}

export interface StrategyEvaluation {
  points: PayoffCurvePoint[];
  netCashFlow: number; // Negative = Net Debit (cost), Positive = Net Credit
  totalFees: number;
  maxProfit: number;
  maxLoss: number;
  unboundedUpside: boolean;
  unboundedDownside: boolean;
  breakevens: number[];
  estimatedMarginIrr: number;
  capitalAtRiskIrr: number;
  netDelta: number;
  netGamma: number;
  netVega1Pct: number;
  netThetaDay: number;
}

export type PresetId =
  | 'COVERED_CALL'
  | 'BULL_CALL'
  | 'BEAR_PUT'
  | 'PROTECTIVE_PUT'
  | 'LONG_STRADDLE';

export function getLegQuotePrice(c: OptionContractQuote, side: LegSide): number {
  if (side === 'BUY') {
    return c.asks[0]?.price || c.lastPrice || c.bids[0]?.price || 0;
  }
  return c.bids[0]?.price || c.lastPrice || c.asks[0]?.price || 0;
}

export function buildPresetLegs(
  preset: PresetId,
  underlying: string,
  spot: number,
  contracts: OptionContractQuote[],
  akhzaEarPct: number
): StrategyLeg[] {
  const calls = contracts
    .filter((c) => c.optionType === 'CALL' && c.strike > 0)
    .sort((a, b) => a.strike - b.strike);
  const puts = contracts
    .filter((c) => c.optionType === 'PUT' && c.strike > 0)
    .sort((a, b) => a.strike - b.strike);

  const refMultiplier = calls[0]?.contractSize || puts[0]?.contractSize || 1000;

  const nearestTo = (list: OptionContractQuote[], target: number) => {
    if (list.length === 0) return null;
    return [...list].sort(
      (a, b) => Math.abs(a.strike - target) - Math.abs(b.strike - target)
    )[0];
  };

  const toOptionLeg = (c: OptionContractQuote, side: LegSide, idx: number): StrategyLeg => {
    const entryPrice = getLegQuotePrice(c, side);
    const g = computeContractGreeks(
      c.optionType,
      entryPrice,
      spot,
      c.strike,
      Math.max(c.dteCalendar, 1),
      akhzaEarPct
    );
    return {
      id: `${c.symbol}-${side}-${idx}-${Date.now()}`,
      kind: 'OPTION',
      side,
      quantity: 1,
      entryPrice,
      contractSize: c.contractSize || 1000,
      symbol: c.symbol,
      optionType: c.optionType,
      strike: c.strike,
      dte: Math.max(c.dteCalendar, 1),
      ivPct: g.ivPct ?? 45,
    };
  };

  const toSpotLeg = (side: LegSide): StrategyLeg => ({
    id: `SPOT-${underlying}-${Date.now()}`,
    kind: 'SPOT',
    side,
    quantity: 1,
    entryPrice: spot,
    contractSize: refMultiplier,
    symbol: `${underlying} SPOT`,
  });

  if (preset === 'COVERED_CALL') {
    const otmCall = nearestTo(calls, spot * 1.08) || calls[calls.length - 1];
    const legs: StrategyLeg[] = [toSpotLeg('BUY')];
    if (otmCall) legs.push(toOptionLeg(otmCall, 'SELL', 1));
    return legs;
  }

  if (preset === 'BULL_CALL') {
    const atmCall = nearestTo(calls, spot);
    const higherCalls = atmCall ? calls.filter((c) => c.strike > atmCall.strike) : [];
    const otmCall = nearestTo(higherCalls, spot * 1.1) || higherCalls[0];
    const legs: StrategyLeg[] = [];
    if (atmCall) legs.push(toOptionLeg(atmCall, 'BUY', 1));
    if (otmCall) legs.push(toOptionLeg(otmCall, 'SELL', 2));
    return legs;
  }

  if (preset === 'BEAR_PUT') {
    const atmPut = nearestTo(puts, spot);
    const lowerPuts = atmPut ? puts.filter((p) => p.strike < atmPut.strike) : [];
    const otmPut = nearestTo(lowerPuts, spot * 0.9) || lowerPuts[lowerPuts.length - 1];
    const legs: StrategyLeg[] = [];
    if (atmPut) legs.push(toOptionLeg(atmPut, 'BUY', 1));
    if (otmPut) legs.push(toOptionLeg(otmPut, 'SELL', 2));
    return legs;
  }

  if (preset === 'PROTECTIVE_PUT') {
    const otmPut = nearestTo(puts, spot * 0.95) || puts[0];
    const legs: StrategyLeg[] = [toSpotLeg('BUY')];
    if (otmPut) legs.push(toOptionLeg(otmPut, 'BUY', 1));
    return legs;
  }

  // LONG_STRADDLE
  const atmCall = nearestTo(calls, spot);
  const atmPut = nearestTo(puts, atmCall?.strike ?? spot);
  const legs: StrategyLeg[] = [];
  if (atmCall) legs.push(toOptionLeg(atmCall, 'BUY', 1));
  if (atmPut) legs.push(toOptionLeg(atmPut, 'BUY', 2));
  return legs;
}

export function evaluateStrategy(
  legs: StrategyLeg[],
  spot: number,
  akhzaEarPct: number,
  optionFeePct: number,
  spotFeePct: number,
  marginAlphaPct = 20,
  ivShockPct = 0
): StrategyEvaluation {
  if (legs.length === 0 || spot <= 0) {
    return {
      points: [],
      netCashFlow: 0,
      totalFees: 0,
      maxProfit: 0,
      maxLoss: 0,
      unboundedUpside: false,
      unboundedDownside: false,
      breakevens: [],
      estimatedMarginIrr: 0,
      capitalAtRiskIrr: 0,
      netDelta: 0,
      netGamma: 0,
      netVega1Pct: 0,
      netThetaDay: 0,
    };
  }

  const rCont = Math.log(1 + akhzaEarPct / 100);
  const fOpt = optionFeePct / 100;
  const fSpot = spotFeePct / 100;
  const alpha = marginAlphaPct / 100;
  const beta = 0.1;

  let netCashFlow = 0;
  let totalFees = 0;

  let netDelta = 0;
  let netGamma = 0;
  let netVega1Pct = 0;
  let netThetaDay = 0;

  // Track spot coverage for Covered Call margin offset
  let longSpotUnits = 0;
  for (const leg of legs) {
    if (leg.kind === 'SPOT' && leg.side === 'BUY') {
      longSpotUnits += leg.quantity * leg.contractSize;
    }
  }

  let estimatedMarginIrr = 0;
  let longPremiumCost = 0;
  let netUpsideSlope = 0;
  let netDownsideSlope = 0;

  for (const leg of legs) {
    const sign = leg.side === 'BUY' ? 1 : -1;
    const units = leg.quantity * leg.contractSize;
    const grossVal = leg.entryPrice * units;
    const fee = grossVal * (leg.kind === 'SPOT' ? fSpot : fOpt);

    totalFees += fee;
    netCashFlow += -sign * grossVal - fee;

    if (leg.kind === 'SPOT') {
      netDelta += sign * units;
      netUpsideSlope += sign * units;
      netDownsideSlope += sign * units;
      if (leg.side === 'BUY') {
        longPremiumCost += grossVal + fee;
      } else {
        estimatedMarginIrr += grossVal * (1 + alpha);
      }
      continue;
    }

    const K = leg.strike ?? spot;
    const dte = Math.max(leg.dte ?? 1, 1);
    const optType = leg.optionType ?? 'CALL';

    if (optType === 'CALL') netUpsideSlope += sign * units;
    else netDownsideSlope -= sign * units;

    if (leg.side === 'BUY') {
      longPremiumCost += grossVal + fee;
    } else {
      // Short option IME margin (Vajh-e Tazmin)
      let uncoveredUnits = units;
      if (optType === 'CALL' && longSpotUnits > 0) {
        const covered = Math.min(longSpotUnits, uncoveredUnits);
        longSpotUnits -= covered;
        uncoveredUnits -= covered;
      }
      if (uncoveredUnits > 0) {
        const otm = optType === 'CALL' ? Math.max(0, K - spot) : Math.max(0, spot - K);
        const perUnitMargin = leg.entryPrice + Math.max(alpha * spot - otm, beta * K);
        estimatedMarginIrr += perUnitMargin * uncoveredUnits;
      }
    }

    // Greeks at current Spot
    const g = computeContractGreeks(
      optType,
      leg.entryPrice,
      spot,
      K,
      dte,
      akhzaEarPct
    );
    if (g.delta != null) netDelta += sign * g.delta * units;
    if (g.gamma != null) netGamma += sign * g.gamma * units;
    if (g.vega1Pct != null) netVega1Pct += sign * g.vega1Pct * units;
    if (g.thetaDay != null) netThetaDay += sign * g.thetaDay * units;
  }

  // Build Spot Price Grid covering all strikes and +-35% around current Spot
  const strikes = legs.map((l) => l.strike).filter((k): k is number => k != null && k > 0);
  const minK = strikes.length > 0 ? Math.min(...strikes, spot) : spot;
  const maxK = strikes.length > 0 ? Math.max(...strikes, spot) : spot;
  const minSpot = Math.max(1, Math.min(spot * 0.65, minK * 0.8));
  const maxSpot = Math.max(spot * 1.45, maxK * 1.2);

  const steps = 80;
  const points: PayoffCurvePoint[] = [];

  for (let i = 0; i <= steps; i++) {
    const sVal = minSpot + ((maxSpot - minSpot) * i) / steps;
    let expiryVal = 0;
    let t0Val = 0;

    for (const leg of legs) {
      const sign = leg.side === 'BUY' ? 1 : -1;
      const units = leg.quantity * leg.contractSize;

      if (leg.kind === 'SPOT') {
        expiryVal += sign * sVal * units;
        t0Val += sign * sVal * units;
      } else {
        const K = leg.strike ?? spot;
        const optType = leg.optionType ?? 'CALL';
        const dte = Math.max(leg.dte ?? 1, 1);
        const T = dte / 365;
        const intrinsic = optType === 'CALL' ? Math.max(0, sVal - K) : Math.max(0, K - sVal);
        expiryVal += sign * intrinsic * units;

        const sigma = Math.max(0.05, ((leg.ivPct ?? 45) + ivShockPct) / 100);
        const fwdAtS = sVal * Math.exp(rCont * T);
        const theo = black76Price(optType, fwdAtS, K, T, rCont, sigma);
        t0Val += sign * theo * units;
      }
    }

    points.push({
      spot: sVal,
      pctMove: ((sVal - spot) / spot) * 100,
      expiryPnl: expiryVal + netCashFlow,
      t0Pnl: t0Val + netCashFlow,
    });
  }

  const expiryPnls = points.map((p) => p.expiryPnl);
  const maxProfit = Math.max(...expiryPnls);
  const maxLoss = Math.min(...expiryPnls);

  // Detect Breakeven Spot Price(s) via zero crossings
  const breakevens: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const y0 = points[i - 1].expiryPnl;
    const y1 = points[i].expiryPnl;
    if ((y0 <= 0 && y1 > 0) || (y0 >= 0 && y1 < 0)) {
      const ratio = Math.abs(y0) / (Math.abs(y0) + Math.abs(y1));
      const be = points[i - 1].spot + ratio * (points[i].spot - points[i - 1].spot);
      breakevens.push(be);
    }
  }

  return {
    points,
    netCashFlow,
    totalFees,
    maxProfit,
    maxLoss,
    unboundedUpside: netUpsideSlope > 0,
    unboundedDownside: netDownsideSlope < 0,
    breakevens,
    estimatedMarginIrr,
    capitalAtRiskIrr: Math.max(0, -netCashFlow) + estimatedMarginIrr,
    netDelta,
    netGamma,
    netVega1Pct,
    netThetaDay,
  };
}
