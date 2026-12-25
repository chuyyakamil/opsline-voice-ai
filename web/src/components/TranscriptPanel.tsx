import { useEffect, useRef } from 'react';
import type { RuntimeConfigInfo, TranscriptEntry, VoiceCallSession } from '@opsline/shared';
import { clock } from '../format.ts';

interface TranscriptPanelProps {
  transcript: TranscriptEntry[];
  call: VoiceCallSession | null;
  llmMode?: RuntimeConfigInfo['llmMode'];
}

export function TranscriptPanel({ transcript, call, llmMode }: TranscriptPanelProps) {
  const ttftNote = llmMode === 'smart-demo' ? ' (local demo)' : '';
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript]);

  return (
    <section className="panel flex min-h-0 flex-col overflow-hidden lg:flex-[3]" aria-labelledby="transcript-title">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3">
        <h2 id="transcript-title" className="text-sm font-semibold">
          Call transcript
        </h2>
        <dl className="flex gap-4 text-xs text-ink-2">
          <Stat label="First token" value={call?.avgTtftMs != null ? `${call.avgTtftMs} ms avg${ttftNote}` : 'none yet'} />
          <Stat label="Interruptions" value={String(call?.bargeInCount ?? 0)} />
        </dl>
      </header>
      <div ref={scrollRef} className="max-h-[420px] flex-1 overflow-y-auto lg:max-h-none" tabIndex={0}>
        {transcript.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-ink-2">
            No call yet. Run step 1 in the call simulator.
          </p>
        ) : (
          <ol className="divide-y divide-line">
            {transcript.map((entry) => (
              <Row key={entry.id} entry={entry} />
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-1.5">
      <dt>{label}</dt>
      <dd className="font-mono text-ink tabular-nums">{value}</dd>
    </div>
  );
}

const SPEAKER: Record<TranscriptEntry['role'], string> = {
  caller: 'Caller',
  agent: 'OpsLine',
  system: 'System',
  dtmf: 'Keypad',
};

function Row({ entry }: { entry: TranscriptEntry }) {
  return (
    <li className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 px-4 py-2.5">
      <div className="text-xs leading-5">
        <div className={entry.role === 'caller' || entry.role === 'dtmf' ? 'font-medium' : 'text-ink-2'}>
          {SPEAKER[entry.role]}
        </div>
        <div className="font-mono text-ink-2 tabular-nums">{clock(entry.timestamp)}</div>
      </div>
      <div className="min-w-0 text-sm leading-5 text-pretty break-words">
        {entry.role === 'dtmf' && (
          <kbd className="mr-2 rounded border border-line-strong px-1.5 font-mono text-xs">{entry.dtmfDigit}</kbd>
        )}
        {entry.role === 'agent' ? <AgentText entry={entry} /> : <span className={entry.role === 'system' ? 'text-ink-2' : ''}>{entry.text}</span>}
      </div>
    </li>
  );
}

function AgentText({ entry }: { entry: TranscriptEntry }) {
  const heard = entry.utteranceUntilInterrupt;
  const cut = entry.interrupted && heard !== undefined && entry.text.startsWith(heard);

  return (
    <>
      {cut ? (
        <>
          {heard}
          <s className="text-ink-2">{entry.text.slice(heard.length)}</s>
        </>
      ) : (
        entry.text || (!entry.streaming && <span className="text-ink-2">Cancelled before it spoke.</span>)
      )}
      <p className="mt-0.5 text-xs text-ink-2 tabular-nums">
        {entry.interrupted
          ? `Interrupted at ${entry.durationUntilInterruptMs ?? 0} ms, ${entry.cancelledChars ?? 0} characters unheard, stream cancelled`
          : entry.streaming
            ? 'Speaking'
            : entry.ttftMs !== undefined && `First token ${entry.ttftMs} ms`}
      </p>
    </>
  );
}
