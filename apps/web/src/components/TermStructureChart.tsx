'use client';

import React, { useState } from 'react';
import { ExpiryTermPoint } from '@/lib/bsm';

interface Props {
  slices: ExpiryTermPoint[];
  selectedId: string;
  onSelect: (id: string) => void;
}

export function TermStructureChart({ slices, selectedId, onSelect }: Props) {
  const [hovered, setHovered] = useState<ExpiryTermPoint | null>(null);

  const valid = slices
    .filter((s) => s.atmIvPct != null)
    .sort((a, b) => a.dte - b.dte);

  if (valid.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        No expirations with valid ATM IV for this underlying.
      </div>
    );
  }

  const W = 760;
  const H = 220;
  const PAD_L = 54;
  const PAD_R = 24;
  const PAD_T = 22;
  const PAD_B = 38;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const dtes = valid.map((s) => s.dte);
  const ivs = valid.map((s) => s.atmIvPct!);

  const minX = Math.max(0, Math.min(...dtes) - 5);
  const maxX = Math.max(...dtes) + 10;
  const xSpan = Math.max(maxX - minX, 15);

  const rawMinY = Math.min(...ivs);
  const rawMaxY = Math.max(...ivs);
  const ySpan = Math.max(rawMaxY - rawMinY, 10);
  const minY = Math.max(0, Math.floor((rawMinY - ySpan * 0.2) / 5) * 5);
  const maxY = Math.ceil((rawMaxY + ySpan * 0.2) / 5) * 5;

  const sx = (dte: number) => PAD_L + ((dte - minX) / xSpan) * plotW;
  const sy = (iv: number) => PAD_T + plotH - ((iv - minY) / (maxY - minY)) * plotH;

  const linePath = valid
    .map((s, i) => `${i === 0 ? 'M' : 'L'} ${sx(s.dte).toFixed(1)} ${sy(s.atmIvPct!).toFixed(1)}`)
    .join(' ');

  const regime =
    valid.length >= 2
      ? valid[valid.length - 1].atmIvPct! >= valid[0].atmIvPct!
        ? 'CONTANGO (NORMAL)'
        : 'INVERTED (NEAR-TERM STRESS)'
      : 'SINGLE EXPIRY';

  const yTicks = 4;

  return (
    <div className="relative select-none">
      <div className="flex items-center justify-between mb-2 text-[11px]">
        <span className="text-zinc-400">
          ATM IV Curve across Expirations ({valid[0].underlying.replace('_', ' ')})
        </span>
        <span
          className={`px-2 py-0.5 rounded text-[10px] font-medium ${
            regime.startsWith('INVERTED')
              ? 'bg-rose-500/15 text-rose-300'
              : 'bg-sky-500/15 text-sky-300'
          }`}
        >
          {regime}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto overflow-visible"
        onMouseLeave={() => setHovered(null)}
      >
        {Array.from({ length: yTicks + 1 }).map((_, i) => {
          const val = minY + ((maxY - minY) * i) / yTicks;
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
                {val.toFixed(0)}%
              </text>
            </g>
          );
        })}

        {valid.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke="#fbbf24"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        )}

        {valid.map((s) => {
          const id = `${s.underlying}|${s.expirationDate}`;
          const cx = sx(s.dte);
          const cy = sy(s.atmIvPct!);
          const isSel = id === selectedId;
          const isHov = hovered?.expirationDate === s.expirationDate;

          return (
            <g
              key={id}
              className="cursor-pointer"
              onClick={() => onSelect(id)}
              onMouseEnter={() => setHovered(s)}
            >
              <line
                x1={cx}
                x2={cx}
                y1={cy}
                y2={H - PAD_B}
                stroke={isSel ? 'rgba(251,191,36,0.35)' : 'rgba(255,255,255,0.05)'}
                strokeDasharray="3 3"
              />
              <circle
                cx={cx}
                cy={cy}
                r={isSel || isHov ? 6 : 4.2}
                fill={isSel ? '#fbbf24' : '#38bdf8'}
                stroke="#0B0D10"
                strokeWidth="1.8"
              />
              <text
                x={cx}
                y={cy - 10}
                textAnchor="middle"
                className="fill-amber-200 text-[10px] font-medium tabular-nums"
              >
                {s.atmIvPct!.toFixed(1)}%
              </text>
              <text
                x={cx}
                y={H - PAD_B + 15}
                textAnchor="middle"
                className="fill-zinc-400 text-[10px] tabular-nums"
              >
                {s.dte}d
              </text>
            </g>
          );
        })}

        <text
          x={PAD_L + plotW / 2}
          y={H - 4}
          textAnchor="middle"
          className="fill-zinc-500 text-[10px]"
        >
          Days to Expiration (DTE) — Click any expiry node to inspect its Smile above
        </text>
      </svg>

      {hovered && (
        <div className="mt-1 px-2.5 py-1 rounded-md bg-black/50 border border-white/10 text-[11px] text-zinc-200 inline-flex items-center gap-3 tabular-nums">
          <span className="font-medium text-white">{hovered.expirationDate}</span>
          <span>{hovered.dte}d</span>
          <span className="text-amber-300">ATM IV: {hovered.atmIvPct?.toFixed(1)}%</span>
          <span className="text-zinc-400">Strikes: {hovered.liquidStrikes}</span>
        </div>
      )}
    </div>
  );
}
