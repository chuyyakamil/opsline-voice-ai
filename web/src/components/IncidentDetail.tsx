import type { Incident } from '@opsline/shared';
import { statusLabel, toneClass } from '../format.ts';
import { Sparkline } from './Sparkline.tsx';

export function IncidentDetail({ incident }: { incident: Incident }) {
  const { metrics, deployDiff } = incident;
  const mitigated = incident.status === 'mitigated';

  return (
    <section className="panel min-h-0 p-4 lg:flex-1 lg:overflow-y-auto" aria-labelledby="detail-title">
      <h2 id="detail-title" className="text-sm font-semibold text-balance">
        {incident.title}
      </h2>
      <p className="mt-1 text-xs text-ink-2">
        {incident.id}, {incident.region}, {statusLabel(incident).toLowerCase()}
      </p>

      <div className="mt-4 flex items-baseline justify-between">
        <h3 className="text-xs text-ink-2">5xx error rate, last 45 s</h3>
        <span className={`font-mono text-xl tabular-nums ${toneClass(incident)}`}>
          {metrics.errorRatePct.toFixed(2)}%
        </span>
      </div>
      <Sparkline incident={incident} />

      <dl className="mt-3 grid grid-cols-3 border-y border-line py-3">
        <Metric label="p99 latency" value={`${metrics.p99LatencyMs.toLocaleString('en-US')} ms`} />
        <Metric label="Requests/s" value={metrics.rps.toLocaleString('en-US')} />
        <Metric label="Saturation" value={`${metrics.saturationPct.toFixed(1)}%`} />
      </dl>

      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-ink-2">Running</dt>
        <dd className="text-right font-mono">
          {incident.currentVersion}
          {mitigated && <span className="text-ok"> rolled back</span>}
        </dd>
        <dt className="text-ink-2">Suspect deploy</dt>
        <dd className="text-right font-mono">
          {deployDiff.toVersion} ({deployDiff.commitSha})
        </dd>
      </dl>

      <h3 className="mt-4 text-xs text-ink-2">Changed in {deployDiff.toVersion}</h3>
      <pre className="mt-1.5 overflow-x-auto rounded-md bg-ground p-3 font-mono text-xs leading-5">
        {deployDiff.diffSnippet.split('\n').map((line) => (
          <div key={line} className={line.startsWith('+') ? 'text-ink' : 'text-ink-2'}>
            {line}
          </div>
        ))}
      </pre>

      <h3 className="mt-4 text-xs text-ink-2">Top log lines</h3>
      <ul className="mt-1.5 space-y-2.5">
        {incident.logs.slice(0, 3).map((log) => (
          <li key={log.message} className="font-mono text-xs leading-5 break-words">
            <span className={log.level === 'ERROR' && !mitigated ? 'text-crit' : 'text-ink-2'}>{log.level}</span>{' '}
            {log.message} <span className="text-ink-2 tabular-nums">x{log.count.toLocaleString('en-US')}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className="mt-0.5 font-mono text-sm tabular-nums">{value}</dd>
    </div>
  );
}
