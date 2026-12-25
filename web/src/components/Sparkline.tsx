import type { Incident } from '@opsline/shared';
import { toneClass } from '../format.ts';

const WIDTH = 340;
const HEIGHT = 96;
const LEFT = 34;
const TOP = 8;
const BOTTOM = 8;

export function Sparkline({ incident }: { incident: Incident }) {
  const values = incident.history.map((p) => p.errorRatePct);
  const max = Math.max(5, Math.ceil(Math.max(...values) / 5) * 5);
  const y = (v: number) => TOP + (1 - v / max) * (HEIGHT - TOP - BOTTOM);
  const x = (i: number) => LEFT + (i / Math.max(1, values.length - 1)) * (WIDTH - LEFT - 4);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const last = values.length - 1;

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className={`block h-auto w-full ${toneClass(incident)}`}
      role="img"
      aria-label={`5xx error rate, now ${incident.metrics.errorRatePct.toFixed(2)} percent`}
    >
      {[0, max].map((v) => (
        <g key={v}>
          <line x1={LEFT} x2={WIDTH - 4} y1={y(v)} y2={y(v)} className="stroke-line" />
          <text x={LEFT - 6} y={y(v) + 4} textAnchor="end" className="fill-ink-2 font-mono text-[11px]">
            {v}%
          </text>
        </g>
      ))}
      <path d={line} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" />
      {last >= 0 && <circle cx={x(last)} cy={y(values[last]!)} r={2.5} fill="currentColor" />}
    </svg>
  );
}
