export type LiquidityStatus = 'LIQUID' | 'WIDE_SPREAD' | 'ONE_SIDED' | 'NO_QUOTE';

export interface OrderBookLevel {
  price: number;
  volume: number;
  orders: number;
}

export interface OptionContractQuote {
  symbol: string;
  name: string;
  insCode: string;
  assetClass: 'COIN' | 'ETF';
  optionType: 'CALL' | 'PUT';
  underlyingSymbol: string;
  underlyingInsCode: string;
  strike: number;
  contractSize: number;
  expirationDate: string;
  dteCalendar: number;
  openInterest: number;
  dayVolume: number;
  lastPrice: number | null;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  exchangeTimestamp: string;
  ingestedAt: string;
}

export interface MacroTelemetry {
  xauUsd: number | null;
  usdIrr: number | null;
  updatedAt: string;
  sourceStatus: 'LIVE' | 'PARTIAL' | 'OFFLINE';
}

export interface ChainResponse {
  ingestedAt: string;
  underlyingSpots: Record<string, number>;
  macro: MacroTelemetry;
  contracts: OptionContractQuote[];
}
