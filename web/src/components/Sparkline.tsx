import type { TelemetryPoint } from '@opsline/shared';

interface SparklineProps {
  history: TelemetryPoint[];
  severity: 'SEV-1' | 'SEV-2' | 'SEV-3';
  mitigated: boolean;
  height?: number;
}

export function Sparkline({ history, severity, mitigated, height = 46 }: SparklineProps) {
  const width = 260;
  const padX = 2;
  const padY = 5;

  const values = history.map((p) => p.errorRatePct);
  const maxVal = Math.max(2.5, ...values) * 1.12;
  const minVal = 0;

  const points = values.map((val, idx) => {
    const x =
      values.length <= 1
        ? width - padX
        : padX + (idx / (values.length - 1)) * (width - padX * 2);
    const norm = (val - minVal) / (maxVal - minVal || 1);
    const y = height - padY - norm * (height - padY * 2);
    return { x, y };
  });

  const linePath = points
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const last = points[points.length - 1];
  const areaPath =
    points.length > 1 && last
      ? `${linePath} L ${last.x.toFixed(1)} ${(height - padY).toFixed(1)} L ${points[0]!.x.toFixed(1)} ${(height - padY).toFixed(1)} Z`
      : '';

  const strokeColor = mitigated
    ? '#10b981'
    : severity === 'SEV-1'
      ? '#ef4444'
      : '#f59e0b';

  const fillColor = mitigated
    ? 'rgba(16, 185, 129, 0.12)'
    : severity === 'SEV-1'
      ? 'rgba(239, 68, 68, 0.14)'
      : 'rgba(245, 158, 11, 0.13)';

  // 1% SLA threshold line
  const thresholdNorm = Math.min(1, 1.0 / (maxVal || 1));
  const thresholdY = height - padY - thresholdNorm * (height - padY * 2);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full overflow-visible"
      style={{ height }}
      aria-label="5xx error rate sparkline"
    >
      {/* Subtle 1% error budget baseline */}
      <line
        x1={padX}
        y1={thresholdY}
        x2={width - padX}
        y2={thresholdY}
        stroke="rgba(255,255,255,0.09)"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      {areaPath && <path d={areaPath} fill={fillColor} />}
      {linePath && (
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.75"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {last && (
        <>
          <circle cx={last.x} cy={last.y} r="4.5" fill={strokeColor} opacity="0.22" />
          <circle cx={last.x} cy={last.y} r="2.2" fill={strokeColor} />
        </>
      )}
    </svg>
  );
}
