import { OptionContractQuote, LiquidityStatus } from '@/types/market';

const EMAMI_COIN_TROY_OZ = (8.133 * 0.9) / 31.1034768; // 0.2353338 oz pure gold

export interface MicrostructureMetrics {
  mid: number | null;
  microprice: number | null;
  relativeSpreadPct: number | null;
  orderBookImbalance: number | null;
  liquidityStatus: LiquidityStatus;
  isStale: boolean;
}

export function computeMicrostructure(
  quote: OptionContractQuote,
  nowMs: number,
  maxSpreadPct = 8.0,
  staleThresholdMs = 30_000
): MicrostructureMetrics {
  const bestBid = quote.bids[0];
  const bestAsk = quote.asks[0];
  const isStale = nowMs - Date.parse(quote.ingestedAt) > staleThresholdMs;

  if (!bestBid && !bestAsk) {
    return {
      mid: null,
      microprice: null,
      relativeSpreadPct: null,
      orderBookImbalance: null,
      liquidityStatus: 'NO_QUOTE',
      isStale,
    };
  }

  if (!bestBid || !bestAsk || bestBid.price <= 0 || bestAsk.price <= 0) {
    return {
      mid: null,
      microprice: null,
      relativeSpreadPct: null,
      orderBookImbalance: null,
      liquidityStatus: 'ONE_SIDED',
      isStale,
    };
  }

  const mid = (bestBid.price + bestAsk.price) / 2;
  const totalVol = bestBid.volume + bestAsk.volume;
  const microprice =
    totalVol > 0
      ? (bestBid.volume * bestAsk.price + bestAsk.volume * bestBid.price) / totalVol
      : mid;

  const relativeSpreadPct = ((bestAsk.price - bestBid.price) / mid) * 100;
  const orderBookImbalance = totalVol > 0 ? (bestBid.volume - bestAsk.volume) / totalVol : 0;
  const liquidityStatus: LiquidityStatus =
    relativeSpreadPct > maxSpreadPct ? 'WIDE_SPREAD' : 'LIQUID';

  return {
    mid,
    microprice,
    relativeSpreadPct,
    orderBookImbalance,
    liquidityStatus,
    isStale,
  };
}

export function computeCoinBubble(spotCoinIrr: number, xauUsd: number, usdIrr: number) {
  const intrinsicIrr = xauUsd * usdIrr * EMAMI_COIN_TROY_OZ;
  const bubbleIrr = spotCoinIrr - intrinsicIrr;
  const bubblePct = (bubbleIrr / intrinsicIrr) * 100;
  return { intrinsicIrr, bubbleIrr, bubblePct };
}

