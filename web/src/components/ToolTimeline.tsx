import type { PageDispatch, PendingApproval, StatusUpdate, ToolInvocationEvent } from '@opsline/shared';
import { clock } from '../format.ts';

interface ToolTimelineProps {
  events: ToolInvocationEvent[];
  statusUpdates: StatusUpdate[];
  pages: PageDispatch[];
  approval: PendingApproval | null;
}

export function ToolTimeline({ events, statusUpdates, pages, approval }: ToolTimelineProps) {
  return (
    <section className="panel flex min-h-0 flex-col overflow-hidden lg:flex-[2]" aria-labelledby="tools-title">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3">
        <h2 id="tools-title" className="text-sm font-semibold">
          Tool calls
        </h2>
        <span className="text-xs text-ink-2 tabular-nums">
          {events.length} calls, {statusUpdates.length} status posts, {pages.length} pages
        </span>
      </header>
      <div className="max-h-[360px] flex-1 overflow-y-auto lg:max-h-none" tabIndex={0}>
        {events.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-ink-2">
            Each log check, deploy diff, page and rollback is listed here with its result.
          </p>
        ) : (
          <ol className="divide-y divide-line">
            {events.map((event) => (
              <li key={event.id}>
                <details>
                  <summary className="grid cursor-pointer list-none grid-cols-[64px_minmax(0,1fr)] gap-x-3 px-4 py-2.5 -outline-offset-2 hover:bg-raised/60">
                    <span className="font-mono text-xs leading-5 text-ink-2 tabular-nums">{clock(event.timestamp)}</span>
                    <span className="min-w-0">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-mono text-[13px] break-all">{event.toolName}</span>
                        <Outcome event={event} approval={approval} />
                      </span>
                      <span className="mt-0.5 block text-xs leading-5 break-words text-ink-2">{event.summary}</span>
                    </span>
                  </summary>
                  <pre className="max-h-48 overflow-auto bg-ground px-4 py-3 font-mono text-xs leading-5">
                    {JSON.stringify({ args: event.args, result: event.detail }, null, 2)}
                  </pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

function Outcome({ event, approval }: { event: ToolInvocationEvent; approval: PendingApproval | null }) {
  if (event.status === 'error') return <span className="shrink-0 text-xs text-crit">Blocked or failed</span>;
  if (event.status === 'gate_armed') {
    const armed = (event.detail as { approval?: PendingApproval } | undefined)?.approval?.id;
    const waiting = approval?.status === 'pending' && approval.id === armed;
    return (
      <span className={`shrink-0 text-xs ${waiting ? 'text-pending' : 'text-ink-2'}`}>
        {waiting ? 'Awaiting approval' : 'Gate closed'}
      </span>
    );
  }
  if (event.toolName === 'execute_rollback') return <span className="shrink-0 text-xs text-ok">Rolled back</span>;
  return <span className="shrink-0 font-mono text-xs text-ink-2 tabular-nums">{event.durationMs} ms</span>;
}
