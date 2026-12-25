import type { Incident, IncidentStatus } from '@opsline/shared';

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB');
}

const STATUS_LABEL: Record<IncidentStatus, string> = {
  active: 'Active',
  investigating: 'Investigating',
  rolling_back: 'Rolling back',
  mitigated: 'Mitigated',
};

export function statusLabel(incident: Incident): string {
  return STATUS_LABEL[incident.status];
}

// SEV-2 stays neutral so red means SEV-1 and amber means a pending approval.
export function toneClass(incident: Incident): string {
  if (incident.status === 'mitigated') return 'text-ok';
  return incident.severity === 'SEV-1' ? 'text-crit' : 'text-ink';
}
