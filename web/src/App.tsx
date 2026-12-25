import { useEffect, useRef, useState } from 'react';
import type { DashboardEvent, ConsoleSnapshot } from '@opsline/shared';
import { CallSimulatorPanel } from './components/CallSimulatorPanel.tsx';
import { IncidentDetail } from './components/IncidentDetail.tsx';
import { IncidentList } from './components/IncidentList.tsx';
import { RollbackGate } from './components/RollbackGate.tsx';
import { ToolTimeline } from './components/ToolTimeline.tsx';
import { TranscriptPanel } from './components/TranscriptPanel.tsx';
import { TwilioSetupModal } from './components/TwilioSetupModal.tsx';
import { withSession } from './session.ts';
import { useSimulatedCall } from './useSimulatedCall.ts';

export default function App() {
  const [snapshot, setSnapshot] = useState<ConsoleSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string>('INC-4021');
  const [setupOpen, setSetupOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetCount, setResetCount] = useState(0);
  const simulatedCall = useSimulatedCall();
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let closedByUnmount = false;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (closedByUnmount) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}${withSession('/ws/dashboard')}`);

      ws.onopen = () => {
        setWsConnected(true);
      };

      ws.onmessage = (evt) => {
        let msg: DashboardEvent;
        try {
          msg = JSON.parse(String(evt.data)) as DashboardEvent;
        } catch {
          return;
        }
        applyEvent(msg);
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closedByUnmount) {
          reconnectTimerRef.current = setTimeout(connect, 1500);
        }
      };
    };

    const applyEvent = (msg: DashboardEvent) => {
      setSnapshot((prev) => {
        if (msg.type === 'snapshot') {
          return msg.payload;
        }
        if (!prev) return prev;

        switch (msg.type) {
          case 'telemetry_tick':
            return {
              ...prev,
              incidents: msg.payload.incidents,
              serverTime: msg.payload.serverTime,
            };

          case 'incident_updated':
            return {
              ...prev,
              incidents: prev.incidents.map((inc) =>
                inc.id === msg.payload.incident.id ? msg.payload.incident : inc,
              ),
            };

          case 'call_updated':
            return {
              ...prev,
              activeCall: msg.payload.activeCall,
            };

          case 'approval_updated':
            return {
              ...prev,
              pendingApproval: msg.payload.pendingApproval,
            };

          case 'transcript_entry': {
            const exists = prev.transcript.some((t) => t.id === msg.payload.entry.id);
            const nextTranscript = exists
              ? prev.transcript.map((t) =>
                  t.id === msg.payload.entry.id ? msg.payload.entry : t,
                )
              : [...prev.transcript, msg.payload.entry].slice(-120);
            return { ...prev, transcript: nextTranscript };
          }

          case 'transcript_delta':
            return {
              ...prev,
              transcript: prev.transcript.map((t) =>
                t.id === msg.payload.id
                  ? {
                      ...t,
                      text: msg.payload.fullText,
                      ttftMs: t.ttftMs ?? msg.payload.ttftMs,
                    }
                  : t,
              ),
            };

          case 'voice_interrupt':
            return {
              ...prev,
              transcript: prev.transcript.map((t) =>
                t.id === msg.payload.id
                  ? {
                      ...t,
                      streaming: false,
                      interrupted: true,
                      utteranceUntilInterrupt: msg.payload.utteranceUntilInterrupt,
                      cancelledChars: msg.payload.cancelledChars,
                      durationUntilInterruptMs: msg.payload.durationUntilInterruptMs,
                    }
                  : t,
              ),
            };

          case 'tool_invoked':
            return {
              ...prev,
              toolEvents: [msg.payload.event, ...prev.toolEvents].slice(0, 60),
            };

          case 'status_update_posted':
            return {
              ...prev,
              statusUpdates: [msg.payload.update, ...prev.statusUpdates],
            };

          case 'page_dispatched':
            return {
              ...prev,
              pages: [msg.payload.dispatch, ...prev.pages],
            };

          default:
            return prev;
        }
      });
    };

    // Covers the gap until the socket sends its first snapshot
    fetch(withSession('/api/state'))
      .then((res) => {
        if (!res.ok) throw new Error(`state ${res.status}`);
        return res.json() as Promise<ConsoleSnapshot>;
      })
      .then((data) => setSnapshot((prev) => prev ?? data))
      .catch(() => {});

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      ws?.close();
    };
  }, []);

  const handleResetDemo = async () => {
    setResetting(true);
    try {
      const res = await fetch(withSession('/api/incidents/reset'), { method: 'POST' });
      const data = (await res.json()) as { snapshot?: ConsoleSnapshot };
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        setResetCount((n) => n + 1);
      }
    } finally {
      setResetting(false);
    }
  };

  const call = snapshot?.activeCall ?? null;
  const callLive = call?.status === 'connected';
  const callFocusId = callLive ? call.focusedIncidentId : null;

  useEffect(() => {
    if (callFocusId) setSelectedIncidentId(callFocusId);
  }, [callFocusId]);

  const incidents = snapshot?.incidents ?? [];
  const selected = incidents.find((i) => i.id === selectedIncidentId) ?? incidents[0];
  const approval = snapshot?.pendingApproval ?? null;

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line px-4 py-2.5">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="text-[15px] font-semibold">OpsLine</h1>
          <p className="flex items-center gap-2 text-[13px]" role="status">
            <span className={`size-2 rounded-full ${wsConnected ? 'bg-ok' : 'bg-crit'}`} aria-hidden="true" />
            {!wsConnected ? (
              'Reconnecting to server'
            ) : callLive ? (
              <>
                {call.source === 'simulator' ? 'Simulated call' : 'Phone call'}
                <span className="font-mono tabular-nums">{duration(call.startedAt, nowSec)}</span>
              </>
            ) : (
              'Connected, no active call'
            )}
          </p>
          <p className="text-[13px] text-ink-2">
            Simulated incidents, agent:{' '}
            {snapshot?.runtimeConfig.llmMode === 'openai-compat' ? snapshot.runtimeConfig.llmModel : 'Smart Demo (local)'}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn" onClick={handleResetDemo} disabled={resetting}>
            Reset demo
          </button>
          <button type="button" className="btn" onClick={() => setSetupOpen(true)}>
            Twilio setup
          </button>
        </div>
      </header>

      {/* Phones get gate and simulator right after the incident list, so columns dissolve below lg */}
      <main className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:grid lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)_minmax(320px,360px)] lg:grid-rows-[minmax(0,1fr)]">
        <div className="contents min-h-0 flex-col gap-3 lg:flex">
          <div className="order-1 shrink-0 lg:order-none">
            <IncidentList
              incidents={incidents}
              selectedId={selected?.id ?? ''}
              callFocusId={callFocusId}
              approval={approval}
              onSelect={setSelectedIncidentId}
            />
          </div>
          <div className="order-4 flex min-h-0 flex-col lg:order-none lg:flex-1">
            {selected && <IncidentDetail incident={selected} />}
          </div>
        </div>

        <div className="order-3 flex min-h-0 flex-col gap-3 lg:order-none">
          <TranscriptPanel transcript={snapshot?.transcript ?? []} call={call} llmMode={snapshot?.runtimeConfig.llmMode} />
          <ToolTimeline
            events={snapshot?.toolEvents ?? []}
            statusUpdates={snapshot?.statusUpdates ?? []}
            pages={snapshot?.pages ?? []}
            approval={approval}
          />
        </div>

        <div className="order-2 flex min-h-0 flex-col gap-3 lg:order-none">
          <RollbackGate
            approval={approval}
            connected={simulatedCall.state === 'connected'}
            onDigit={simulatedCall.press}
          />
          <CallSimulatorPanel
            key={resetCount}
            call={simulatedCall}
            reply={snapshot?.transcript.filter((t) => t.role === 'agent').at(-1)?.text ?? ''}
            gatePending={approval?.status === 'pending'}
          />
        </div>
      </main>

      <TwilioSetupModal open={setupOpen} onClose={() => setSetupOpen(false)} />
    </div>
  );
}

function duration(startedAt: string, nowSec: number): string {
  const total = Math.max(0, nowSec - Math.floor(Date.parse(startedAt) / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
