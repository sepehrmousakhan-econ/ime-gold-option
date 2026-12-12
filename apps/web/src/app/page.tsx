'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ChainResponse, OptionContractQuote } from '@/types/market';
import { computeCoinBubble, computeMicrostructure } from '@/lib/microstructure';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

const fmt = (n: number | null | undefined, digits = 0) =>
  n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: digits });

export default function TradingTerminal() {
  const [data, setData] = useState<ChainResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assetFilter, setAssetFilter] = useState<'ALL' | 'COIN' | 'ETF'>('ALL');
  const [selectedUnderlying, setSelectedUnderlying] = useState<string>('ALL');
  const [selectedExp, setSelectedExp] = useState<string>('ALL');
  const [maxSpreadPct, setMaxSpreadPct] = useState<number>(8);
  const [liquidOnly, setLiquidOnly] = useState<boolean>(false);
  const [selectedContract, setSelectedContract] = useState<OptionContractQuote | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/v1/chain`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: ChainResponse = await res.json();
        if (active) {
          setData(json);
          setError(null);
          setNowMs(Date.now());
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'Feed unreachable');
      }
    };
    load();
    const id = setInterval(load, 10_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const underlyings = useMemo(() => {
    if (!data) return [];
    const filtered = data.contracts.filter(
      (c) => assetFilter === 'ALL' || c.assetClass === assetFilter
    );
    return Array.from(new Set(filtered.map((c) => c.underlyingSymbol))).sort();
  }, [data, assetFilter]);

  const expirations = useMemo(() => {
    if (!data) return [];
    const filtered = data.contracts.filter(
      (c) =>
        (assetFilter === 'ALL' || c.assetClass === assetFilter) &&
        (selectedUnderlying === 'ALL' || c.underlyingSymbol === selectedUnderlying)
    );
    return Array.from(new Set(filtered.map((c) => c.expirationDate))).sort();
  }, [data, assetFilter, selectedUnderlying]);

  // Group into T-layout rows keyed by (underlying + exp + strike)
  const strikeRows = useMemo(() => {
    if (!data) return [];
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

    for (const c of data.contracts) {
      if (assetFilter !== 'ALL' && c.assetClass !== assetFilter) continue;
      if (selectedUnderlying !== 'ALL' && c.underlyingSymbol !== selectedUnderlying) continue;
      if (selectedExp !== 'ALL' && c.expirationDate !== selectedExp) continue;

      const key = `${c.underlyingSymbol}|${c.expirationDate}|${c.strike}`;
      const existing = map.get(key) || {
        underlying: c.underlyingSymbol,
        exp: c.expirationDate,
        dte: c.dteCalendar,
        strike: c.strike,
      };
      if (c.optionType === 'CALL') existing.call = c;
      else existing.put = c;
      map.set(key, existing);
    }

    return Array.from(map.values())
      .filter((row) => {
        if (!liquidOnly) return true;
        const cOk =
          row.call &&
          computeMicrostructure(row.call, nowMs, maxSpreadPct).liquidityStatus === 'LIQUID';
        const pOk =
          row.put &&
          computeMicrostructure(row.put, nowMs, maxSpreadPct).liquidityStatus === 'LIQUID';
        return Boolean(cOk || pOk);
      })
      .sort((a, b) => a.strike - b.strike);
  }, [data, assetFilter, selectedUnderlying, selectedExp, liquidOnly, maxSpreadPct, nowMs]);

  // Compute live Coin Bubble if a Coin underlying spot + macro feeds exist
  const coinBubble = useMemo(() => {
    if (!data?.macro.xauUsd || !data?.macro.usdIrr) return null;
    const coinEntry = Object.entries(data.underlyingSpots).find(([sym]) =>
      sym.includes('سکه')
    );
    if (!coinEntry) return null;
    return computeCoinBubble(coinEntry[1], data.macro.xauUsd, data.macro.usdIrr);
  }, [data]);

  const activeMetrics = selectedContract
    ? computeMicrostructure(selectedContract, nowMs, maxSpreadPct)
    : null;

  return (
    <div className="min-h-screen bg-[#0B0D10] text-zinc-100 flex flex-col font-sans antialiased">
      {/* macOS Top Telemetry Bar */}
      <header className="h-12 px-4 border-b border-white/10 bg-[#11141B]/80 backdrop-blur-xl flex items-center justify-between text-xs sticky top-0 z-20">
        <div className="flex items-center gap-3">
          <span className="font-semibold tracking-tight text-sm text-white">
            IME Gold Desk
          </span>
          <span
            className={`px-2 py-0.5 rounded-full font-medium ${
              error
                ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
            }`}
          >
            {error ? 'OFFLINE (NO SYNTHETIC DATA)' : 'LIVE REAL FEED'}
          </span>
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
        {/* Left Translucent Sidebar */}
        <aside className="w-60 border-r border-white/10 bg-[#12151C]/75 backdrop-blur-xl p-4 flex flex-col gap-5 text-xs">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-2">
              Asset Class
            </p>
            <div className="grid grid-cols-3 gap-1 bg-black/40 p-1 rounded-lg border border-white/5">
              {(['ALL', 'COIN', 'ETF'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => {
                    setAssetFilter(t);
                    setSelectedUnderlying('ALL');
                    setSelectedExp('ALL');
                  }}
                  className={`py-1.5 rounded-md font-medium transition ${
                    assetFilter === t
                      ? 'bg-zinc-700/80 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-2">
              Hard Liquidity Gate (τ = {maxSpreadPct}%)
            </p>
            <input
              type="range"
              min={2}
              max={20}
              step={1}
              value={maxSpreadPct}
              onChange={(e) => setMaxSpreadPct(Number(e.target.value))}
              className="w-full accent-amber-400"
            />
            <label className="mt-2 flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={liquidOnly}
                onChange={(e) => setLiquidOnly(e.target.checked)}
                className="rounded accent-amber-400"
              />
              Hide illiquid &amp; empty quotes
            </label>
          </div>

          <div className="flex-1 overflow-y-auto">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-2">
              Underlyings ({underlyings.length})
            </p>
            <div className="flex flex-col gap-1">
              <button
                onClick={() => setSelectedUnderlying('ALL')}
                className={`text-left px-2.5 py-1.5 rounded-md ${
                  selectedUnderlying === 'ALL'
                    ? 'bg-white/10 text-white'
                    : 'text-zinc-400 hover:bg-white/5'
                }`}
              >
                All Gold Underlyings
              </button>
              {underlyings.map((u) => (
                <button
                  key={u}
                  onClick={() => setSelectedUnderlying(u)}
                  className={`text-left px-2.5 py-1.5 rounded-md flex justify-between tabular-nums ${
                    selectedUnderlying === u
                      ? 'bg-white/10 text-white'
                      : 'text-zinc-400 hover:bg-white/5'
                  }`}
                >
                  <span className="truncate">{u}</span>
                  <span className="text-zinc-500">{fmt(data?.underlyingSpots[u])}</span>
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Center T-Layout Option Chain */}
        <main className="flex-1 overflow-auto p-4">
          {error ? (
            <div className="h-full flex items-center justify-center">
              <div className="max-w-md text-center p-6 rounded-2xl bg-[#141820] border border-white/10">
                <h2 className="text-sm font-semibold text-white mb-2">
                  Waiting for Real IME / TSETMC Feed
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Could not reach <code className="text-amber-300">{API_BASE}</code> ({error}).
                  Start your local FastAPI ingestor and tunnel to stream live Iranian market quotes.
                  Synthetic data is permanently disabled.
                </p>
              </div>
            </div>
          ) : (
            <>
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

              <div className="rounded-xl border border-white/10 bg-[#12161E] overflow-hidden">
                <table className="w-full text-xs tabular-nums border-collapse">
                  <thead className="bg-white/[0.03] text-zinc-400 border-b border-white/10">
                    <tr>
                      <th className="py-2.5 px-2 text-left">Call Status</th>
                      <th className="py-2.5 px-2 text-right">Bid</th>
                      <th className="py-2.5 px-2 text-right">Ask</th>
                      <th className="py-2.5 px-2 text-right">Microprice</th>
                      <th className="py-2.5 px-3 text-center bg-white/[0.04] text-white">
                        Strike (IRR)
                      </th>
                      <th className="py-2.5 px-2 text-right">Microprice</th>
                      <th className="py-2.5 px-2 text-right">Bid</th>
                      <th className="py-2.5 px-2 text-right">Ask</th>
                      <th className="py-2.5 px-2 text-right">Put Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {strikeRows.map((row) => {
                      const cm = row.call
                        ? computeMicrostructure(row.call, nowMs, maxSpreadPct)
                        : null;
                      const pm = row.put
                        ? computeMicrostructure(row.put, nowMs, maxSpreadPct)
                        : null;

                      return (
                        <tr
                          key={`${row.underlying}-${row.exp}-${row.strike}`}
                          className="hover:bg-white/[0.03] transition"
                        >
                          <td
                            onClick={() => row.call && setSelectedContract(row.call)}
                            className="py-2 px-2 cursor-pointer"
                          >
                            {cm ? (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] ${
                                  cm.liquidityStatus === 'LIQUID'
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : 'bg-amber-500/10 text-amber-400/80'
                                }`}
                              >
                                {cm.liquidityStatus}
                              </span>
                            ) : (
                              '—'
                            )}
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
                            className="py-2 px-2 text-right text-zinc-200 cursor-pointer"
                          >
                            {fmt(cm?.microprice)}
                          </td>

                          <td className="py-2 px-3 text-center font-semibold bg-white/[0.03] text-white">
                            {fmt(row.strike)}
                            <div className="text-[10px] font-normal text-zinc-500">
                              {row.underlying} · {row.dte}d
                            </div>
                          </td>

                          <td
                            onClick={() => row.put && setSelectedContract(row.put)}
                            className="py-2 px-2 text-right text-zinc-200 cursor-pointer"
                          >
                            {fmt(pm?.microprice)}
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
                            className="py-2 px-2 text-right cursor-pointer"
                          >
                            {pm ? (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] ${
                                  pm.liquidityStatus === 'LIQUID'
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : 'bg-amber-500/10 text-amber-400/80'
                                }`}
                              >
                                {pm.liquidityStatus}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </main>

        {/* Right macOS Inspector Drawer */}
        {selectedContract && activeMetrics && (
          <aside className="w-80 border-l border-white/10 bg-[#141820] p-4 text-xs flex flex-col gap-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {selectedContract.symbol}
                </h3>
                <p className="text-zinc-400 mt-0.5">
                  {selectedContract.assetClass} · {selectedContract.optionType} · Strike{' '}
                  {fmt(selectedContract.strike)}
                </p>
              </div>
              <button
                onClick={() => setSelectedContract(null)}
                className="text-zinc-500 hover:text-white"
              >
                ✕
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
                <div className="text-zinc-500 text-[10px]">Relative Spread</div>
                <div className="text-sm font-semibold mt-0.5">
                  {activeMetrics.relativeSpreadPct != null
                    ? `${activeMetrics.relativeSpreadPct.toFixed(2)}%`
                    : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-black/30 border border-white/5">
                <div className="text-zinc-500 text-[10px]">Order Book Imbalance</div>
                <div className="text-sm font-semibold mt-0.5">
                  {activeMetrics.orderBookImbalance != null
                    ? activeMetrics.orderBookImbalance.toFixed(2)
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

            <div className="text-[11px] text-zinc-400 space-y-1 border-t border-white/10 pt-3 tabular-nums">
              <div className="flex justify-between">
                <span>Last Traded Price</span>
                <span className="text-zinc-200">{fmt(selectedContract.lastPrice)}</span>
              </div>
              <div className="flex justify-between">
                <span>Contract Size</span>
                <span className="text-zinc-200">{fmt(selectedContract.contractSize)}</span>
              </div>
              <div className="flex justify-between">
                <span>DTE (Calendar)</span>
                <span className="text-zinc-200">{selectedContract.dteCalendar} days</span>
              </div>
              <div className="flex justify-between">
                <span>Liquidity Gate</span>
                <span className="text-amber-300">{activeMetrics.liquidityStatus}</span>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
