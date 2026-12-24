import { useEffect, useMemo, useRef, useState } from 'react';
import type { DashboardEvent, WarRoomSnapshot } from '@opsline/shared';
import { IncidentCard } from './components/IncidentCard.tsx';
import { VoiceTranscriptPanel } from './components/VoiceTranscriptPanel.tsx';
import { CallSimulatorPanel } from './components/CallSimulatorPanel.tsx';
import { TwilioSetupModal } from './components/TwilioSetupModal.tsx';
import { ActivityIcon, CodeIcon, RefreshIcon } from './components/Icons.tsx';

export default function App() {
  const [snapshot, setSnapshot] = useState<WarRoomSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string>('INC-4021');
  const [setupOpen, setSetupOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 1-second timer for live call duration counter
  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  // Live /ws/dashboard connection with automatic reconnect
  useEffect(() => {
    let closedByUnmount = false;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (closedByUnmount) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/dashboard`);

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

    // Initial HTTP hydration in parallel with WS boot
    fetch('/api/state')
      .then((res) => res.json() as Promise<WarRoomSnapshot>)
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
      const res = await fetch('/api/incidents/reset', { method: 'POST' });
      const data = (await res.json()) as { snapshot?: WarRoomSnapshot };
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      }
    } finally {
      setResetting(false);
    }
  };

  const activeIncidentsCount = useMemo(
    () => (snapshot?.incidents ?? []).filter((i) => i.status !== 'mitigated').length,
    [snapshot?.incidents],
  );

  const activeSev1Count = useMemo(
    () =>
      (snapshot?.incidents ?? []).filter(
        (i) => i.status !== 'mitigated' && i.severity === 'SEV-1',
      ).length,
    [snapshot?.incidents],
  );

  const callDurationLabel = useMemo(() => {
    const call = snapshot?.activeCall;
    if (!call || call.status !== 'connected') return null;
    const startSec = Math.floor(new Date(call.startedAt).getTime() / 1000);
    const diff = Math.max(0, nowSec - startSec);
    const mm = String(Math.floor(diff / 60)).padStart(2, '0');
    const ss = String(diff % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }, [snapshot?.activeCall, nowSec]);

  const focusedIncidentId = snapshot?.activeCall?.focusedIncidentId ?? null;

  return (
    <div className="min-h-screen bg-[#090b0f] text-[#e6edf3] flex flex-col">
      {/* Top NOC Telemetry Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0b0e14]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          {/* Brand & Live Bridge Pill */}
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-500/12 text-sky-400">
                <ActivityIcon className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold tracking-tight text-zinc-100">
                    OPSLINE
                  </span>
                  <span className="rounded border border-white/[0.09] bg-white/[0.04] px-1.5 py-0.2 font-mono text-[10px] text-zinc-400">
                    TWILIO CONVERSATIONRELAY
                  </span>
                </div>
                <div className="font-mono text-[10px] text-zinc-500">
                  VOICE INCIDENT COMMANDER · REAL-TIME SRE WAR ROOM
                </div>
              </div>
            </div>

            <div className="hidden md:block h-6 w-px bg-white/[0.08]" />

            {/* Live Call Indicator */}
            {snapshot?.activeCall?.status === 'connected' ? (
              <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                <span className="font-semibold">LIVE CALL</span>
                <span className="text-emerald-200/80">{snapshot.activeCall.callSid}</span>
                {callDurationLabel && (
                  <span className="tabular-nums text-emerald-100 font-semibold">
                    {callDurationLabel}
                  </span>
                )}
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 font-mono text-xs text-zinc-400">
                <span
                  className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-sky-400' : 'bg-red-400'}`}
                />
                <span>{wsConnected ? 'WAR-ROOM SYNCED · STANDBY' : 'RECONNECTING...'}</span>
              </div>
            )}
          </div>

          {/* Live KPI Telemetry Strip + Actions */}
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="hidden lg:flex items-center gap-2 font-mono text-[11px]">
              <KpiChip
                label="ACTIVE"
                value={`${activeIncidentsCount}/3`}
                accent={activeSev1Count > 0 ? 'red' : 'emerald'}
              />
              <KpiChip
                label="AVG TTFT"
                value={
                  snapshot?.activeCall?.avgTtftMs != null
                    ? `${snapshot.activeCall.avgTtftMs}ms`
                    : '--'
                }
                accent="sky"
              />
              <KpiChip
                label="BARGE-INS"
                value={String(snapshot?.activeCall?.bargeInCount ?? 0)}
                accent="amber"
              />
              <KpiChip
                label="ENGINE"
                value={
                  snapshot?.runtimeConfig.llmMode === 'openai-compat'
                    ? snapshot.runtimeConfig.llmModel
                    : 'SMART-DEMO'
                }
                accent="neutral"
              />
            </div>

            <button
              type="button"
              onClick={handleResetDemo}
              disabled={resetting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#141923] px-2.5 py-1.5 font-mono text-xs font-medium text-zinc-200 hover:border-white/20 hover:bg-[#1a212e] transition-colors active:scale-[0.96] disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} />
              Reset Demo
            </button>

            <button
              type="button"
              onClick={() => setSetupOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2.5 py-1.5 font-mono text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors active:scale-[0.96]"
            >
              <CodeIcon className="h-3.5 w-3.5" />
              Twilio TwiML
            </button>
          </div>
        </div>
      </header>

      {/* Main 3-Column War-Room Workspace */}
      <main className="mx-auto w-full max-w-[1680px] flex-1 p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Column: Production Incident Fleet */}
        <section className="lg:col-span-4 space-y-3">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Production Incident Fleet
            </h2>
            <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
              {activeSev1Count > 0 ? `${activeSev1Count} SEV-1 ACTIVE` : 'NO SEV-1 ACTIVE'}
            </span>
          </div>

          <div className="space-y-3">
            {(snapshot?.incidents ?? []).map((incident) => (
              <IncidentCard
                key={incident.id}
                incident={incident}
                isSelected={selectedIncidentId === incident.id}
                isVoiceFocused={
                  snapshot?.activeCall?.status === 'connected' &&
                  focusedIncidentId === incident.id
                }
                pendingApproval={snapshot?.pendingApproval ?? null}
                onSelect={() => setSelectedIncidentId(incident.id)}
              />
            ))}
          </div>
        </section>

        {/* Center Column: Voice Transcript & Tool Call Timeline */}
        <section className="lg:col-span-5 lg:h-[calc(100vh-92px)] lg:sticky lg:top-[76px]">
          <VoiceTranscriptPanel
            transcript={snapshot?.transcript ?? []}
            toolEvents={snapshot?.toolEvents ?? []}
            statusUpdates={snapshot?.statusUpdates ?? []}
            pages={snapshot?.pages ?? []}
          />
        </section>

        {/* Right Column: Interactive Browser <ConversationRelay> Simulator */}
        <section className="lg:col-span-3 lg:h-[calc(100vh-92px)] lg:sticky lg:top-[76px]">
          <CallSimulatorPanel pendingApproval={snapshot?.pendingApproval ?? null} />
        </section>
      </main>

      <TwilioSetupModal open={setupOpen} onClose={() => setSetupOpen(false)} />
    </div>
  );
}

function KpiChip({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: 'red' | 'emerald' | 'sky' | 'amber' | 'neutral';
}) {
  const valueColor =
    accent === 'red'
      ? 'text-red-400'
      : accent === 'emerald'
        ? 'text-emerald-400'
        : accent === 'sky'
          ? 'text-sky-300'
          : accent === 'amber'
            ? 'text-amber-300'
            : 'text-zinc-200';

  return (
    <div className="flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-[#111620] px-2 py-1">
      <span className="text-[10px] text-zinc-500">{label}</span>
      <span className={`font-semibold tabular-nums ${valueColor}`}>{value}</span>
    </div>
  );
}
