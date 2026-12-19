'use client';

import React, { useState } from 'react';
import { PayoffCurvePoint, StrategyEvaluation } from '@/lib/strategy';

interface Props {
  evaluation: StrategyEvaluation;
  currentSpot: number;
}

const fmtM = (n: number) => {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return n.toFixed(0);
};

export function PayoffChart({ evaluation, currentSpot }: Props) {
  const [hovered, setHovered] = useState<PayoffCurvePoint | null>(null);
  const { points, breakevens } = evaluation;

  if (points.length < 2) {
    return (
      <div className="p-10 text-center text-xs text-zinc-500">
        Add at least one leg or pick a preset above to plot the Payoff &amp; T+0 Black-76 P&amp;L diagram.
      </div>
    );
  }

  const W = 780;
  const H = 310;
  const PAD_L = 64;
  const PAD_R = 24;
  const PAD_T = 24;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const minX = points[0].spot;
  const maxX = points[points.length - 1].spot;
  const xSpan = Math.max(maxX - minX, 1);

  const allY = points.flatMap((p) => [p.expiryPnl, p.t0Pnl, 0]);
  const rawMinY = Math.min(...allY);
  const rawMaxY = Math.max(...allY);
  const yPad = Math.max((rawMaxY - rawMinY) * 0.12, 1000);
  const minY = rawMinY - yPad;
  const maxY = rawMaxY + yPad;
  const ySpan = Math.max(maxY - minY, 1);

  const sx = (v: number) => PAD_L + ((v - minX) / xSpan) * plotW;
  const sy = (v: number) => PAD_T + plotH - ((v - minY) / ySpan) * plotH;
  const zeroY = sy(0);

  const expiryPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.spot).toFixed(1)} ${sy(p.expiryPnl).toFixed(1)}`)
    .join(' ');

  const t0Path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.spot).toFixed(1)} ${sy(p.t0Pnl).toFixed(1)}`)
    .join(' ');

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const spotVal = minX + ((relX - PAD_L) / plotW) * xSpan;
    const clamped = Math.max(minX, Math.min(maxX, spotVal));
    const nearest = points.reduce((best, p) =>
      Math.abs(p.spot - clamped) < Math.abs(best.spot - clamped) ? p : best
    );
    setHovered(nearest);
  };

  const yTicks = 5;
  const xTicks = 5;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto overflow-visible cursor-crosshair"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHovered(null)}
      >
        {/* Horizontal Grid */}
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
                {fmtM(val)}
              </text>
            </g>
          );
        })}

        {/* Vertical Grid */}
        {Array.from({ length: xTicks + 1 }).map((_, i) => {
          const val = minX + ((maxX - minX) * i) / xTicks;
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
                {Math.round(val).toLocaleString('en-US')}
              </text>
            </g>
          );
        })}

        {/* Zero P&L Reference Line */}
        <line
          x1={PAD_L}
          x2={W - PAD_R}
          y1={zeroY}
          y2={zeroY}
          stroke="rgba(255,255,255,0.28)"
          strokeWidth="1.2"
        />

        {/* Current Spot Vertical Line */}
        {currentSpot >= minX && currentSpot <= maxX && (
          <g>
            <line
              x1={sx(currentSpot)}
              x2={sx(currentSpot)}
              y1={PAD_T}
              y2={H - PAD_B}
              stroke="rgba(251,191,36,0.65)"
              strokeDasharray="4 4"
              strokeWidth="1.3"
            />
            <text
              x={sx(currentSpot)}
              y={PAD_T - 6}
              textAnchor="middle"
              className="fill-amber-300 text-[10px] font-medium"
            >
              Spot ({Math.round(currentSpot).toLocaleString('en-US')})
            </text>
          </g>
        )}

        {/* Breakeven Dots on Zero Axis */}
        {breakevens.map((be, idx) => (
          <g key={idx}>
            <circle
              cx={sx(be)}
              cy={zeroY}
              r={4.2}
              fill="#38bdf8"
              stroke="#0B0D10"
              strokeWidth="1.5"
            />
            <text
              x={sx(be)}
              y={zeroY - 9}
              textAnchor="middle"
              className="fill-sky-300 text-[9px] tabular-nums"
            >
              BE {Math.round(be).toLocaleString('en-US')}
            </text>
          </g>
        ))}

        {/* T+0 Theoretical Black-76 P&L Curve */}
        <path
          d={t0Path}
          fill="none"
          stroke="#38bdf8"
          strokeWidth="1.8"
          strokeDasharray="5 3"
          strokeLinejoin="round"
        />

        {/* At-Expiry Payoff Curve */}
        <path
          d={expiryPath}
          fill="none"
          stroke="#34d399"
          strokeWidth="2.3"
          strokeLinejoin="round"
        />

        {/* Hover Crosshair */}
        {hovered && (
          <g>
            <line
              x1={sx(hovered.spot)}
              x2={sx(hovered.spot)}
              y1={PAD_T}
              y2={H - PAD_B}
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="1"
            />
            <circle
              cx={sx(hovered.spot)}
              cy={sy(hovered.expiryPnl)}
              r={4.5}
              fill={hovered.expiryPnl >= 0 ? '#34d399' : '#fb7185'}
              stroke="#0B0D10"
              strokeWidth="1.5"
            />
            <circle
              cx={sx(hovered.spot)}
              cy={sy(hovered.t0Pnl)}
              r={4}
              fill="#38bdf8"
              stroke="#0B0D10"
              strokeWidth="1.5"
            />
          </g>
        )}

        <text
          x={PAD_L + plotW / 2}
          y={H - 6}
          textAnchor="middle"
          className="fill-zinc-400 text-[10px]"
        >
          Underlying Spot Price at Expiry (IRR)
        </text>
      </svg>

      {/* Legend & Live Hover Readout */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 px-2 text-[11px] tabular-nums">
        <div className="flex items-center gap-4 text-zinc-400">
          <span className="flex items-center gap-1.5">
            <span className="w-3 border-t-2 border-emerald-400 inline-block" />
            At Expiry P&amp;L
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 border-t-2 border-dashed border-sky-400 inline-block" />
            Today (T+0) Black-76 P&amp;L
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-400 inline-block" />
            Breakeven
          </span>
        </div>

        {hovered && (
          <div className="px-2.5 py-1 rounded-md bg-black/50 border border-white/10 text-zinc-200 flex items-center gap-3">
            <span>
              Spot: <strong>{Math.round(hovered.spot).toLocaleString('en-US')}</strong> (
              {hovered.pctMove >= 0 ? '+' : ''}
              {hovered.pctMove.toFixed(1)}%)
            </span>
            <span className={hovered.expiryPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              Expiry: {hovered.expiryPnl >= 0 ? '+' : ''}
              {Math.round(hovered.expiryPnl).toLocaleString('en-US')} IRR
            </span>
            <span className="text-sky-300">
              T+0: {hovered.t0Pnl >= 0 ? '+' : ''}
              {Math.round(hovered.t0Pnl).toLocaleString('en-US')} IRR
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
