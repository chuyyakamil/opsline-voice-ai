import type { Incident, PendingApproval } from '@opsline/shared';
import { Sparkline } from './Sparkline.tsx';
import { CheckCircleIcon, GitBranchIcon, ShieldAlertIcon } from './Icons.tsx';

interface IncidentCardProps {
  incident: Incident;
  isSelected: boolean;
  isVoiceFocused: boolean;
  pendingApproval: PendingApproval | null;
  onSelect: () => void;
}

export function IncidentCard({
  incident,
  isSelected,
  isVoiceFocused,
  pendingApproval,
  onSelect,
}: IncidentCardProps) {
  const mitigated = incident.status === 'mitigated';
  const hasPendingGate =
    pendingApproval?.status === 'pending' && pendingApproval.incidentId === incident.id;

  const severityBadge = mitigated
    ? 'bg-emerald-500/12 text-emerald-400 border-emerald-500/25'
    : incident.severity === 'SEV-1'
      ? 'bg-red-500/15 text-red-400 border-red-500/30'
      : 'bg-amber-500/12 text-amber-400 border-amber-500/25';

  const cardBorder = hasPendingGate
    ? 'border-amber-400/50 shadow-[0_0_0_1px_rgba(245,158,11,0.25),0_8px_24px_-12px_rgba(0,0,0,0.75)]'
    : isVoiceFocused
      ? 'border-sky-400/40 shadow-[0_0_0_1px_rgba(56,189,248,0.18),0_8px_24px_-12px_rgba(0,0,0,0.75)]'
      : isSelected
        ? 'border-white/20 shadow-[0_8px_24px_-12px_rgba(0,0,0,0.75)]'
        : 'border-white/[0.07] hover:border-white/15';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group rounded-xl border bg-[#0f131a] p-3.5 text-left transition-colors cursor-pointer ${cardBorder}`}
    >
      {/* Top metadata row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-semibold tracking-tight ${severityBadge}`}
          >
            {mitigated ? (
              <>
                <CheckCircleIcon className="h-3 w-3" />
                MITIGATED
              </>
            ) : (
              incident.severity
            )}
          </span>
          <span className="font-mono text-xs font-semibold text-zinc-200">{incident.id}</span>
          {isVoiceFocused && (
            <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/12 border border-sky-400/25 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              VOICE FOCUS
            </span>
          )}
        </div>
        <span className="font-mono text-[11px] text-zinc-500 shrink-0">{incident.region}</span>
      </div>

      {/* Title & service */}
      <div className="mt-2">
        <h3 className="text-[13px] font-semibold text-zinc-100 leading-snug text-balance">
          {incident.title}
        </h3>
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-400">
          <span className="truncate">{incident.service}</span>
          <span className="inline-flex items-center gap-1 shrink-0">
            <GitBranchIcon className="h-3 w-3 text-zinc-500" />
            {mitigated ? (
              <span className="text-emerald-400 font-medium">
                {incident.currentVersion} (reverted)
              </span>
            ) : (
              <span className="text-zinc-300">{incident.currentVersion}</span>
            )}
          </span>
        </div>
      </div>

      {/* Pending 2-step DTMF verification gate alert */}
      {hasPendingGate && (
        <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-2">
          <ShieldAlertIcon className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="font-mono text-[11px] font-semibold text-amber-300">
              2-STEP DTMF GATE ARMED · {pendingApproval.fromVersion} → {pendingApproval.toVersion}
            </div>
            <div className="text-[11px] text-amber-200/80 mt-0.5">
              Press keypad <span className="font-mono font-bold text-emerald-300">[1]</span> to confirm rollback or{' '}
              <span className="font-mono font-bold text-red-300">[0]</span> to abort.
            </div>
          </div>
        </div>
      )}

      {/* Live 5xx Error Rate Sparkline */}
      <div className="mt-2.5 rounded-lg bg-[#0a0d12] border border-white/[0.05] px-2.5 pt-2 pb-1.5">
        <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500 mb-1">
          <span>5XX ERROR RATE · LIVE</span>
          <span
            className={`font-semibold tabular-nums ${
              mitigated
                ? 'text-emerald-400'
                : incident.metrics.errorRatePct >= 5
                  ? 'text-red-400'
                  : 'text-amber-400'
            }`}
          >
            {incident.metrics.errorRatePct.toFixed(2)}%
          </span>
        </div>
        <Sparkline
          history={incident.history}
          severity={incident.severity}
          mitigated={mitigated}
          height={42}
        />
      </div>

      {/* Tabular Telemetry Strip */}
      <div className="mt-2.5 grid grid-cols-4 gap-1.5">
        <MetricCell
          label="5XX ERR"
          value={`${incident.metrics.errorRatePct.toFixed(1)}%`}
          tone={
            mitigated ? 'good' : incident.metrics.errorRatePct >= 5 ? 'bad' : 'warn'
          }
        />
        <MetricCell
          label="P99 LAT"
          value={`${incident.metrics.p99LatencyMs}ms`}
          tone={
            mitigated ? 'good' : incident.metrics.p99LatencyMs >= 1000 ? 'bad' : 'warn'
          }
        />
        <MetricCell
          label="RPS"
          value={incident.metrics.rps.toLocaleString()}
          tone="neutral"
        />
        <MetricCell
          label="SAT"
          value={`${incident.metrics.saturationPct.toFixed(0)}%`}
          tone={
            mitigated ? 'good' : incident.metrics.saturationPct >= 90 ? 'bad' : 'warn'
          }
        />
      </div>

      {/* Expanded Diagnostic Drawer when selected */}
      {isSelected && (
        <div className="mt-3 pt-3 border-t border-white/[0.07] space-y-2.5">
          <div>
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
              Recent Deploy Diff ({incident.deployDiff.commitSha} · {incident.deployDiff.fromVersion} → {incident.deployDiff.toVersion})
            </div>
            <pre className="rounded-lg bg-[#090b0f] border border-white/[0.06] p-2 font-mono text-[11px] leading-relaxed text-zinc-300 overflow-x-auto">
              {incident.deployDiff.diffSnippet.split('\n').map((line, idx) => (
                <div
                  key={idx}
                  className={
                    line.startsWith('+')
                      ? 'text-red-300'
                      : line.startsWith('-')
                        ? 'text-emerald-300'
                        : 'text-zinc-400'
                  }
                >
                  {line}
                </div>
              ))}
            </pre>
          </div>
          <div>
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
              Top Error Signature
            </div>
            <div className="rounded-lg bg-[#090b0f] border border-white/[0.06] p-2 font-mono text-[11px] text-zinc-300 leading-snug">
              <span className="text-red-400 font-semibold">[{incident.logs[0]?.level ?? 'INFO'}]</span>{' '}
              {incident.logs[0]?.message}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
}) {
  const valueClass =
    tone === 'good'
      ? 'text-emerald-400'
      : tone === 'bad'
        ? 'text-red-400'
        : tone === 'warn'
          ? 'text-amber-300'
          : 'text-zinc-200';

  return (
    <div className="rounded-lg bg-[#0a0d12] border border-white/[0.05] px-2 py-1.5">
      <div className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`font-mono text-xs font-semibold tabular-nums mt-0.5 ${valueClass}`}>
        {value}
      </div>
    </div>
  );
}
