'use client';

import React, { useState } from 'react';
import { ExpiryTermPoint, SmilePoint } from '@/lib/bsm';

interface Props {
  slice: ExpiryTermPoint;
  xAxisMode: 'STRIKE' | 'MONEYNESS';
}

export function VolatilitySmileChart({ slice, xAxisMode }: Props) {
  const [hovered, setHovered] = useState<SmilePoint | null>(null);

  const W = 760;
  const H = 300;
  const PAD_L = 56;
  const PAD_R = 24;
  const PAD_T = 22;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const getXVal = (p: SmilePoint) => (xAxisMode === 'STRIKE' ? p.strike : p.moneyness);
  const atmXVal = xAxisMode === 'STRIKE' ? slice.forward : 1.0;

  const xVals = slice.points.map(getXVal);
  const ivVals = slice.points
    .flatMap((p) => [p.callIvPct, p.putIvPct])
    .filter((v): v is number => v != null);

  if (xVals.length === 0 || ivVals.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        Not enough liquid strikes with valid Implied Volatility to plot a smile.
      </div>
    );
  }

  const rawMinX = Math.min(...xVals, atmXVal);
  const rawMaxX = Math.max(...xVals, atmXVal);
  const xSpan = Math.max(rawMaxX - rawMinX, xAxisMode === 'STRIKE' ? 1 : 0.05);
  const minX = rawMinX - xSpan * 0.06;
  const maxX = rawMaxX + xSpan * 0.06;

  const rawMinY = Math.min(...ivVals);
  const rawMaxY = Math.max(...ivVals);
  const ySpan = Math.max(rawMaxY - rawMinY, 10);
  const minY = Math.max(0, Math.floor((rawMinY - ySpan * 0.15) / 5) * 5);
  const maxY = Math.ceil((rawMaxY + ySpan * 0.15) / 5) * 5;

  const sx = (v: number) => PAD_L + ((v - minX) / (maxX - minX)) * plotW;
  const sy = (v: number) => PAD_T + plotH - ((v - minY) / (maxY - minY)) * plotH;

  const callPts = slice.points.filter((p) => p.callIvPct != null);
  const putPts = slice.points.filter((p) => p.putIvPct != null);

  const callPath = callPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(getXVal(p)).toFixed(1)} ${sy(p.callIvPct!).toFixed(1)}`)
    .join(' ');
  const putPath = putPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(getXVal(p)).toFixed(1)} ${sy(p.putIvPct!).toFixed(1)}`)
    .join(' ');

  const yTicks = 5;
  const xTicks = 5;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto overflow-visible"
        onMouseLeave={() => setHovered(null)}
      >
        {/* Horizontal Grid & Y Labels */}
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

        {/* Vertical Grid & X Labels */}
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
                {xAxisMode === 'STRIKE' ? Math.round(val).toLocaleString('en-US') : `${val.toFixed(2)}x`}
              </text>
            </g>
          );
        })}

        {/* ATM Forward Vertical Reference */}
        <line
          x1={sx(atmXVal)}
          x2={sx(atmXVal)}
          y1={PAD_T}
          y2={H - PAD_B}
          stroke="rgba(251,191,36,0.55)"
          strokeDasharray="4 4"
          strokeWidth="1.2"
        />
        <text
          x={sx(atmXVal)}
          y={PAD_T - 6}
          textAnchor="middle"
          className="fill-amber-300 text-[10px] font-medium"
        >
          ATM Forward ({Math.round(slice.forward).toLocaleString('en-US')})
        </text>

        {/* Call IV Curve */}
        {callPts.length > 1 && (
          <path
            d={callPath}
            fill="none"
            stroke="#34d399"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        )}

        {/* Put IV Curve */}
        {putPts.length > 1 && (
          <path
            d={putPath}
            fill="none"
            stroke="#fb7185"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        )}

        {/* Data Points */}
        {slice.points.map((p) => {
          const cx = sx(getXVal(p));
          const isHov = hovered?.strike === p.strike;
          return (
            <g
              key={p.strike}
              className="cursor-pointer"
              onMouseEnter={() => setHovered(p)}
            >
              {p.callIvPct != null && (
                <circle
                  cx={cx}
                  cy={sy(p.callIvPct)}
                  r={isHov ? 5.5 : 3.8}
                  fill="#34d399"
                  stroke="#0B0D10"
                  strokeWidth="1.5"
                />
              )}
              {p.putIvPct != null && (
                <circle
                  cx={cx}
                  cy={sy(p.putIvPct)}
                  r={isHov ? 5.5 : 3.8}
                  fill="#fb7185"
                  stroke="#0B0D10"
                  strokeWidth="1.5"
                />
              )}
            </g>
          );
        })}

        {/* Axis Titles */}
        <text
          x={PAD_L + plotW / 2}
          y={H - 6}
          textAnchor="middle"
          className="fill-zinc-400 text-[10px]"
        >
          {xAxisMode === 'STRIKE' ? 'Strike Price (IRR)' : 'Forward Moneyness (K / F)'}
        </text>
      </svg>

      {/* Legend + Hover Readout */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 px-2 text-[11px] tabular-nums">
        <div className="flex items-center gap-4 text-zinc-400">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" />
            Call IV
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-400 inline-block" />
            Put IV
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 border-t border-dashed border-amber-400 inline-block" />
            ATM Forward ({slice.forwardSource === 'IMPLIED' ? 'Implied' : 'Spot Carry'})
          </span>
        </div>

        {hovered && (
          <div className="px-2.5 py-1 rounded-md bg-black/50 border border-white/10 text-zinc-200 flex items-center gap-3">
            <span>K: {hovered.strike.toLocaleString('en-US')}</span>
            <span className="text-zinc-400">({hovered.moneyness.toFixed(2)}x)</span>
            {hovered.callIvPct != null && (
              <span className="text-emerald-400">
                Call IV: {hovered.callIvPct.toFixed(1)}% (Δ {hovered.callDelta?.toFixed(2)})
              </span>
            )}
            {hovered.putIvPct != null && (
              <span className="text-rose-400">
                Put IV: {hovered.putIvPct.toFixed(1)}% (Δ {hovered.putDelta?.toFixed(2)})
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
