import { useEffect, useRef, useState } from 'react';
import type {
  PageDispatch,
  StatusUpdate,
  ToolInvocationEvent,
  TranscriptEntry,
} from '@opsline/shared';
import { TerminalIcon, ZapIcon } from './Icons.tsx';

interface VoiceTranscriptPanelProps {
  transcript: TranscriptEntry[];
  toolEvents: ToolInvocationEvent[];
  statusUpdates: StatusUpdate[];
  pages: PageDispatch[];
}

export function VoiceTranscriptPanel({
  transcript,
  toolEvents,
  statusUpdates,
  pages,
}: VoiceTranscriptPanelProps) {
  const [bottomTab, setBottomTab] = useState<'tools' | 'comms'>('tools');
  const [expandedToolId, setExpandedToolId] = useState<string | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [transcript]);

  const commsCount = statusUpdates.length + pages.length;

  return (
    <div className="flex flex-col gap-3 min-h-0 h-full">
      {/* Live Streaming Voice Transcript */}
      <section className="flex flex-col rounded-xl border border-white/[0.07] bg-[#0f131a] min-h-0 flex-[1.25] overflow-hidden">
        <header className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2.5 shrink-0">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-sky-400" />
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-200">
              Live ConversationRelay Transcript
            </h2>
          </div>
          <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
            {transcript.length} events
          </span>
        </header>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 min-h-[240px]">
          {transcript.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
              <div className="font-mono text-xs text-zinc-400">
                No active voice turns yet.
              </div>
              <p className="text-xs text-zinc-500 mt-1.5 max-w-sm text-pretty">
                Click <span className="text-zinc-300 font-medium">Connect Call</span> in the simulator panel on the right — or dial your Twilio number — to stream real-time <span className="font-mono text-sky-400">&lt;ConversationRelay&gt;</span> frames.
              </p>
            </div>
          ) : (
            transcript.map((entry) => <TranscriptRow key={entry.id} entry={entry} />)
          )}
          <div ref={transcriptEndRef} />
        </div>
      </section>

      {/* Tool Execution Timeline & War-Room Comms */}
      <section className="flex flex-col rounded-xl border border-white/[0.07] bg-[#0f131a] min-h-0 flex-1 overflow-hidden">
        <header className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2 shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setBottomTab('tools')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                bottomTab === 'tools'
                  ? 'bg-white/[0.08] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <TerminalIcon className="h-3.5 w-3.5" />
              Tool Calls
              <span className="rounded bg-white/[0.07] px-1.5 py-0.2 text-[10px] tabular-nums text-zinc-300">
                {toolEvents.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setBottomTab('comms')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                bottomTab === 'comms'
                  ? 'bg-white/[0.08] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <ZapIcon className="h-3.5 w-3.5" />
              Status &amp; Pages
              <span className="rounded bg-white/[0.07] px-1.5 py-0.2 text-[10px] tabular-nums text-zinc-300">
                {commsCount}
              </span>
            </button>
          </div>
          <span className="font-mono text-[10px] text-zinc-500">DETERMINISTIC SRE TOOLS</span>
        </header>

        <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[175px]">
          {bottomTab === 'tools' ? (
            toolEvents.length === 0 ? (
              <div className="py-8 text-center font-mono text-xs text-zinc-500">
                Tool invocations (`inspect_logs`, `check_deploy_diff`, `request_rollback`, `execute_rollback`) appear here in real time.
              </div>
            ) : (
              toolEvents.map((ev) => {
                const isExpanded = expandedToolId === ev.id;
                const badgeClass =
                  ev.status === 'gate_armed'
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    : ev.status === 'error'
                      ? 'bg-red-500/15 text-red-300 border-red-500/30'
                      : ev.toolName === 'execute_rollback'
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-sky-500/12 text-sky-300 border-sky-500/25';

                return (
                  <div
                    key={ev.id}
                    className="rounded-lg border border-white/[0.06] bg-[#0a0d12] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedToolId(isExpanded ? null : ev.id)}
                      className="w-full px-3 py-2 text-left hover:bg-white/[0.02] transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badgeClass}`}
                          >
                            {ev.toolName}
                          </span>
                          {ev.status === 'gate_armed' && (
                            <span className="font-mono text-[10px] font-semibold text-amber-400">
                              GATE ARMED
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500 tabular-nums shrink-0">
                          <span>{ev.durationMs}ms</span>
                          <span>{formatShortTime(ev.timestamp)}</span>
                        </div>
                      </div>
                      <div className="mt-1.5 text-xs text-zinc-300 leading-snug">{ev.summary}</div>
                    </button>
                    {isExpanded && ev.detail !== undefined && (
                      <pre className="border-t border-white/[0.06] bg-[#07090d] px-3 py-2 font-mono text-[11px] text-zinc-400 overflow-x-auto max-h-44">
                        {JSON.stringify(ev.detail, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })
            )
          ) : commsCount === 0 ? (
            <div className="py-8 text-center font-mono text-xs text-zinc-500">
              No status updates or PagerDuty dispatches yet.
            </div>
          ) : (
            <div className="space-y-2">
              {statusUpdates.map((u) => (
                <div
                  key={u.id}
                  className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2"
                >
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="font-semibold text-emerald-300">
                      STATUS PAGE · {u.incidentId} ({u.audience.toUpperCase()})
                    </span>
                    <span className="text-zinc-500 tabular-nums">{formatShortTime(u.postedAt)}</span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-200">{u.message}</p>
                </div>
              ))}
              {pages.map((p) => (
                <div
                  key={p.id}
                  className="rounded-lg border border-sky-500/25 bg-sky-500/[0.06] px-3 py-2"
                >
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="font-semibold text-sky-300">
                      PAGED · {p.responder} ({p.team})
                    </span>
                    <span className="text-zinc-500 tabular-nums">{formatShortTime(p.pagedAt)}</span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-200">{p.note}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function TranscriptRow({ entry }: { entry: TranscriptEntry }) {
  if (entry.role === 'system') {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 font-mono text-[11px] text-zinc-400">
        <div className="flex items-center gap-2 min-w-0">
          {entry.interrupted && (
            <span className="rounded bg-amber-500/20 border border-amber-400/35 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 shrink-0">
              BARGE-IN
            </span>
          )}
          <span className="truncate">{entry.text}</span>
        </div>
        <span className="text-[10px] text-zinc-500 tabular-nums shrink-0">
          {formatShortTime(entry.timestamp)}
        </span>
      </div>
    );
  }

  if (entry.role === 'dtmf') {
    const isConfirm = entry.dtmfDigit === '1';
    const isAbort = entry.dtmfDigit === '0';
    const tone = isConfirm
      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
      : isAbort
        ? 'border-red-500/35 bg-red-500/10 text-red-200'
        : 'border-sky-500/30 bg-sky-500/10 text-sky-200';
    return (
      <div className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 font-mono text-xs ${tone}`}>
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-black/35 font-bold text-xs shrink-0">
            {entry.dtmfDigit}
          </span>
          <span className="truncate">{entry.text}</span>
        </div>
        <span className="text-[10px] opacity-70 tabular-nums shrink-0">
          {formatShortTime(entry.timestamp)}
        </span>
      </div>
    );
  }

  if (entry.role === 'caller') {
    return (
      <div className="rounded-lg border border-white/[0.08] bg-[#151b24] px-3 py-2">
        <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400 mb-1">
          <span className="font-semibold text-zinc-200">CALLER · VOICE PROMPT</span>
          <span className="tabular-nums">{formatShortTime(entry.timestamp)}</span>
        </div>
        <p className="text-[13px] text-zinc-100 leading-relaxed text-pretty">{entry.text}</p>
      </div>
    );
  }

  // Agent spoken response
  return (
    <div
      className={`rounded-lg border px-3 py-2 ${
        entry.interrupted
          ? 'border-amber-500/35 bg-amber-500/[0.05]'
          : 'border-sky-500/20 bg-sky-500/[0.05]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 font-mono text-[10px] mb-1">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-sky-300">OPSLINE · COMMANDER</span>
          {entry.ttftMs !== undefined && (
            <span className="rounded bg-sky-500/15 border border-sky-400/25 px-1.5 py-0.2 text-[10px] text-sky-300 tabular-nums">
              TTFT {entry.ttftMs}ms
            </span>
          )}
          {entry.streaming && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              STREAMING
            </span>
          )}
          {entry.interrupted && (
            <span className="rounded bg-amber-500/20 border border-amber-400/35 px-1.5 py-0.2 text-[10px] font-semibold text-amber-300">
              BARGE-IN INTERRUPTED
              {entry.durationUntilInterruptMs ? ` @ ${entry.durationUntilInterruptMs}ms` : ''}
            </span>
          )}
        </div>
        <span className="text-zinc-500 tabular-nums">{formatShortTime(entry.timestamp)}</span>
      </div>

      <p className="text-[13px] text-zinc-100 leading-relaxed text-pretty">
        {entry.text}
        {entry.streaming && (
          <span className="inline-block w-1.5 h-3.5 ml-1 align-middle bg-sky-400 animate-pulse" />
        )}
      </p>

      {entry.interrupted && (
        <div className="mt-1.5 pt-1.5 border-t border-amber-500/20 font-mono text-[10px] text-amber-300/90 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>Stream aborted immediately via AbortController</span>
          {entry.cancelledChars !== undefined && entry.cancelledChars > 0 && (
            <span className="tabular-nums">Cancelled {entry.cancelledChars} buffered chars</span>
          )}
        </div>
      )}
    </div>
  );
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}
