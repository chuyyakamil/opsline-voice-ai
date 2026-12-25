import type { Incident, PendingApproval } from '@opsline/shared';
import { statusLabel, toneClass } from '../format.ts';

interface IncidentListProps {
  incidents: Incident[];
  selectedId: string;
  callFocusId: string | null;
  approval: PendingApproval | null;
  onSelect: (id: string) => void;
}

export function IncidentList({ incidents, selectedId, callFocusId, approval, onSelect }: IncidentListProps) {
  const open = incidents.filter((i) => i.status !== 'mitigated').length;

  return (
    <section className="panel shrink-0 overflow-hidden" aria-labelledby="incidents-title">
      <header className="flex items-baseline justify-between px-4 py-3">
        <h2 id="incidents-title" className="text-sm font-semibold">
          Incidents
        </h2>
        <span className="text-xs text-ink-2 tabular-nums">
          {open} open of {incidents.length}
        </span>
      </header>
      <ul>
        {incidents.map((incident) => {
          const selected = incident.id === selectedId;
          const waiting = approval?.status === 'pending' && approval.incidentId === incident.id;
          return (
            <li key={incident.id} className="border-t border-line">
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(incident.id)}
                className={`grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 px-4 py-2.5 text-left -outline-offset-2 ${
                  selected ? 'bg-raised' : 'hover:bg-raised/60'
                }`}
              >
                <span className="truncate text-sm font-medium">{incident.service}</span>
                <span className={`text-right font-mono text-sm tabular-nums ${toneClass(incident)}`}>
                  {incident.metrics.errorRatePct.toFixed(2)}%
                </span>
                <span className="truncate text-xs text-ink-2">
                  <span className={incident.severity === 'SEV-1' && incident.status !== 'mitigated' ? 'text-crit' : ''}>
                    {incident.severity}
                  </span>{' '}
                  {incident.id}
                  {callFocusId === incident.id && ', on call'}
                </span>
                <span
                  className={`text-right text-xs ${
                    waiting ? 'text-pending' : incident.status === 'mitigated' ? 'text-ok' : 'text-ink-2'
                  }`}
                >
                  {waiting ? 'Awaiting approval' : statusLabel(incident)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
