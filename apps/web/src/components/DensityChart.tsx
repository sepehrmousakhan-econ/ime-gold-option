'use client';

import React, { useState } from 'react';
import { DensityPoint, RiskNeutralDensityResult } from '@/lib/density';

interface Props {
  rnd: RiskNeutralDensityResult;
  targetPrice: number | null;
}

export function DensityChart({ rnd, targetPrice }: Props) {
  const [hovered, setHovered] = useState<DensityPoint | null>(null);
  const { points, spot, mode, p16, p84 } = rnd;

  if (points.length < 3) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        Not enough option data to extract a Risk-Neutral Probability Density.
      </div>
    );
  }

  const W = 780;
  const H = 290;
  const PAD_L = 48;
  const PAD_R = 24;
  const PAD_T = 26;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const minX = points[0].strike;
  const maxX = points[points.length - 1].strike;
  const xSpan = Math.max(maxX - minX, 1);

  const maxY = Math.max(...points.map((p) => p.density), 1e-12) * 1.12;

  const sx = (k: number) => PAD_L + ((k - minX) / xSpan) * plotW;
  const sy = (d: number) => PAD_T + plotH - (d / maxY) * plotH;
  const baseY = PAD_T + plotH;

  const curvePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.strike).toFixed(1)} ${sy(p.density).toFixed(1)}`)
    .join(' ');

  const areaPath = `${curvePath} L ${sx(maxX).toFixed(1)} ${baseY} L ${sx(minX).toFixed(1)} ${baseY} Z`;

  // Shaded 68% (1-sigma) central band
  const bandPts = points.filter((p) => p.strike >= p16 && p.strike <= p84);
  const bandPath =
    bandPts.length > 1
      ? `${bandPts
          .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.strike).toFixed(1)}${sy(p.density).toFixed(1)}`)
          .join(' ')} L ${sx(bandPts[bandPts.length - 1].strike).toFixed(1)} ${baseY} L ${sx(bandPts[0].strike).toFixed(1)} ${baseY} Z`
      : '';

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const kVal = minX + ((relX - PAD_L) / plotW) * xSpan;
    const clamped = Math.max(minX, Math.min(maxX, kVal));
    const nearest = points.reduce((best, p) =>
      Math.abs(p.strike - clamped) < Math.abs(best.strike - clamped) ? p : best
    );
    setHovered(nearest);
  };

  const xTicks = 6;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto overflow-visible cursor-crosshair"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHovered(null)}
      >
        <defs>
          <linearGradient id="rndFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Baseline */}
        <line
          x1={PAD_L}
          x2={W - PAD_R}
          y1={baseY}
          y2={baseY}
          stroke="rgba(255,255,255,0.2)"
          strokeWidth="1"
        />

        {/* X Grid & Labels */}
        {Array.from({ length: xTicks + 1 }).map((_, i) => {
          const val = minX + (xSpan * i) / xTicks;
          const x = sx(val);
          return (
            <g key={i}>
              <line
                x1={x}
                x2={x}
                y1={PAD_T}
                y2={baseY}
                stroke="rgba(255,255,255,0.04)"
                strokeWidth="1"
              />
              <text
                x={x}
                y={baseY + 16}
                textAnchor="middle"
                className="fill-zinc-500 text-[10px] tabular-nums"
              >
                {Math.round(val).toLocaleString('en-US')}
              </text>
            </g>
          );
        })}

        {/* Full Area & 68% Central Confidence Band */}
        <path d={areaPath} fill="url(#rndFill)" />
        {bandPath && <path d={bandPath} fill="rgba(251, 191, 36, 0.14)" />}

        {/* Density Curve */}
        <path
          d={curvePath}
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />

        {/* Current Spot Line */}
        {spot >= minX && spot <= maxX && (
          <g>
            <line
              x1={sx(spot)}
              x2={sx(spot)}
              y1={PAD_T}
              y2={baseY}
              stroke="rgba(251,191,36,0.75)"
              strokeDasharray="4 4"
              strokeWidth="1.3"
            />
            <text
              x={sx(spot)}
              y={PAD_T - 7}
              textAnchor="middle"
              className="fill-amber-300 text-[10px] font-medium"
            >
              Spot ({Math.round(spot).toLocaleString('en-US')})
            </text>
          </g>
        )}

        {/* Mode Peak Marker */}
        {mode >= minX && mode <= maxX && (
          <line
            x1={sx(mode)}
            x2={sx(mode)}
            y1={PAD_T + 14}
            y2={baseY}
            stroke="rgba(52,211,153,0.5)"
            strokeDasharray="2 3"
            strokeWidth="1.1"
          />
        )}

        {/* Optional User Target Price Line */}
        {targetPrice != null && targetPrice >= minX && targetPrice <= maxX && (
          <g>
            <line
              x1={sx(targetPrice)}
              x2={sx(targetPrice)}
              y1={PAD_T}
              y2={baseY}
              stroke="#f43f5e"
              strokeWidth="1.6"
            />
            <text
              x={sx(targetPrice)}
              y={PAD_T + 11}
              textAnchor="middle"
              className="fill-rose-400 text-[10px] font-semibold"
            >
              Target
            </text>
          </g>
        )}

        {/* Hover Crosshair */}
        {hovered && (
          <g>
            <line
              x1={sx(hovered.strike)}
              x2={sx(hovered.strike)}
              y1={PAD_T}
              y2={baseY}
              stroke="rgba(255,255,255,0.28)"
              strokeWidth="1"
            />
            <circle
              cx={sx(hovered.strike)}
              cy={sy(hovered.density)}
              r={4.5}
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
          Implied Terminal Price at Expiry S_T (IRR)
        </text>
      </svg>

      {/* Legend + Hover Readout */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 px-2 text-[11px] tabular-nums">
        <div className="flex items-center gap-4 text-zinc-400">
          <span className="flex items-center gap-1.5">
            <span className="w-3 border-t-2 border-sky-400 inline-block" />
            Risk-Neutral Density f(K)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-400/30 border border-amber-400/50 inline-block" />
            68% Implied Range
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 border-t border-dashed border-emerald-400 inline-block" />
            Mode ({Math.round(mode).toLocaleString('en-US')})
          </span>
        </div>

        {hovered && (
          <div className="px-2.5 py-1 rounded-md bg-black/50 border border-white/10 text-zinc-200 flex items-center gap-3">
            <span>
              K: <strong>{Math.round(hovered.strike).toLocaleString('en-US')}</strong>
            </span>
            <span className="text-emerald-400">
              P(S_T &gt; K): {(hovered.probAbove * 100).toFixed(1)}%
            </span>
            <span className="text-rose-400">
              P(S_T &le; K): {(hovered.cdf * 100).toFixed(1)}%
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
