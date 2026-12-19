'use client';

import React, { useState } from 'react';
import { AkhzaPoint } from '@/lib/yieldCurve';

interface Props {
  points: AkhzaPoint[];
}

export function YieldCurveChart({ points }: Props) {
  const [hovered, setHovered] = useState<AkhzaPoint | null>(null);
  const sorted = [...points].sort((a, b) => a.dte - b.dte);

  if (sorted.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        No live Akhza Treasury Bills loaded yet. Ensure TSETMC is reachable (VPN off).
      </div>
    );
  }

  const W = 760;
  const H = 260;
  const PAD_L = 56;
  const PAD_R = 24;
  const PAD_T = 22;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const dtes = sorted.map((p) => p.dte);
  const ytms = sorted.map((p) => p.ytmEarPct);

  const minX = Math.max(0, Math.min(...dtes) - 10);
  const maxX = Math.max(...dtes) + 15;
  const xSpan = Math.max(maxX - minX, 30);

  const rawMinY = Math.min(...ytms);
  const rawMaxY = Math.max(...ytms);
  const ySpan = Math.max(rawMaxY - rawMinY, 4);
  const minY = Math.max(0, Math.floor((rawMinY - ySpan * 0.2) / 1));
  const maxY = Math.ceil((rawMaxY + ySpan * 0.2) / 1);

  const sx = (d: number) => PAD_L + ((d - minX) / xSpan) * plotW;
  const sy = (y: number) => PAD_T + plotH - ((y - minY) / Math.max(maxY - minY, 1)) * plotH;

  const path = sorted
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.dte).toFixed(1)} ${sy(p.ytmEarPct).toFixed(1)}`)
    .join(' ');

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto overflow-visible"
        onMouseLeave={() => setHovered(null)}
      >
        {Array.from({ length: 5 }).map((_, i) => {
          const val = minY + ((maxY - minY) * i) / 4;
          const y = sy(val);
          return (
            <g key={i}>
              <line
                x1={PAD_L}
                x2={W - PAD_R}
                y1={y}
                y2={y}
                stroke="rgba(255,255,255,0.06)"
                strokeWidth="1"
              />
              <text
                x={PAD_L - 8}
                y={y + 3}
                textAnchor="end"
                className="fill-zinc-500 text-[10px] tabular-nums"
              >
                {val.toFixed(1)}%
              </text>
            </g>
          );
        })}

        {Array.from({ length: 5 }).map((_, i) => {
          const val = minX + (xSpan * i) / 4;
          const x = sx(val);
          return (
            <g key={i}>
              <line
                x1={x}
                x2={x}
                y1={PAD_T}
                y2={H - PAD_B}
                stroke="rgba(255,255,255,0.04)"
                strokeWidth="1"
              />
              <text
                x={x}
                y={H - PAD_B + 16}
                textAnchor="middle"
                className="fill-zinc-500 text-[10px] tabular-nums"
              >
                {Math.round(val)}d
              </text>
            </g>
          );
        })}

        {sorted.length > 1 && (
          <path d={path} fill="none" stroke="#34d399" strokeWidth="2.2" strokeLinejoin="round" />
        )}

        {sorted.map((p) => {
          const cx = sx(p.dte);
          const cy = sy(p.ytmEarPct);
          const isHov = hovered?.insCode === p.insCode;
          return (
            <g
              key={p.insCode}
              className="cursor-pointer"
              onMouseEnter={() => setHovered(p)}
            >
              <circle
                cx={cx}
                cy={cy}
                r={isHov ? 6 : 4}
                fill="#34d399"
                stroke="#0B0D10"
                strokeWidth="1.5"
              />
              <text
                x={cx}
                y={cy - 9}
                textAnchor="middle"
                className="fill-emerald-300 text-[9px] tabular-nums"
              >
                {p.ytmEarPct.toFixed(1)}%
              </text>
            </g>
          );
        })}

        <text
          x={PAD_L + plotW / 2}
          y={H - 6}
          textAnchor="middle"
          className="fill-zinc-400 text-[10px]"
        >
          Days to Maturity (DTE) — Live Akhza Zero-Coupon Curve (EAR %)
        </text>
      </svg>

      {hovered && (
        <div className="mt-2 px-2.5 py-1 rounded-md bg-black/50 border border-white/10 text-[11px] text-zinc-200 inline-flex items-center gap-3 tabular-nums">
          <span className="font-mono font-semibold text-white">{hovered.insCode}</span>
          <span>Mat: {hovered.maturityDate} ({hovered.dte}d)</span>
          <span className="text-zinc-400">
            Price: {hovered.price.toLocaleString('en-US')} IRR ({hovered.priceSource})
          </span>
          <span className="text-emerald-400 font-semibold">
            YTM: {hovered.ytmEarPct.toFixed(2)}%
          </span>
        </div>
      )}
    </div>
  );
}
