import type { PendingApproval } from '@opsline/shared';
import { clock } from '../format.ts';

interface RollbackGateProps {
  approval: PendingApproval | null;
  connected: boolean;
  onDigit: (digit: string) => void;
}

export function RollbackGate({ approval, connected, onDigit }: RollbackGateProps) {
  const pending = approval?.status === 'pending';

  return (
    <section
      className={`panel shrink-0 p-4 ${pending ? 'border-pending bg-pending-tint' : ''}`}
      aria-labelledby="gate-title"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="gate-title" className="text-sm font-semibold">
          Rollback gate
        </h2>
        <span className={`text-xs ${gateTone(approval)}`} role="status">
          {gateLabel(approval)}
        </span>
      </div>

      {approval ? (
        <>
          <p className="mt-3 text-[13px]">{approval.service}</p>
          <p className="mt-0.5 font-mono text-sm">
            {approval.fromVersion} <span className="text-ink-2">to</span> {approval.toVersion}
          </p>
        </>
      ) : (
        <p className="mt-2 text-[13px] text-pretty text-ink-2">
          A rollback request stops here until the caller presses 1 or says "confirm rollback".
        </p>
      )}

      {pending && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-primary" disabled={!connected} onClick={() => onDigit('1')}>
              <kbd className="font-mono">1</kbd> Confirm
            </button>
            <button type="button" className="btn" disabled={!connected} onClick={() => onDigit('0')}>
              <kbd className="font-mono">0</kbd> Abort
            </button>
          </div>
          {!connected && <p className="mt-2 text-xs text-ink-2">Start the simulated call to use these keys.</p>}
        </>
      )}

      {approval?.resolvedAt && (
        <p className="mt-2 text-xs text-ink-2 tabular-nums">
          {resolvedBy(approval.resolvedBy)} at {clock(approval.resolvedAt)}
        </p>
      )}
    </section>
  );
}

function gateLabel(approval: PendingApproval | null): string {
  switch (approval?.status) {
    case 'pending':
      return 'Awaiting approval';
    case 'confirmed':
      return 'Rolled back';
    case 'aborted':
      return 'Aborted, nothing changed';
    case 'expired':
      return 'Expired';
    default:
      return 'Nothing pending';
  }
}

function gateTone(approval: PendingApproval | null): string {
  if (approval?.status === 'pending') return 'text-pending';
  if (approval?.status === 'confirmed') return 'text-ok';
  return 'text-ink-2';
}

function resolvedBy(source?: string): string {
  if (source === 'dtmf_1') return 'Confirmed with key 1';
  if (source === 'dtmf_0') return 'Aborted with key 0';
  if (source === 'spoken_confirm') return 'Confirmed by voice';
  if (source === 'spoken_abort') return 'Aborted by voice';
  if (source === 'timeout') return 'Expired (timed out)';
  if (source === 'call_ended') return 'Expired (call ended)';
  return 'Resolved';
}
