'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChainResponse, OptionContractQuote } from '@/types/market';
import { computeCoinBubble, computeMicrostructure } from '@/lib/microstructure';
import { ParityOpportunity, scanPutCallParity } from '@/lib/parity';
import {
  buildImpliedForwardMap,
  buildVolatilitySurface,
  computeContractGreeks,
} from '@/lib/bsm';
import {
  buildPresetLegs,
  evaluateStrategy,
  getLegQuotePrice,
  PresetId,
  StrategyLeg,
} from '@/lib/strategy';
import { VolatilitySmileChart } from '@/components/VolatilitySmileChart';
import { TermStructureChart } from '@/components/TermStructureChart';
import { PayoffChart } from '@/components/PayoffChart';
import {
  computeGoldMacroDecomposition,
  computeRiskNeutralDensity,
  probAboveTarget,
} from '@/lib/density';
import { DensityChart } from '@/components/DensityChart';
import { interpolateAkhzaYtm, YieldCurveResponse } from '@/lib/yieldCurve';
import { YieldCurveChart } from '@/components/YieldCurveChart';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
const DATA_MODE = process.env.NEXT_PUBLIC_DATA_MODE || 'live';
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';
const IS_SNAPSHOT = DATA_MODE === 'snapshot';
const CHAIN_URL = IS_SNAPSHOT ? `${BASE_PATH}/data/chain.json` : `${API_BASE}/api/v1/chain`;
const CURVE_URL = IS_SNAPSHOT
  ? `${BASE_PATH}/data/yield-curve.json`
  : `${API_BASE}/api/v1/yield-curve`;

const formatTehranTime = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Tehran',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const fmt = (n: number | null | undefined, digits = 0) =>
  n == null || Number.isNaN(n)
    ? '—'
    : n.toLocaleString('en-US', { maximumFractionDigits: digits });

const FUND_FULL_NAMES: Record<string, string> = {
  TALA: 'Lotus Parsian Gold ETF',
  KAHROBA: 'Kahroba Gold ETF (Charisma)',
  DERAKHSHAN: 'Derakhshan Aban Gold ETF',
  ZARGAR: 'Zargar Karamad Gold ETF',
  JAVAHER: 'Javaher Denay Zagros Gold ETF',
  GOLD_BAR: 'IME Gold Bar Deposit Certificate (+995)',
  GOLD_COIN: 'IME Gold Coin Deposit Certificate',
  ZAR: 'Zarafshan Omid Iranian Gold ETF',
  AYAR: 'Ayar Mofid Gold ETF',
  MESGHAL: 'Mesghal Agah Gold ETF',
  GANJ: 'Ganj Kardan Gold ETF',
  GOHAR: 'Gohar Kian Gold ETF',
};

const getFundFullName = (symbol: string): string => {
  if (FUND_FULL_NAMES[symbol]) return FUND_FULL_NAMES[symbol];
  if (symbol.startsWith('ETF_')) {
    return `Unmapped IME Gold ETF (Prefix ${symbol.replace('ETF_', '')})`;
  }
  return symbol.replace('_', ' ');
};

export default function TradingTerminal() {
  const [activeTab, setActiveTab] = useState<'CHAIN' | 'PARITY' | 'VOL' | 'STRATEGY' | 'DENSITY' | 'CURVE'>('CHAIN');
  const [data, setData] = useState<ChainResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [refreshSec, setRefreshSec] = useState<number>(IS_SNAPSHOT ? 60 : 30);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Strictly 2 categories under All Active Options: Gold Bar & Gold ETF
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'BAR' | 'ETF'>('ALL');
  const [selectedExp, setSelectedExp] = useState<string>('ALL');

  // Optional Liquidity Filter (OFF by default)
  const [strictFilter, setStrictFilter] = useState<boolean>(false);
  const [maxSpreadPct, setMaxSpreadPct] = useState<number>(15);

  // Akhza & IME Fee Parameters
  const [akhzaEarPct, setAkhzaEarPct] = useState<number>(32);
  const [yieldCurve, setYieldCurve] = useState<YieldCurveResponse | null>(null);
  const [useLiveCurve, setUseLiveCurve] = useState<boolean>(true);
  const [optionFeePct, setOptionFeePct] = useState<number>(0.103);
  const [spotFeePct, setSpotFeePct] = useState<number>(0.12);

  // Volatility Lab Controls
  const [volXAxis, setVolXAxis] = useState<'STRIKE' | 'MONEYNESS'>('MONEYNESS');
  const [activeSliceId, setActiveSliceId] = useState<string>('');

  // Step 4 Strategy Builder State
  const [stratUnderlying, setStratUnderlying] = useState<string>('');
  const [stratExpiry, setStratExpiry] = useState<string>('');
  const [strategyLegs, setStrategyLegs] = useState<StrategyLeg[]>([]);
  const [marginAlphaPct, setMarginAlphaPct] = useState<number>(20);
  const [ivShockPct, setIvShockPct] = useState<number>(0);
  const [targetPriceInput, setTargetPriceInput] = useState<string>('');

  // Inspectors
  const [selectedContract, setSelectedContract] = useState<OptionContractQuote | null>(null);
  const [selectedParity, setSelectedParity] = useState<ParityOpportunity | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);
  const inFlightRef = useRef<boolean>(false);

  useEffect(() => {
    let active = true;
    const loadCurve = async () => {
      try {
        const res = await fetch(IS_SNAPSHOT ? `${CURVE_URL}?t=${Date.now()}` : CURVE_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const json: YieldCurveResponse = await res.json();
        if (active) setYieldCurve(json);
      } catch {
        // Keep previous curve or fall back to manual input
      }
    };
    loadCurve();
    const id = setInterval(loadCurve, 60_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [refreshTick]);

  const effectiveRateForDte = (dte: number) =>
    useLiveCurve && yieldCurve?.status === 'LIVE' && yieldCurve.points.length > 0
      ? interpolateAkhzaYtm(yieldCurve, Math.max(dte, 1), akhzaEarPct)
      : akhzaEarPct;

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const t0 = performance.now();
      try {
        const res = await fetch(IS_SNAPSHOT ? `${CHAIN_URL}?t=${Date.now()}` : CHAIN_URL, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: ChainResponse = await res.json();
        if (active) {
          setData((prev) => {
            if (prev && prev.contracts.length > 0 && json.contracts.length === 0) {
              return prev;
            }
            return json;
          });
          setError(null);
          setLatencyMs(Math.round(performance.now() - t0));
          setNowMs(Date.now());
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'Feed unreachable');
      } finally {
        inFlightRef.current = false;
      }
    };
    load();
    if (refreshSec <= 0) {
      return () => {
        active = false;
      };
    }
    const id = setInterval(load, refreshSec * 1000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [refreshSec, refreshTick]);

  const activeContracts = useMemo(() => {
    if (!data) return [];
    return data.contracts.filter((c) => c.underlyingSymbol !== 'GOLD_COIN');
  }, [data]);

  const isGoldBar = (c: OptionContractQuote) =>
    c.underlyingSymbol === 'GOLD_BAR' || c.assetClass === 'COIN';

  const matchesCategory = (c: OptionContractQuote) => {
    if (categoryFilter === 'ALL') return true;
    if (categoryFilter === 'BAR') return isGoldBar(c);
    return !isGoldBar(c);
  };

  const goldBarCount = useMemo(
    () => activeContracts.filter(isGoldBar).length,
    [activeContracts]
  );

  const goldEtfCount = useMemo(
    () => activeContracts.filter((c) => !isGoldBar(c)).length,
    [activeContracts]
  );

  const expirations = useMemo(() => {
    const filtered = activeContracts.filter(matchesCategory);
    return Array.from(new Set(filtered.map((c) => c.expirationDate))).sort();
  }, [activeContracts, categoryFilter]);

  const impliedForwardMap = useMemo(() => {
    if (!data) return {};
    return buildImpliedForwardMap(
      activeContracts,
      data.underlyingSpots,
      nowMs,
      maxSpreadPct,
      akhzaEarPct
    );
  }, [data, activeContracts, nowMs, maxSpreadPct, akhzaEarPct]);

  const strikeRows = useMemo(() => {
    const map = new Map<
      string,
      {
        underlying: string;
        exp: string;
        dte: number;
        strike: number;
        call?: OptionContractQuote;
        put?: OptionContractQuote;
      }
    >();

    for (const c of activeContracts) {
      if (!matchesCategory(c)) continue;
      if (selectedExp !== 'ALL' && c.expirationDate !== selectedExp) continue;

      const key = `${c.underlyingSymbol}|${c.expirationDate}|${c.strike}`;
      let existing = map.get(key);
      if (!existing) {
        existing = {
          underlying: c.underlyingSymbol,
          exp: c.expirationDate,
          dte: c.dteCalendar,
          strike: c.strike,
        };
      }
      if (c.optionType === 'CALL') existing.call = c;
      else existing.put = c;
      map.set(key, existing);
    }

    return Array.from(map.values())
      .filter((row) => {
        if (!strictFilter) return true;
        const cOk =
          row.call &&
          computeMicrostructure(row.call, nowMs, maxSpreadPct).liquidityStatus === 'LIQUID';
        const pOk =
          row.put &&
          computeMicrostructure(row.put, nowMs, maxSpreadPct).liquidityStatus === 'LIQUID';
        return Boolean(cOk || pOk);
      })
      .sort(
        (a, b) =>
          a.underlying.localeCompare(b.underlying) ||
          a.exp.localeCompare(b.exp) ||
          a.strike - b.strike
      );
  }, [activeContracts, categoryFilter, selectedExp, strictFilter, maxSpreadPct, nowMs]);

  const parityRows = useMemo(() => {
    if (!data) return [];
    const filtered = activeContracts.filter(
      (c) => matchesCategory(c) && (selectedExp === 'ALL' || c.expirationDate === selectedExp)
    );
    const byExp = new Map<string, OptionContractQuote[]>();
    for (const c of filtered) {
      const list = byExp.get(c.expirationDate) || [];
      list.push(c);
      byExp.set(c.expirationDate, list);
    }
    const merged: ParityOpportunity[] = [];
    for (const list of byExp.values()) {
      const expDte = Math.max(...list.map((c) => c.dteCalendar || 1), 1);
      merged.push(
        ...scanPutCallParity(list, data.underlyingSpots, nowMs, {
          akhzaEarPct: effectiveRateForDte(expDte),
          optionFeePct,
          spotFeePct,
          maxSpreadPct,
          strictLiquidOnly: strictFilter,
        })
      );
    }
    return merged.sort((a, b) => {
      if (a.quoteMode !== b.quoteMode) return a.quoteMode === 'LIVE' ? -1 : 1;
      return (b.convSpreadBps ?? -99999) - (a.convSpreadBps ?? -99999);
    });
  }, [
    data,
    activeContracts,
    categoryFilter,
    selectedExp,
    nowMs,
    akhzaEarPct,
    useLiveCurve,
    yieldCurve,
    optionFeePct,
    spotFeePct,
    maxSpreadPct,
    strictFilter,
  ]);

  const volSlices = useMemo(() => {
    if (!data) return [];
    const filtered = activeContracts.filter(
      (c) => matchesCategory(c) && (selectedExp === 'ALL' || c.expirationDate === selectedExp)
    );
    return buildVolatilitySurface(
      filtered,
      data.underlyingSpots,
      nowMs,
      maxSpreadPct,
      akhzaEarPct,
      !strictFilter
    );
  }, [
    data,
    activeContracts,
    categoryFilter,
    selectedExp,
    nowMs,
    maxSpreadPct,
    akhzaEarPct,
    strictFilter,
  ]);

  const activeSlice = useMemo(() => {
    if (volSlices.length === 0) return null;
    const match = volSlices.find(
      (s) => `${s.underlying}|${s.expirationDate}` === activeSliceId
    );
    if (match) return match;
    const multi = volSlices.find((s) => s.points.length >= 2);
    return multi || volSlices[0];
  }, [volSlices, activeSliceId]);

  const termStructureSlices = useMemo(() => {
    if (!activeSlice) return [];
    return volSlices.filter((s) => s.underlying === activeSlice.underlying);
  }, [volSlices, activeSlice]);

  // Step 4 Strategy Builder available underlyings & expirations
  const strategyUnderlyings = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of activeContracts) {
      if (!matchesCategory(c)) continue;
      counts.set(c.underlyingSymbol, (counts.get(c.underlyingSymbol) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([sym]) => sym);
  }, [activeContracts, categoryFilter]);

  const effectiveStratUa =
    stratUnderlying && strategyUnderlyings.includes(stratUnderlying)
      ? stratUnderlying
      : strategyUnderlyings[0] || '';

  const stratExpiries = useMemo(() => {
    return Array.from(
      new Set(
        activeContracts
          .filter((c) => c.underlyingSymbol === effectiveStratUa)
          .map((c) => c.expirationDate)
      )
    ).sort();
  }, [activeContracts, effectiveStratUa]);

  const effectiveStratExp =
    stratExpiry && stratExpiries.includes(stratExpiry)
      ? stratExpiry
      : stratExpiries[0] || '';

  const stratPool = useMemo(() => {
    return activeContracts
      .filter(
        (c) =>
          c.underlyingSymbol === effectiveStratUa &&
          c.expirationDate === effectiveStratExp
      )
      .sort((a, b) => a.strike - b.strike || a.optionType.localeCompare(b.optionType));
  }, [activeContracts, effectiveStratUa, effectiveStratExp]);

  const stratSpot = useMemo(() => {
    if (!effectiveStratUa) return 0;
    const liveSpot = data?.underlyingSpots[effectiveStratUa];
    if (liveSpot && liveSpot > 0) return liveSpot;
    const strikes = stratPool.map((c) => c.strike).filter((k) => k > 0).sort((a, b) => a - b);
    return strikes.length > 0 ? strikes[Math.floor(strikes.length / 2)] : 0;
  }, [data, effectiveStratUa, stratPool]);

  const strategyEval = useMemo(() => {
    return evaluateStrategy(
      strategyLegs,
      stratSpot,
      effectiveRateForDte(stratPool[0]?.dteCalendar ?? 60),
      optionFeePct,
      spotFeePct,
      marginAlphaPct,
      ivShockPct
    );
  }, [
    strategyLegs,
    stratSpot,
    akhzaEarPct,
    optionFeePct,
    spotFeePct,
    marginAlphaPct,
    ivShockPct,
    useLiveCurve,
    yieldCurve,
  ]);

  // Step 5: Breeden-Litzenberger Density & Gold/FX Macro Decomposition
  const rndResult = useMemo(() => {
    if (!activeSlice) return null;
    return computeRiskNeutralDensity(activeSlice, effectiveRateForDte(activeSlice.dte));
  }, [activeSlice, akhzaEarPct, useLiveCurve, yieldCurve]);

  const parsedTarget = useMemo(() => {
    const n = Number(targetPriceInput.replace(/,/g, '').trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [targetPriceInput]);

  const targetProbPct = useMemo(() => {
    if (!rndResult || !parsedTarget) return null;
    return probAboveTarget(rndResult.points, parsedTarget);
  }, [rndResult, parsedTarget]);

  const macroDecomp = useMemo(() => {
    return computeGoldMacroDecomposition(
      data?.underlyingSpots ?? {},
      data?.macro.xauUsd ?? null,
      data?.macro.usdIrr ?? null
    );
  }, [data]);

  const applyPreset = (preset: PresetId) => {
    if (!effectiveStratUa || stratSpot <= 0) return;
    const legs = buildPresetLegs(preset, effectiveStratUa, stratSpot, stratPool, akhzaEarPct);
    setStrategyLegs(legs);
  };

  const addOptionToStrategy = (c: OptionContractQuote, side: 'BUY' | 'SELL' = 'BUY') => {
    setStratUnderlying(c.underlyingSymbol);
    setStratExpiry(c.expirationDate);
    const entryPrice = getLegQuotePrice(c, side);
    const spotForC = data?.underlyingSpots[c.underlyingSymbol] ?? c.strike;
    const g = computeContractGreeks(
      c.optionType,
      entryPrice,
      spotForC,
      c.strike,
      Math.max(c.dteCalendar, 1),
      akhzaEarPct
    );
    setStrategyLegs((prev) => [
      ...prev,
      {
        id: `${c.symbol}-${side}-${Date.now()}`,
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
      },
    ]);
    setActiveTab('STRATEGY');
  };

  const addSpotLegToStrategy = () => {
    if (!effectiveStratUa || stratSpot <= 0) return;
    const refMult = stratPool[0]?.contractSize || 1000;
    setStrategyLegs((prev) => [
      ...prev,
      {
        id: `SPOT-${effectiveStratUa}-${Date.now()}`,
        kind: 'SPOT',
        side: 'BUY',
        quantity: 1,
        entryPrice: stratSpot,
        contractSize: refMult,
        symbol: `${effectiveStratUa} SPOT`,
      },
    ]);
  };

  const coinBubble = useMemo(() => {
    if (!data?.macro.xauUsd || !data?.macro.usdIrr) return null;
    const coinSpot = data.underlyingSpots['GOLD_COIN'];
    if (!coinSpot) return null;
    return computeCoinBubble(coinSpot, data.macro.xauUsd, data.macro.usdIrr);
  }, [data]);

  const activeMetrics = selectedContract
    ? computeMicrostructure(selectedContract, nowMs, maxSpreadPct)
    : null;

  const activeGreeks = useMemo(() => {
    if (!selectedContract || !activeMetrics || !data) return null;
    const expKey = `${selectedContract.underlyingSymbol}|${selectedContract.expirationDate}`;
    const priceInput =
      activeMetrics.microprice ??
      selectedContract.lastPrice ??
      selectedContract.bids[0]?.price ??
      selectedContract.asks[0]?.price ??
      null;
    return computeContractGreeks(
      selectedContract.optionType,
      priceInput,
      data.underlyingSpots[selectedContract.underlyingSymbol] ?? selectedContract.strike,
      selectedContract.strike,
      Math.max(selectedContract.dteCalendar, 1),
      effectiveRateForDte(selectedContract.dteCalendar),
      impliedForwardMap[expKey]
    );
  }, [selectedContract, activeMetrics, data, akhzaEarPct, useLiveCurve, yieldCurve, impliedForwardMap]);

  const arbCount = parityRows.filter((r) => r.signal !== 'FAIR').length;

  return (
    <div className="min-h-screen bg-[#0B0D10] text-zinc-100 flex flex-col font-sans antialiased">
      {/* Top Telemetry Bar */}
      <header className="h-12 px-4 border-b border-white/10 bg-[#11141B]/85 backdrop-blur-xl flex items-center justify-between text-xs sticky top-0 z-20">
        <div className="flex items-center gap-3">
          <span className="font-semibold tracking-tight text-sm text-white">
            IME Gold Desk
          </span>

          <div className="flex items-center bg-black/40 p-0.5 rounded-lg border border-white/10">
            <button
              onClick={() => {
                setActiveTab('CHAIN');
                setSelectedParity(null);
              }}
              className={`px-3 py-1 rounded-md font-medium transition ${
                activeTab === 'CHAIN'
                  ? 'bg-zinc-700/80 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Option Chain
            </button>
            <button
              onClick={() => {
                setActiveTab('PARITY');
                setSelectedContract(null);
              }}
              className={`px-3 py-1 rounded-md font-medium transition flex items-center gap-1.5 ${
                activeTab === 'PARITY'
                  ? 'bg-zinc-700/80 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Parity Scanner
              {arbCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px]">
                  {arbCount}
                </span>
              )}
            </button>
            <button
              onClick={() => {
                setActiveTab('VOL');
                setSelectedContract(null);
                setSelectedParity(null);
              }}
              className={`px-3 py-1 rounded-md font-medium transition ${
                activeTab === 'VOL'
                  ? 'bg-zinc-700/80 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Volatility Lab
            </button>
            <button
              onClick={() => {
                setActiveTab('STRATEGY');
                setSelectedContract(null);
                setSelectedParity(null);
              }}
              className={`px-3 py-1 rounded-md font-medium transition flex items-center gap-1.5 ${
                activeTab === 'STRATEGY'
                  ? 'bg-zinc-700/80 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Strategy Builder
              {strategyLegs.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-sky-500/20 text-sky-300 text-[10px]">
                  {strategyLegs.length}
                </span>
              )}
            </button>
            <button
              onClick={() => {
                setActiveTab('DENSITY');
                setSelectedContract(null);
                setSelectedParity(null);
              }}
              className={`px-3 py-1 rounded-md font-medium transition ${
                activeTab === 'DENSITY'
                  ? 'bg-zinc-700/80 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Density &amp; Macro
            </button>
            <button
              onClick={() => {
                setActiveTab('CURVE');
                setSelectedContract(null);
                setSelectedParity(null);
              }}
              className={`px-3 py-1 rounded-md font-medium transition flex items-center gap-1.5 ${
                activeTab === 'CURVE'
                  ? 'bg-zinc-700/80 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Yield Curve
              {yieldCurve?.status === 'LIVE' && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
              )}
            </button>
          </div>

          <span
            className={`px-2 py-0.5 rounded-full font-medium tabular-nums ${
              error
                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                : refreshSec === 0
                  ? 'bg-zinc-500/20 text-zinc-300 border border-white/15'
                  : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
            }`}
          >
            {error
              ? data
                ? 'RECONNECTING...'
                : 'OFFLINE'
              : refreshSec === 0
                ? 'MANUAL'
                : IS_SNAPSHOT
                ? data?.ingestedAt
                  ? `SNAPSHOT · ${formatTehranTime(data.ingestedAt)} IRST`
                  : 'WAITING FOR SNAPSHOT'
                : `LIVE · ${latencyMs != null ? `${latencyMs}ms` : '...'}`}
          </span>

          <div className="flex items-center gap-1.5">
            <select
              value={refreshSec}
              onChange={(e) => setRefreshSec(Number(e.target.value))}
              className="px-2 py-1 rounded-md bg-black/50 border border-white/10 text-zinc-300 text-[11px]"
            >
              <option value={0}>Manual</option>
              <option value={15}>15s</option>
              <option value={30}>30s</option>
              <option value={60}>60s</option>
            </select>
            <button
              onClick={() => setRefreshTick((n) => n + 1)}
              className="px-2.5 py-1 rounded-md border border-white/10 bg-black/40 text-zinc-300 hover:text-white hover:bg-white/10 transition text-[11px]"
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="flex items-center gap-6 tabular-nums text-zinc-300">
          <div>
            <span className="text-zinc-500 mr-1.5">XAU/USD</span>
            <span className="font-medium text-amber-300">
              ${fmt(data?.macro.xauUsd, 2)}
            </span>
          </div>
          <div>
            <span className="text-zinc-500 mr-1.5">USD/IRR</span>
            <span className="font-medium">{fmt(data?.macro.usdIrr)}</span>
          </div>
          <div>
            <span className="text-zinc-500 mr-1.5">Coin Bubble</span>
            <span
              className={`font-medium ${
                coinBubble && coinBubble.bubblePct > 15
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            >
              {coinBubble ? `${coinBubble.bubblePct.toFixed(2)}%` : '—'}
            </span>
          </div>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        {/* Clean Left Sidebar — Strictly 2 Categories Only */}
        <aside className="w-64 border-r border-white/10 bg-[#12151C]/75 backdrop-blur-xl p-4 flex flex-col gap-5 text-xs overflow-y-auto">
          <div className="flex flex-col gap-2">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 px-1">
              Categories
            </p>

            <button
              onClick={() => {
                setCategoryFilter('ALL');
                setSelectedExp('ALL');
              }}
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between font-semibold transition ${
                categoryFilter === 'ALL'
                  ? 'bg-white/15 text-white'
                  : 'bg-black/30 text-zinc-300 hover:bg-white/5'
              }`}
            >
              <span>All Active Options</span>
              <span className="text-[10px] text-zinc-400 tabular-nums">
                {activeContracts.length}
              </span>
            </button>

            <button
              onClick={() => {
                setCategoryFilter('BAR');
                setSelectedExp('ALL');
              }}
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between transition ${
                categoryFilter === 'BAR'
                  ? 'bg-amber-500/15 border border-amber-500/30 text-white'
                  : 'hover:bg-white/5 text-zinc-300 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2 font-medium">
                <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-500/20 text-amber-300">
                  BAR
                </span>
                Gold Bar
              </span>
              <span className="text-[10px] text-zinc-400 tabular-nums">{goldBarCount}</span>
            </button>

            <button
              onClick={() => {
                setCategoryFilter('ETF');
                setSelectedExp('ALL');
              }}
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between transition ${
                categoryFilter === 'ETF'
                  ? 'bg-sky-500/15 border border-sky-500/30 text-white'
                  : 'hover:bg-white/5 text-zinc-300 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2 font-medium">
                <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-sky-500/15 text-sky-300">
                  ETF
                </span>
                Gold ETF
              </span>
              <span className="text-[10px] text-zinc-400 tabular-nums">{goldEtfCount}</span>
            </button>
          </div>

          <div className="border-t border-white/10 pt-4 space-y-2.5">
            <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={strictFilter}
                onChange={(e) => setStrictFilter(e.target.checked)}
                className="rounded accent-amber-400"
              />
              <span>Strict liquid filter only</span>
            </label>

            {strictFilter && (
              <div>
                <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                  Max Spread (τ = {maxSpreadPct}%)
                </p>
                <input
                  type="range"
                  min={2}
                  max={30}
                  step={1}
                  value={maxSpreadPct}
                  onChange={(e) => setMaxSpreadPct(Number(e.target.value))}
                  className="w-full accent-amber-400"
                />
              </div>
            )}
          </div>

          <div className="border-t border-white/10 pt-4 space-y-2.5">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500">
              Akhza &amp; IME Parameters
            </p>
            <label className="flex items-center gap-2 text-zinc-300 cursor-pointer text-[11px]">
              <input
                type="checkbox"
                checked={useLiveCurve}
                onChange={(e) => setUseLiveCurve(e.target.checked)}
                className="rounded accent-emerald-400"
              />
              <span>
                Auto-match live Akhza{' '}
                {yieldCurve?.status === 'LIVE' ? (
                  <span className="text-emerald-400">({yieldCurve.points.length})</span>
                ) : (
                  <span className="text-zinc-500">(offline)</span>
                )}
              </span>
            </label>
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">Fallback YTM (%)</span>
              <input
                type="number"
                step={0.5}
                value={akhzaEarPct}
                onChange={(e) => setAkhzaEarPct(Number(e.target.value))}
                className="w-20 px-2 py-1 rounded bg-black/50 border border-white/10 text-right tabular-nums text-white"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">Option Fee (%)</span>
              <input
                type="number"
                step={0.01}
                value={optionFeePct}
                onChange={(e) => setOptionFeePct(Number(e.target.value))}
                className="w-20 px-2 py-1 rounded bg-black/50 border border-white/10 text-right tabular-nums text-white"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">Spot Fee (%)</span>
              <input
                type="number"
                step={0.01}
                value={spotFeePct}
                onChange={(e) => setSpotFeePct(Number(e.target.value))}
                className="w-20 px-2 py-1 rounded bg-black/50 border border-white/10 text-right tabular-nums text-white"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">IME Margin α (%)</span>
              <input
                type="number"
                step={1}
                value={marginAlphaPct}
                onChange={(e) => setMarginAlphaPct(Number(e.target.value))}
                className="w-20 px-2 py-1 rounded bg-black/50 border border-white/10 text-right tabular-nums text-white"
              />
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 overflow-auto p-4">
          {error && !data ? (
            <div className="h-full flex items-center justify-center">
              <div className="max-w-md text-center p-6 rounded-2xl bg-[#141820] border border-white/10">
                <h2 className="text-sm font-semibold text-white mb-2">
                  Waiting for Real IME Feed
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {IS_SNAPSHOT ? (
                    <>
                      No snapshot published yet at <code className="text-amber-300">{CHAIN_URL}</code>.
                      Run <code className="text-zinc-200">publish_snapshot.py</code> on your Mac to publish real IME data.
                    </>
                  ) : (
                    <>
                      Could not reach <code className="text-amber-300">{API_BASE}</code> ({error}).
                      Start your local FastAPI ingestor to stream live IME quotes.
                    </>
                  )}
                </p>
              </div>
            </div>
          ) : (
            <>
              {activeTab !== 'STRATEGY' && activeTab !== 'DENSITY' && activeTab !== 'CURVE' && (
                <>
                  {/* Summary Strip */}
                  <div className="mb-3 px-4 py-2.5 rounded-xl border border-white/10 bg-[#12161E] flex flex-wrap items-center justify-between gap-4 text-xs">
                    <span className="font-semibold text-white text-sm">
                      {categoryFilter === 'BAR'
                        ? 'Gold Bar Options'
                        : categoryFilter === 'ETF'
                          ? 'Gold ETF Options'
                          : 'All IME Gold Options'}
                    </span>
                    <div className="flex items-center gap-5 tabular-nums text-zinc-400">
                      <span>
                        Strike Rows: <strong className="text-white">{strikeRows.length}</strong>
                      </span>
                      <span>
                        Parity Pairs: <strong className="text-emerald-400">{parityRows.length}</strong>
                      </span>
                      <span>
                        Vol Slices: <strong className="text-amber-300">{volSlices.length}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Expiration Pills */}
                  <div className="flex items-center gap-2 mb-3 overflow-x-auto pb-1">
                    <button
                      onClick={() => setSelectedExp('ALL')}
                      className={`px-3 py-1 rounded-full text-xs border ${
                        selectedExp === 'ALL'
                          ? 'bg-amber-400/15 border-amber-400/40 text-amber-300'
                          : 'border-white/10 text-zinc-400 hover:text-white'
                      }`}
                    >
                      All Expiries
                    </button>
                    {expirations.map((exp) => (
                      <button
                        key={exp}
                        onClick={() => setSelectedExp(exp)}
                        className={`px-3 py-1 rounded-full text-xs border tabular-nums ${
                          selectedExp === exp
                            ? 'bg-amber-400/15 border-amber-400/40 text-amber-300'
                            : 'border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {exp}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {activeTab === 'CHAIN' && (
                <div className="rounded-xl border border-white/10 bg-[#12161E] overflow-x-auto">
                  {strikeRows.length === 0 ? (
                    <div className="p-10 text-center text-xs text-zinc-400">
                      Backend has {activeContracts.length} contracts loaded for IME. Click Refresh or wait for IME SignalR ticks.
                    </div>
                  ) : (
                    <table className="w-full text-xs tabular-nums border-collapse">
                      <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/10">
                        <tr>
                          <th className="py-2.5 px-2 text-left">Call Contract</th>
                          <th className="py-2.5 px-2 text-right">IV</th>
                          <th className="py-2.5 px-2 text-right">Δ</th>
                          <th className="py-2.5 px-2 text-right">Bid</th>
                          <th className="py-2.5 px-2 text-right">Ask</th>
                          <th className="py-2.5 px-2 text-right">Micro / Last</th>
                          <th className="py-2.5 px-3 text-center bg-white/[0.04] text-white">
                            Strike (IRR)
                          </th>
                          <th className="py-2.5 px-2 text-right">Micro / Last</th>
                          <th className="py-2.5 px-2 text-right">Bid</th>
                          <th className="py-2.5 px-2 text-right">Ask</th>
                          <th className="py-2.5 px-2 text-right">Δ</th>
                          <th className="py-2.5 px-2 text-right">IV</th>
                          <th className="py-2.5 px-2 text-right">Put Contract</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {strikeRows.map((row) => {
                          const spot = data?.underlyingSpots[row.underlying] ?? row.strike;
                          const expKey = `${row.underlying}|${row.exp}`;
                          const fwdOverride = impliedForwardMap[expKey];

                          const cm = row.call
                            ? computeMicrostructure(row.call, nowMs, maxSpreadPct)
                            : null;
                          const pm = row.put
                            ? computeMicrostructure(row.put, nowMs, maxSpreadPct)
                            : null;

                          const cPrice =
                            cm?.microprice ??
                            row.call?.lastPrice ??
                            row.call?.bids[0]?.price ??
                            row.call?.asks[0]?.price ??
                            null;
                          const pPrice =
                            pm?.microprice ??
                            row.put?.lastPrice ??
                            row.put?.bids[0]?.price ??
                            row.put?.asks[0]?.price ??
                            null;

                          const cg = row.call
                            ? computeContractGreeks(
                                'CALL',
                                cPrice,
                                spot,
                                row.strike,
                                Math.max(row.dte, 1),
                                akhzaEarPct,
                                fwdOverride
                              )
                            : null;

                          const pg = row.put
                            ? computeContractGreeks(
                                'PUT',
                                pPrice,
                                spot,
                                row.strike,
                                Math.max(row.dte, 1),
                                akhzaEarPct,
                                fwdOverride
                              )
                            : null;

                          return (
                            <tr
                              key={`${row.underlying}-${row.exp}-${row.strike}`}
                              className="hover:bg-white/[0.03] transition"
                            >
                              <td
                                onClick={() => row.call && setSelectedContract(row.call)}
                                className="py-2 px-2 cursor-pointer font-mono text-[11px] text-white"
                              >
                                {row.call ? row.call.symbol : '—'}
                              </td>
                              <td
                                onClick={() => row.call && setSelectedContract(row.call)}
                                className="py-2 px-2 text-right text-amber-300/90 cursor-pointer"
                              >
                                {cg?.ivPct != null ? `${cg.ivPct.toFixed(1)}%` : '—'}
                              </td>
                              <td
                                onClick={() => row.call && setSelectedContract(row.call)}
                                className="py-2 px-2 text-right text-zinc-400 cursor-pointer"
                              >
                                {cg?.delta != null ? cg.delta.toFixed(2) : '—'}
                              </td>
                              <td
                                onClick={() => row.call && setSelectedContract(row.call)}
                                className="py-2 px-2 text-right text-emerald-400 cursor-pointer"
                              >
                                {fmt(row.call?.bids[0]?.price)}
                              </td>
                              <td
                                onClick={() => row.call && setSelectedContract(row.call)}
                                className="py-2 px-2 text-right text-rose-400 cursor-pointer"
                              >
                                {fmt(row.call?.asks[0]?.price)}
                              </td>
                              <td
                                onClick={() => row.call && setSelectedContract(row.call)}
                                className="py-2 px-2 text-right cursor-pointer"
                              >
                                {cm?.microprice != null ? (
                                  <span className="text-zinc-100">{fmt(cm.microprice)}</span>
                                ) : row.call?.lastPrice ? (
                                  <span className="text-zinc-500">L:{fmt(row.call.lastPrice)}</span>
                                ) : (
                                  <span className="text-zinc-600">—</span>
                                )}
                              </td>

                              <td className="py-2 px-3 text-center font-semibold bg-white/[0.03] text-white">
                                {fmt(row.strike)}
                                <div className="text-[10px] font-normal text-zinc-400">
                                  {row.underlying.replace('_', ' ')} · {row.dte}d
                                </div>
                              </td>

                              <td
                                onClick={() => row.put && setSelectedContract(row.put)}
                                className="py-2 px-2 text-right cursor-pointer"
                              >
                                {pm?.microprice != null ? (
                                  <span className="text-zinc-100">{fmt(pm.microprice)}</span>
                                ) : row.put?.lastPrice ? (
                                  <span className="text-zinc-500">L:{fmt(row.put.lastPrice)}</span>
                                ) : (
                                  <span className="text-zinc-600">—</span>
                                )}
                              </td>
                              <td
                                onClick={() => row.put && setSelectedContract(row.put)}
                                className="py-2 px-2 text-right text-emerald-400 cursor-pointer"
                              >
                                {fmt(row.put?.bids[0]?.price)}
                              </td>
                              <td
                                onClick={() => row.put && setSelectedContract(row.put)}
                                className="py-2 px-2 text-right text-rose-400 cursor-pointer"
                              >
                                {fmt(row.put?.asks[0]?.price)}
                              </td>
                              <td
                                onClick={() => row.put && setSelectedContract(row.put)}
                                className="py-2 px-2 text-right text-zinc-400 cursor-pointer"
                              >
                                {pg?.delta != null ? pg.delta.toFixed(2) : '—'}
                              </td>
                              <td
                                onClick={() => row.put && setSelectedContract(row.put)}
                                className="py-2 px-2 text-right text-amber-300/90 cursor-pointer"
                              >
                                {pg?.ivPct != null ? `${pg.ivPct.toFixed(1)}%` : '—'}
                              </td>
                              <td
                                onClick={() => row.put && setSelectedContract(row.put)}
                                className="py-2 px-2 text-right cursor-pointer font-mono text-[11px] text-white"
                              >
                                {row.put ? row.put.symbol : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {activeTab === 'PARITY' && (
                <div className="rounded-xl border border-white/10 bg-[#12161E] overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-white/10 bg-white/[0.02] flex items-center justify-between text-xs">
                    <span className="text-zinc-300 font-medium">
                      Call-Put Pairs Scanned: {parityRows.length}
                    </span>
                    <span className="text-zinc-500">
                      Net of {optionFeePct}% option &amp; {spotFeePct}% spot fees vs {akhzaEarPct}% Akhza YTM
                    </span>
                  </div>
                  {parityRows.length === 0 ? (
                    <div className="p-8 text-center text-xs text-zinc-400">
                      No matched Call-Put pairs with non-zero prices in the current feed yet.
                    </div>
                  ) : (
                    <table className="w-full text-xs tabular-nums border-collapse">
                      <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/10">
                        <tr>
                          <th className="py-2.5 px-3 text-left">Underlying / Expiry</th>
                          <th className="py-2.5 px-3 text-right">Strike</th>
                          <th className="py-2.5 px-3 text-right">Quote</th>
                          <th className="py-2.5 px-3 text-right">Implied Fwd</th>
                          <th className="py-2.5 px-3 text-right">Conv. Yield (EAR)</th>
                          <th className="py-2.5 px-3 text-right">Edge vs Akhza</th>
                          <th className="py-2.5 px-3 text-right">Synth. Bonus</th>
                          <th className="py-2.5 px-3 text-right">Signal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {parityRows.map((row) => (
                          <tr
                            key={row.id}
                            onClick={() => setSelectedParity(row)}
                            className="hover:bg-white/[0.04] cursor-pointer transition"
                          >
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-white">
                                {row.underlying.replace('_', ' ')}
                              </div>
                              <div className="text-[10px] text-zinc-500">
                                {row.expirationDate} · {row.dte}d
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-medium">
                              {fmt(row.strike)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-medium ${
                                  row.quoteMode === 'LIVE'
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : 'bg-zinc-500/20 text-zinc-400'
                                }`}
                              >
                                {row.quoteMode}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right text-zinc-300">
                              {fmt(row.impliedForward)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-semibold text-white">
                              {row.convYieldEarPct != null
                                ? `${row.convYieldEarPct.toFixed(1)}%`
                                : '—'}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-medium ${
                                row.convSpreadBps != null && row.convSpreadBps > 0
                                  ? 'text-emerald-400'
                                  : 'text-zinc-400'
                              }`}
                            >
                              {row.convSpreadBps != null
                                ? `${row.convSpreadBps > 0 ? '+' : ''}${Math.round(row.convSpreadBps)} bps`
                                : '—'}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right ${
                                row.revBonusAtExpiryIrr > 0 ? 'text-sky-400' : 'text-zinc-500'
                              }`}
                            >
                              {row.revBonusAtExpiryIrr > 0
                                ? `+${fmt(row.revBonusAtExpiryIrr)}`
                                : fmt(row.revBonusAtExpiryIrr)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                                  row.signal === 'CONVERSION_ARB'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : row.signal === 'SYNTHETIC_UPGRADE'
                                      ? 'bg-sky-500/20 text-sky-300'
                                      : row.signal === 'BOUND_VIOLATION'
                                        ? 'bg-rose-500/20 text-rose-300'
                                        : 'bg-white/5 text-zinc-400'
                                }`}
                              >
                                {row.signal.replace('_', ' ')}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {activeTab === 'VOL' && (
                <div className="space-y-4">
                  {volSlices.length === 0 || !activeSlice ? (
                    <div className="rounded-xl border border-white/10 bg-[#12161E] p-10 text-center text-xs text-zinc-400">
                      No contracts with valid Black-76 IV in the current feed yet ({activeContracts.length} raw contracts loaded).
                    </div>
                  ) : (
                    <>
                      <div className="rounded-xl border border-white/10 bg-[#12161E] p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                          <div>
                            <h2 className="text-sm font-semibold text-white">
                              Volatility Smile — {activeSlice.underlying.replace('_', ' ')} ({activeSlice.expirationDate}, {activeSlice.dte}d)
                            </h2>
                            <p className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
                              Spot: {fmt(activeSlice.spot)} · Forward: {fmt(activeSlice.forward)} · ATM IV:{' '}
                              <span className="text-amber-300 font-medium">
                                {activeSlice.atmIvPct != null ? `${activeSlice.atmIvPct.toFixed(1)}%` : '—'}
                              </span>
                            </p>
                          </div>

                          <div className="flex items-center gap-2 text-xs">
                            <select
                              value={`${activeSlice.underlying}|${activeSlice.expirationDate}`}
                              onChange={(e) => setActiveSliceId(e.target.value)}
                              className="px-2.5 py-1.5 rounded-lg bg-black/50 border border-white/10 text-zinc-200"
                            >
                              {volSlices.map((s) => (
                                <option
                                  key={`${s.underlying}|${s.expirationDate}`}
                                  value={`${s.underlying}|${s.expirationDate}`}
                                >
                                  {s.underlying.replace('_', ' ')} · {s.expirationDate} ({s.dte}d · {s.liquidStrikes} strikes)
                                </option>
                              ))}
                            </select>

                            <div className="flex bg-black/40 p-0.5 rounded-lg border border-white/10">
                              {(['MONEYNESS', 'STRIKE'] as const).map((m) => (
                                <button
                                  key={m}
                                  onClick={() => setVolXAxis(m)}
                                  className={`px-2.5 py-1 rounded text-[11px] ${
                                    volXAxis === m
                                      ? 'bg-zinc-700 text-white'
                                      : 'text-zinc-400 hover:text-white'
                                  }`}
                                >
                                  {m === 'MONEYNESS' ? 'K / F' : 'Strike'}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <VolatilitySmileChart slice={activeSlice} xAxisMode={volXAxis} />
                      </div>

                      <div className="rounded-xl border border-white/10 bg-[#12161E] p-4">
                        <TermStructureChart
                          slices={termStructureSlices}
                          selectedId={`${activeSlice.underlying}|${activeSlice.expirationDate}`}
                          onSelect={(id) => setActiveSliceId(id)}
                        />
                      </div>

                      <div className="rounded-xl border border-white/10 bg-[#12161E] overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-white/10 bg-white/[0.02] text-xs font-medium text-zinc-300">
                          All Expirations — ATM IV &amp; Upside Tail Skew
                        </div>
                        <table className="w-full text-xs tabular-nums border-collapse">
                          <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/10">
                            <tr>
                              <th className="py-2.5 px-3 text-left">Underlying / Expiry</th>
                              <th className="py-2.5 px-3 text-right">DTE</th>
                              <th className="py-2.5 px-3 text-right">Forward (IRR)</th>
                              <th className="py-2.5 px-3 text-right">ATM IV</th>
                              <th className="py-2.5 px-3 text-right">Right-Tail Skew</th>
                              <th className="py-2.5 px-3 text-right">Plotted Strikes</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/5">
                            {volSlices.map((s) => {
                              const id = `${s.underlying}|${s.expirationDate}`;
                              const isSelected =
                                `${activeSlice.underlying}|${activeSlice.expirationDate}` === id;
                              return (
                                <tr
                                  key={id}
                                  onClick={() => setActiveSliceId(id)}
                                  className={`cursor-pointer transition ${
                                    isSelected ? 'bg-amber-500/10' : 'hover:bg-white/[0.03]'
                                  }`}
                                >
                                  <td className="py-2.5 px-3">
                                    <span className="font-medium text-white">
                                      {s.underlying.replace('_', ' ')}
                                    </span>
                                    <span className="text-zinc-500 ml-2">{s.expirationDate}</span>
                                  </td>
                                  <td className="py-2.5 px-3 text-right">{s.dte}d</td>
                                  <td className="py-2.5 px-3 text-right text-zinc-300">
                                    {fmt(s.forward)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-semibold text-amber-300">
                                    {s.atmIvPct != null ? `${s.atmIvPct.toFixed(1)}%` : '—'}
                                  </td>
                                  <td
                                    className={`py-2.5 px-3 text-right ${
                                      s.skewPct != null && s.skewPct > 0
                                        ? 'text-emerald-400'
                                        : 'text-zinc-400'
                                    }`}
                                  >
                                    {s.skewPct != null
                                      ? `${s.skewPct > 0 ? '+' : ''}${s.skewPct.toFixed(1)}%`
                                      : '—'}
                                  </td>
                                  <td className="py-2.5 px-3 text-right text-zinc-300">
                                    {s.liquidStrikes}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Step 4: Multi-Leg Strategy Builder & IME Margin Lab */}
              {activeTab === 'STRATEGY' && (
                <div className="space-y-4">
                  {/* Top Controls: Underlying, Expiry & 1-Click Presets */}
                  <div className="rounded-xl border border-white/10 bg-[#12161E] p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={effectiveStratUa}
                          onChange={(e) => {
                            setStratUnderlying(e.target.value);
                            setStratExpiry('');
                            setStrategyLegs([]);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-black/50 border border-white/10 text-white font-medium"
                        >
                          {strategyUnderlyings.map((sym) => (
                            <option key={sym} value={sym}>
                              {sym.replace('_', ' ')} (Spot: {fmt(data?.underlyingSpots[sym])})
                            </option>
                          ))}
                        </select>

                        <select
                          value={effectiveStratExp}
                          onChange={(e) => {
                            setStratExpiry(e.target.value);
                            setStrategyLegs([]);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-black/50 border border-white/10 text-zinc-200 tabular-nums"
                        >
                          {stratExpiries.map((exp) => (
                            <option key={exp} value={exp}>
                              Expiry {exp}
                            </option>
                          ))}
                        </select>

                        <span className="px-2.5 py-1 rounded bg-white/5 text-zinc-300 tabular-nums">
                          Spot: <strong className="text-amber-300">{fmt(stratSpot)} IRR</strong>
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={addSpotLegToStrategy}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-400/15 border border-amber-400/30 text-amber-300 hover:bg-amber-400/25 transition"
                        >
                          + Add Spot Leg
                        </button>
                        <button
                          onClick={() => setStrategyLegs([])}
                          className="px-2.5 py-1.5 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:text-white transition"
                        >
                          Clear Legs
                        </button>
                      </div>
                    </div>

                    {/* 1-Click Presets */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
                      <span className="text-zinc-500 text-[11px] mr-1">1-Click Presets:</span>
                      {(
                        [
                          { id: 'COVERED_CALL', label: 'Covered Call' },
                          { id: 'BULL_CALL', label: 'Bull Call Spread' },
                          { id: 'PROTECTIVE_PUT', label: 'Protective Put' },
                          { id: 'BEAR_PUT', label: 'Bear Put Spread' },
                          { id: 'LONG_STRADDLE', label: 'Long Straddle' },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          onClick={() => applyPreset(p.id)}
                          className="px-2.5 py-1 rounded-md bg-black/40 border border-white/10 text-zinc-300 hover:text-white hover:border-amber-400/40 transition text-[11px]"
                        >
                          {p.label}
                        </button>
                      ))}

                      <div className="ml-auto flex items-center gap-2 text-[11px] text-zinc-400">
                        <span>T+0 IV Shock: {ivShockPct >= 0 ? `+${ivShockPct}` : ivShockPct}%</span>
                        <input
                          type="range"
                          min={-25}
                          max={25}
                          step={1}
                          value={ivShockPct}
                          onChange={(e) => setIvShockPct(Number(e.target.value))}
                          className="w-24 accent-sky-400"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Payoff & T+0 Chart */}
                  <div className="rounded-xl border border-white/10 bg-[#12161E] p-4">
                    <PayoffChart evaluation={strategyEval} currentSpot={stratSpot} />
                  </div>

                  {/* Risk, Margin & Portfolio Greeks KPI Grid */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs tabular-nums">
                    <div className="p-3 rounded-xl border border-white/10 bg-[#12161E]">
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                        Net Cash Flow (incl. fees)
                      </div>
                      <div
                        className={`text-sm font-semibold mt-1 ${
                          strategyEval.netCashFlow >= 0 ? 'text-emerald-400' : 'text-rose-300'
                        }`}
                      >
                        {strategyEval.netCashFlow >= 0 ? '+' : ''}
                        {fmt(strategyEval.netCashFlow)} IRR
                      </div>
                      <div className="text-[10px] text-zinc-500 mt-0.5">
                        Fees: {fmt(strategyEval.totalFees)} IRR
                      </div>
                    </div>

                    <div className="p-3 rounded-xl border border-white/10 bg-[#12161E]">
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                        Max Profit / Max Loss
                      </div>
                      <div className="text-sm font-semibold mt-1 text-emerald-400">
                        {strategyEval.unboundedUpside ? 'Unlimited' : `+${fmt(strategyEval.maxProfit)}`}
                      </div>
                      <div className="text-[11px] text-rose-400 mt-0.5">
                        Loss:{' '}
                        {strategyEval.unboundedDownside ? 'Unlimited' : fmt(strategyEval.maxLoss)}
                      </div>
                    </div>

                    <div className="p-3 rounded-xl border border-white/10 bg-[#12161E]">
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                        Est. IME Margin (α = {marginAlphaPct}%)
                      </div>
                      <div className="text-sm font-semibold mt-1 text-amber-300">
                        {fmt(strategyEval.estimatedMarginIrr)} IRR
                      </div>
                      <div className="text-[10px] text-zinc-500 mt-0.5">
                        Total Capital: {fmt(strategyEval.capitalAtRiskIrr)} IRR
                      </div>
                    </div>

                    <div className="p-3 rounded-xl border border-white/10 bg-[#12161E]">
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                        Net Portfolio Greeks
                      </div>
                      <div className="text-[11px] text-zinc-200 mt-1 space-y-0.5">
                        <div>
                          Δ: <strong>{fmt(strategyEval.netDelta, 1)}</strong> · Θ:{' '}
                          <strong className="text-rose-300">
                            {fmt(strategyEval.netThetaDay, 0)}/d
                          </strong>
                        </div>
                        <div>
                          ν: <strong>{fmt(strategyEval.netVega1Pct, 0)}</strong> · BE:{' '}
                          <strong className="text-sky-300">
                            {strategyEval.breakevens.length > 0
                              ? strategyEval.breakevens.map((b) => fmt(b)).join(', ')
                              : '—'}
                          </strong>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Active Legs Editor + Quick Contract Picker */}
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
                    <div className="lg:col-span-2 rounded-xl border border-white/10 bg-[#12161E] overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-white/10 bg-white/[0.02] font-medium text-zinc-300">
                        Active Strategy Legs ({strategyLegs.length})
                      </div>
                      {strategyLegs.length === 0 ? (
                        <div className="p-6 text-center text-zinc-500">
                          Click a 1-Click Preset above or add contracts from the right panel.
                        </div>
                      ) : (
                        <table className="w-full tabular-nums border-collapse">
                          <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/10">
                            <tr>
                              <th className="py-2 px-3 text-left">Side</th>
                              <th className="py-2 px-3 text-left">Instrument</th>
                              <th className="py-2 px-3 text-right">Qty</th>
                              <th className="py-2 px-3 text-right">Mult</th>
                              <th className="py-2 px-3 text-right">Entry Price</th>
                              <th className="py-2 px-3 text-right"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/5">
                            {strategyLegs.map((leg) => (
                              <tr key={leg.id}>
                                <td className="py-2 px-3">
                                  <button
                                    onClick={() =>
                                      setStrategyLegs((prev) =>
                                        prev.map((l) =>
                                          l.id === leg.id
                                            ? { ...l, side: l.side === 'BUY' ? 'SELL' : 'BUY' }
                                            : l
                                        )
                                      )
                                    }
                                    className={`px-2 py-0.5 rounded font-semibold text-[10px] ${
                                      leg.side === 'BUY'
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : 'bg-rose-500/20 text-rose-300'
                                    }`}
                                  >
                                    {leg.side}
                                  </button>
                                </td>
                                <td className="py-2 px-3 font-mono text-[11px] text-white">
                                  {leg.symbol}
                                  {leg.strike ? (
                                    <span className="text-zinc-400 font-sans ml-1.5">
                                      ({leg.optionType} {fmt(leg.strike)})
                                    </span>
                                  ) : null}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <input
                                    type="number"
                                    min={1}
                                    value={leg.quantity}
                                    onChange={(e) =>
                                      setStrategyLegs((prev) =>
                                        prev.map((l) =>
                                          l.id === leg.id
                                            ? { ...l, quantity: Math.max(1, Number(e.target.value)) }
                                            : l
                                        )
                                      )
                                    }
                                    className="w-14 px-1.5 py-0.5 rounded bg-black/50 border border-white/10 text-right text-white"
                                  />
                                </td>
                                <td className="py-2 px-3 text-right text-zinc-400">
                                  {fmt(leg.contractSize)}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <input
                                    type="number"
                                    value={leg.entryPrice}
                                    onChange={(e) =>
                                      setStrategyLegs((prev) =>
                                        prev.map((l) =>
                                          l.id === leg.id
                                            ? { ...l, entryPrice: Math.max(0, Number(e.target.value)) }
                                            : l
                                        )
                                      )
                                    }
                                    className="w-24 px-1.5 py-0.5 rounded bg-black/50 border border-white/10 text-right text-white"
                                  />
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <button
                                    onClick={() =>
                                      setStrategyLegs((prev) => prev.filter((l) => l.id !== leg.id))
                                    }
                                    className="text-zinc-500 hover:text-rose-400"
                                  >
                                    ✕
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>

                    {/* Quick Add from Live Chain */}
                    <div className="rounded-xl border border-white/10 bg-[#12161E] overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-white/10 bg-white/[0.02] font-medium text-zinc-300">
                        Add Live Option ({stratPool.length})
                      </div>
                      <div className="max-h-64 overflow-y-auto divide-y divide-white/5">
                        {stratPool.map((c) => (
                          <div
                            key={c.symbol}
                            className="px-3 py-2 flex items-center justify-between gap-2 tabular-nums hover:bg-white/[0.03]"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-[11px] text-white truncate">
                                {c.symbol}
                              </div>
                              <div className="text-[10px] text-zinc-400">
                                {c.optionType} K={fmt(c.strike)} · P={fmt(getLegQuotePrice(c, 'BUY'))}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => addOptionToStrategy(c, 'BUY')}
                                className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 text-[10px]"
                              >
                                +B
                              </button>
                              <button
                                onClick={() => addOptionToStrategy(c, 'SELL')}
                                className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 text-[10px]"
                              >
                                +S
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 5: Breeden-Litzenberger Density & Iranian Gold/FX Macro Lab */}
              {activeTab === 'DENSITY' && (
                <div className="space-y-4">
                  {/* Part A: Breeden-Litzenberger Risk-Neutral Density */}
                  <div className="rounded-xl border border-white/10 bg-[#12161E] p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Risk-Neutral Probability Density (Breeden–Litzenberger)
                        </h2>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Market-implied terminal price distribution extracted from the Black-76 Volatility Smile
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {volSlices.length > 0 && activeSlice && (
                          <select
                            value={`${activeSlice.underlying}|${activeSlice.expirationDate}`}
                            onChange={(e) => setActiveSliceId(e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg bg-black/50 border border-white/10 text-zinc-200"
                          >
                            {volSlices.map((s) => (
                              <option
                                key={`${s.underlying}|${s.expirationDate}`}
                                value={`${s.underlying}|${s.expirationDate}`}
                              >
                                {s.underlying.replace('_', ' ')} · {s.expirationDate} ({s.dte}d)
                              </option>
                            ))}
                          </select>
                        )}

                        <div className="flex items-center gap-1.5 bg-black/40 border border-white/10 rounded-lg px-2.5 py-1">
                          <span className="text-zinc-400 text-[11px]">Target IRR:</span>
                          <input
                            type="text"
                            placeholder={rndResult ? String(Math.round(rndResult.spot * 1.1)) : 'Target'}
                            value={targetPriceInput}
                            onChange={(e) => setTargetPriceInput(e.target.value)}
                            className="w-24 bg-transparent text-right tabular-nums text-white outline-none text-xs"
                          />
                          {targetProbPct != null && (
                            <span className="text-rose-400 font-semibold tabular-nums ml-1">
                              P&gt;T: {targetProbPct.toFixed(1)}%
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {rndResult ? (
                      <>
                        <DensityChart rnd={rndResult} targetPrice={parsedTarget} />

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs tabular-nums pt-2">
                          <div className="p-3 rounded-lg bg-black/30 border border-white/5">
                            <div className="text-[10px] uppercase text-zinc-500">
                              Most Likely (Mode) / Mean
                            </div>
                            <div className="text-sm font-semibold text-emerald-400 mt-1">
                              {fmt(rndResult.mode)} IRR
                            </div>
                            <div className="text-[10px] text-zinc-400 mt-0.5">
                              Mean (Fwd): {fmt(rndResult.mean)}
                            </div>
                          </div>

                          <div className="p-3 rounded-lg bg-black/30 border border-white/5">
                            <div className="text-[10px] uppercase text-zinc-500">
                              68% &amp; 90% Implied Ranges
                            </div>
                            <div className="text-[11px] font-medium text-amber-300 mt-1">
                              68%: {fmt(rndResult.p16)} – {fmt(rndResult.p84)}
                            </div>
                            <div className="text-[10px] text-zinc-400 mt-0.5">
                              90%: {fmt(rndResult.p10)} – {fmt(rndResult.p90)}
                            </div>
                          </div>

                          <div className="p-3 rounded-lg bg-black/30 border border-white/5">
                            <div className="text-[10px] uppercase text-zinc-500">
                              Directional &amp; Tail Probabilities
                            </div>
                            <div className="text-[11px] text-zinc-200 mt-1">
                              P(&gt; Spot):{' '}
                              <strong className="text-emerald-400">
                                {rndResult.probAboveSpotPct.toFixed(1)}%
                              </strong>
                            </div>
                            <div className="text-[10px] text-zinc-400 mt-0.5">
                              P(+10%): {rndResult.probUp10Pct.toFixed(1)}% · P(-10%):{' '}
                              {rndResult.probDown10Pct.toFixed(1)}%
                            </div>
                          </div>

                          <div className="p-3 rounded-lg bg-black/30 border border-white/5">
                            <div className="text-[10px] uppercase text-zinc-500">
                              Distribution Shape
                            </div>
                            <div className="text-[11px] text-zinc-200 mt-1">
                              Skewness:{' '}
                              <strong
                                className={
                                  rndResult.skewness > 0 ? 'text-emerald-400' : 'text-rose-400'
                                }
                              >
                                {rndResult.skewness >= 0 ? '+' : ''}
                                {rndResult.skewness.toFixed(2)}
                              </strong>
                            </div>
                            <div className="text-[10px] text-zinc-400 mt-0.5">
                              Excess Kurtosis: {rndResult.excessKurtosis.toFixed(2)}
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="p-8 text-center text-xs text-zinc-400">
                        No active volatility slice available to compute Risk-Neutral Density.
                      </div>
                    )}
                  </div>

                  {/* Part B: Iranian Gold Coin Bubble & USD/IRR Decomposition */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                    <div className="rounded-xl border border-white/10 bg-[#12161E] p-4 space-y-3 tabular-nums">
                      <div>
                        <h3 className="text-sm font-semibold text-white">
                          Gold &amp; USD/IRR Implied Decomposition
                        </h3>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Live separation of Global Gold (XAU/USD), FX (USD/IRR), and Domestic Bubble
                        </p>
                      </div>

                      <div className="space-y-2 pt-1">
                        <div className="flex justify-between py-1.5 border-b border-white/5">
                          <span className="text-zinc-400">Global Gold Spot (XAU/USD)</span>
                          <span className="font-semibold text-amber-300">
                            ${fmt(macroDecomp.xauUsd, 2)} / oz
                          </span>
                        </div>
                        <div className="flex justify-between py-1.5 border-b border-white/5">
                          <span className="text-zinc-400">Free-Market Dollar (USD/IRR)</span>
                          <span className="font-semibold text-white">
                            {fmt(macroDecomp.usdIrr)} IRR
                          </span>
                        </div>
                        <div className="flex justify-between py-1.5 border-b border-white/5">
                          <span className="text-zinc-400">Gold Coin Market vs Intrinsic</span>
                          <span>
                            <strong className="text-white">{fmt(macroDecomp.coinSpot)}</strong>{' '}
                            <span className="text-zinc-500">vs</span>{' '}
                            <span className="text-zinc-300">{fmt(macroDecomp.coinIntrinsicIrr)}</span>
                          </span>
                        </div>
                        <div className="flex justify-between py-1.5 border-b border-white/5">
                          <span className="text-zinc-400">Coin Bubble Premium</span>
                          <span
                            className={`font-semibold ${
                              macroDecomp.coinBubblePct != null && macroDecomp.coinBubblePct > 15
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                            }`}
                          >
                            {macroDecomp.coinBubblePct != null
                              ? `${macroDecomp.coinBubblePct.toFixed(2)}% (${fmt(macroDecomp.coinBubbleIrr)} IRR)`
                              : '—'}
                          </span>
                        </div>
                        <div className="flex justify-between py-1.5 border-b border-white/5">
                          <span className="text-zinc-400">Implied USD/IRR in Gold Coin</span>
                          <span className="font-medium text-sky-300">
                            {fmt(macroDecomp.impliedUsdInCoin)} IRR
                          </span>
                        </div>
                        <div className="flex justify-between py-1.5">
                          <span className="text-zinc-400">
                            Implied USD/IRR in Gold Bar ({macroDecomp.barUnitLabel})
                          </span>
                          <span className="font-medium text-sky-300">
                            {fmt(macroDecomp.impliedUsdInBar)} IRR
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* 2D XAU/USD x USD/IRR Shock Matrix */}
                    <div className="rounded-xl border border-white/10 bg-[#12161E] p-4 space-y-3 tabular-nums">
                      <div>
                        <h3 className="text-sm font-semibold text-white">
                          XAU/USD × USD/IRR Fair-Value Shock Matrix
                        </h3>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Net IRR gold move (%) under combined global gold and FX shocks
                        </p>
                      </div>

                      <table className="w-full text-[11px] border-collapse">
                        <thead>
                          <tr className="text-zinc-400 border-b border-white/10">
                            <th className="py-2 px-2 text-left">USD/IRR \ XAU</th>
                            {[-10, -5, 0, 5, 10].map((xauShock) => (
                              <th key={xauShock} className="py-2 px-2 text-right">
                                {xauShock >= 0 ? `+${xauShock}%` : `${xauShock}%`}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {[-10, -5, 0, 5, 10].map((fxShock) => (
                            <tr key={fxShock}>
                              <td className="py-2 px-2 font-medium text-zinc-300">
                                {fxShock >= 0 ? `+${fxShock}%` : `${fxShock}%`}
                              </td>
                              {[-10, -5, 0, 5, 10].map((xauShock) => {
                                const netPct =
                                  ((1 + fxShock / 100) * (1 + xauShock / 100) - 1) * 100;
                                return (
                                  <td
                                    key={xauShock}
                                    className={`py-2 px-2 text-right font-medium ${
                                      netPct > 0.1
                                        ? 'text-emerald-400'
                                        : netPct < -0.1
                                          ? 'text-rose-400'
                                          : 'text-zinc-400'
                                    }`}
                                  >
                                    {netPct >= 0 ? `+${netPct.toFixed(1)}%` : `${netPct.toFixed(1)}%`}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
              {/* Step 6: Live Akhza Treasury Yield Curve */}
              {activeTab === 'CURVE' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-white/10 bg-[#12161E] p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Live Akhza Treasury Yield Curve (TSETMC)
                        </h2>
                        <p className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
                          Status:{' '}
                          <strong
                            className={
                              yieldCurve?.status === 'LIVE'
                                ? 'text-emerald-400'
                                : 'text-amber-300'
                            }
                          >
                            {yieldCurve?.status ?? 'LOADING'}
                          </strong>
                          {yieldCurve?.benchmarkYtmPct != null && (
                            <>
                              {' '}· Mid-Curve Benchmark:{' '}
                              <strong className="text-emerald-300">
                                {yieldCurve.benchmarkYtmPct.toFixed(2)}% EAR
                              </strong>
                            </>
                          )}
                          {yieldCurve?.error && (
                            <span className="text-zinc-500 ml-2">({yieldCurve.error})</span>
                          )}
                        </p>
                      </div>
                      <span className="text-[11px] text-zinc-500 tabular-nums">
                        Face Value: 1,000,000 IRR · Auto-interpolated per option DTE
                      </span>
                    </div>

                    <YieldCurveChart points={yieldCurve?.points ?? []} />
                  </div>

                  <div className="rounded-xl border border-white/10 bg-[#12161E] overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-white/10 bg-white/[0.02] text-xs font-medium text-zinc-300">
                      Active Akhza Bills ({yieldCurve?.points.length ?? 0})
                    </div>
                    {!yieldCurve || yieldCurve.points.length === 0 ? (
                      <div className="p-8 text-center text-xs text-zinc-400">
                        No live Akhza bills loaded yet. Manual Fallback YTM ({akhzaEarPct}%) is currently used across pricing tabs.
                      </div>
                    ) : (
                      <table className="w-full text-xs tabular-nums border-collapse">
                        <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/10">
                          <tr>
                            <th className="py-2.5 px-3 text-left">TSETMC InsCode</th>
                            <th className="py-2.5 px-3 text-left">Maturity Date</th>
                            <th className="py-2.5 px-3 text-right">DTE</th>
                            <th className="py-2.5 px-3 text-right">Price (IRR)</th>
                            <th className="py-2.5 px-3 text-right">Source</th>
                            <th className="py-2.5 px-3 text-right">YTM (EAR)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {yieldCurve.points.map((pt) => (
                            <tr key={pt.insCode} className="hover:bg-white/[0.03]">
                              <td className="py-2 px-3 font-mono text-white">{pt.insCode}</td>
                              <td className="py-2 px-3 text-zinc-300">{pt.maturityDate}</td>
                              <td className="py-2 px-3 text-right">{pt.dte}d</td>
                              <td className="py-2 px-3 text-right">{fmt(pt.price)}</td>
                              <td className="py-2 px-3 text-right text-zinc-400">{pt.priceSource}</td>
                              <td className="py-2 px-3 text-right font-semibold text-emerald-400">
                                {pt.ytmEarPct.toFixed(2)}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </main>

        {/* Contract & Greeks Inspector Drawer */}
        {activeTab === 'CHAIN' && selectedContract && activeMetrics && (
          <aside className="w-80 border-l border-white/10 bg-[#141820] p-4 text-xs flex flex-col gap-4 overflow-y-auto">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold font-mono text-white">
                  {selectedContract.symbol}
                </h3>
                <p className="text-zinc-400 mt-0.5">
                  {selectedContract.optionType} · Strike {fmt(selectedContract.strike)} IRR · {selectedContract.expirationDate}
                </p>
              </div>
              <button
                onClick={() => setSelectedContract(null)}
                className="text-zinc-500 hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25">
              <div className="text-[10px] uppercase tracking-wider text-amber-300/80 font-semibold">
                Underlying Fund
              </div>
              <div className="text-xs font-semibold text-white mt-0.5">
                {getFundFullName(selectedContract.underlyingSymbol)}
              </div>
              <div className="text-[10px] text-zinc-400 mt-0.5 tabular-nums flex items-center justify-between">
                <span>Ticker: {selectedContract.underlyingSymbol.replace('_', ' ')}</span>
                <span>Spot: {fmt(data?.underlyingSpots[selectedContract.underlyingSymbol])} IRR</span>
              </div>
            </div>

            {/* Quick Send to Step 4 Strategy Builder */}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => addOptionToStrategy(selectedContract, 'BUY')}
                className="py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 font-medium hover:bg-emerald-500/30 transition"
              >
                + Buy in Strategy
              </button>
              <button
                onClick={() => addOptionToStrategy(selectedContract, 'SELL')}
                className="py-1.5 rounded-lg bg-rose-500/20 border border-rose-500/30 text-rose-300 font-medium hover:bg-rose-500/30 transition"
              >
                + Sell in Strategy
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 tabular-nums">
              <div className="p-2.5 rounded-lg bg-black/30 border border-white/5">
                <div className="text-zinc-500 text-[10px]">Microprice</div>
                <div className="text-sm font-semibold mt-0.5">
                  {fmt(activeMetrics.microprice)}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-black/30 border border-white/5">
                <div className="text-zinc-500 text-[10px]">Last Traded</div>
                <div className="text-sm font-semibold mt-0.5">
                  {fmt(selectedContract.lastPrice)}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-black/30 border border-white/5">
                <div className="text-zinc-500 text-[10px]">Relative Spread</div>
                <div className="text-sm font-semibold mt-0.5">
                  {activeMetrics.relativeSpreadPct != null
                    ? `${activeMetrics.relativeSpreadPct.toFixed(2)}%`
                    : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-black/30 border border-white/5">
                <div className="text-zinc-500 text-[10px]">Open Interest / Vol</div>
                <div className="text-sm font-semibold mt-0.5">
                  {fmt(selectedContract.openInterest)} / {fmt(selectedContract.dayVolume)}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-2 tabular-nums">
              <div className="text-[10px] uppercase tracking-wider text-amber-300 font-semibold">
                Black-76 Implied Vol &amp; Greeks
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Implied Vol (σ)</span>
                <span className="font-semibold text-amber-300">
                  {activeGreeks?.ivPct != null ? `${activeGreeks.ivPct.toFixed(2)}%` : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Delta (Δ)</span>
                <span>{activeGreeks?.delta != null ? activeGreeks.delta.toFixed(4) : '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Gamma (Γ)</span>
                <span>
                  {activeGreeks?.gamma != null ? activeGreeks.gamma.toExponential(2) : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Vega (per +1% IV)</span>
                <span>{fmt(activeGreeks?.vega1Pct, 1)} IRR</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Theta (per day)</span>
                <span className="text-rose-300">
                  {activeGreeks?.thetaDay != null ? `${fmt(activeGreeks.thetaDay, 1)} IRR` : '—'}
                </span>
              </div>
              <div className="flex justify-between border-t border-white/10 pt-2">
                <span className="text-zinc-400">Forward (F)</span>
                <span>{fmt(activeGreeks?.forward)} IRR</span>
              </div>
            </div>
          </aside>
        )}

        {/* Parity Execution Ticket Inspector */}
        {activeTab === 'PARITY' && selectedParity && (
          <aside className="w-80 border-l border-white/10 bg-[#141820] p-4 text-xs flex flex-col gap-4 overflow-y-auto">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {selectedParity.underlying.replace('_', ' ')} · K = {fmt(selectedParity.strike)}
                </h3>
                <p className="text-zinc-400 mt-0.5">
                  Expiry {selectedParity.expirationDate} ({selectedParity.dte}d) · {selectedParity.quoteMode}
                </p>
              </div>
              <button
                onClick={() => setSelectedParity(null)}
                className="text-zinc-500 hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25">
              <div className="text-[10px] uppercase tracking-wider text-amber-300/80 font-semibold">
                Underlying Fund
              </div>
              <div className="text-xs font-semibold text-white mt-0.5">
                {getFundFullName(selectedParity.underlying)}
              </div>
              <div className="text-[10px] text-zinc-400 mt-0.5 tabular-nums flex items-center justify-between">
                <span>Ticker: {selectedParity.underlying.replace('_', ' ')}</span>
                <span>Spot: {fmt(selectedParity.spot)} IRR</span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-2 tabular-nums">
              <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-semibold">
                Conversion Ticket (3 Legs)
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">
                  1. Buy Spot ({selectedParity.underlying.replace('_', ' ')})
                </span>
                <span className="text-rose-300">-{fmt(selectedParity.spot)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">2. Sell Call ({selectedParity.call.symbol})</span>
                <span className="text-emerald-300">+{fmt(selectedParity.callBid)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">3. Buy Put ({selectedParity.put.symbol})</span>
                <span className="text-rose-300">-{fmt(selectedParity.putAsk)}</span>
              </div>
              <div className="border-t border-white/10 pt-2 flex justify-between font-semibold">
                <span>Net Cost (incl. fees)</span>
                <span>{fmt(selectedParity.convCost)} IRR</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Guaranteed Payoff (K)</span>
                <span className="text-white">{fmt(selectedParity.strike)} IRR</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Net Yield (EAR / Cont.)</span>
                <span className="text-emerald-400 font-semibold">
                  {selectedParity.convYieldEarPct?.toFixed(2)}% /{' '}
                  {selectedParity.convYieldContPct?.toFixed(2)}%
                </span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-2 tabular-nums">
              <div className="text-[10px] uppercase tracking-wider text-sky-400 font-semibold">
                Synthetic Upgrade (For Spot Holders)
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Cash Freed Today</span>
                <span>{fmt(selectedParity.revCashFreed)} IRR</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Implied Borrow (EAR)</span>
                <span>
                  {selectedParity.revImpliedBorrowEarPct != null
                    ? `${selectedParity.revImpliedBorrowEarPct.toFixed(2)}%`
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between font-semibold">
                <span className="text-zinc-400">Net Bonus at Expiry</span>
                <span
                  className={
                    selectedParity.revBonusAtExpiryIrr > 0
                      ? 'text-sky-400'
                      : 'text-zinc-400'
                  }
                >
                  {fmt(selectedParity.revBonusAtExpiryIrr)} IRR
                </span>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
