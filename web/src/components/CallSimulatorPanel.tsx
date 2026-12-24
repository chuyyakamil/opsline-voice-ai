import { useEffect, useRef, useState } from 'react';
import type {
  ConversationRelayInboundMessage,
  ConversationRelayOutboundMessage,
  PendingApproval,
} from '@opsline/shared';
import {
  CodeIcon,
  PhoneIcon,
  PhoneOffIcon,
  SendIcon,
  VolumeIcon,
  VolumeMuteIcon,
  ZapIcon,
} from './Icons.tsx';

interface CallSimulatorPanelProps {
  pendingApproval: PendingApproval | null;
}

interface WireFrameLog {
  id: number;
  dir: 'tx' | 'rx';
  ts: string;
  frame: ConversationRelayInboundMessage | ConversationRelayOutboundMessage;
}

const QUICK_PROMPTS = [
  { label: '1. Active Incidents', text: "What's on fire right now?" },
  { label: '2. Inspect Logs', text: 'Inspect logs on checkout API' },
  { label: '3. Deploy Diff', text: 'Check the deploy diff for v2.18.4' },
  { label: '4. Arm Rollback', text: 'Roll back checkout API now' },
  { label: '5. Status Update', text: 'Post a status update for checkout API' },
  { label: 'Page Payments SRE', text: 'Page secondary payments on-call' },
];

const KEYPAD_KEYS = [
  { digit: '1', sub: 'CONFIRM' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*', sub: '' },
  { digit: '0', sub: 'ABORT' },
  { digit: '#', sub: '' },
];

export function CallSimulatorPanel({ pendingApproval }: CallSimulatorPanelProps) {
  const wsRef = useRef<WebSocket | null>(null);
  const frameSeqRef = useRef(0);
  const streamTextRef = useRef('');
  const turnStartRef = useRef<number>(0);

  const [connected, setConnected] = useState(false);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [liveBuffer, setLiveBuffer] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [showWireLog, setShowWireLog] = useState(false);
  const [wireFrames, setWireFrames] = useState<WireFrameLog[]>([]);
  const audioEnabledRef = useRef(false);

  useEffect(() => {
    audioEnabledRef.current = audioEnabled;
    if (!audioEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, [audioEnabled]);

  useEffect(() => {
    return () => {
      wsRef.current?.close();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const appendWireFrame = (
    dir: 'tx' | 'rx',
    frame: ConversationRelayInboundMessage | ConversationRelayOutboundMessage,
  ) => {
    frameSeqRef.current += 1;
    const entry: WireFrameLog = {
      id: frameSeqRef.current,
      dir,
      ts: new Date().toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      frame,
    };
    setWireFrames((prev) => [entry, ...prev].slice(0, 40));
  };

  const sendInbound = (frame: ConversationRelayInboundMessage) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(frame));
    appendWireFrame('tx', frame);
  };

  const connectCall = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/voice`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      const callSid = `SIM-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
      const setupFrame: ConversationRelayInboundMessage = {
        type: 'setup',
        sessionId: `VX-${Math.random().toString(16).slice(2, 10)}`,
        callSid,
        from: '+14155550199',
        to: '+18005550142',
        direction: 'inbound',
        callStatus: 'in-progress',
        customParameters: { source: 'simulator' },
      };
      sendInbound(setupFrame);
    };

    ws.onmessage = (evt) => {
      let frame: ConversationRelayOutboundMessage;
      try {
        frame = JSON.parse(String(evt.data)) as ConversationRelayOutboundMessage;
      } catch {
        return;
      }
      appendWireFrame('rx', frame);

      if (frame.type === 'text') {
        if (!frame.last) {
          if (!streamTextRef.current) {
            turnStartRef.current = performance.now();
          }
          setAgentSpeaking(true);
          streamTextRef.current += frame.token;
          setLiveBuffer(streamTextRef.current);
        } else {
          const finalSpeech = streamTextRef.current;
          setAgentSpeaking(false);
          if (audioEnabledRef.current && finalSpeech && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel();
            const utt = new SpeechSynthesisUtterance(finalSpeech);
            utt.rate = 1.08;
            window.speechSynthesis.speak(utt);
          }
        }
      } else if (frame.type === 'end') {
        setAgentSpeaking(false);
        ws.close();
      }
    };

    ws.onclose = () => {
      setConnected(false);
      setAgentSpeaking(false);
      wsRef.current = null;
    };
  };

  const disconnectCall = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    wsRef.current?.close();
    wsRef.current = null;
    setConnected(false);
    setAgentSpeaking(false);
  };

  const sendPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (!connected) {
      connectCall();
      setTimeout(() => {
        streamTextRef.current = '';
        setLiveBuffer('');
        sendInbound({ type: 'prompt', voicePrompt: trimmed, lang: 'en-US', last: true });
      }, 180);
      return;
    }
    streamTextRef.current = '';
    setLiveBuffer('');
    sendInbound({ type: 'prompt', voicePrompt: trimmed, lang: 'en-US', last: true });
  };

  const triggerBargeIn = (followUpPrompt?: string) => {
    if (!connected) return;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    const heard = streamTextRef.current.trim() || 'Checking checkout api';
    const elapsedMs = turnStartRef.current
      ? Math.max(120, Math.round(performance.now() - turnStartRef.current))
      : 380;
    setAgentSpeaking(false);
    sendInbound({
      type: 'interrupt',
      utteranceUntilInterrupt: heard,
      durationUntilInterruptMs: elapsedMs,
    });

    if (followUpPrompt) {
      streamTextRef.current = '';
      setLiveBuffer('');
      setTimeout(() => {
        sendInbound({
          type: 'prompt',
          voicePrompt: followUpPrompt,
          lang: 'en-US',
          last: true,
        });
      }, 90);
    }
  };

  const sendDtmf = (digit: string) => {
    if (!connected) return;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    streamTextRef.current = '';
    setLiveBuffer('');
    setAgentSpeaking(false);
    sendInbound({ type: 'dtmf', digit });
  };

  const gatePending = pendingApproval?.status === 'pending';

  return (
    <section className="flex flex-col rounded-xl border border-white/[0.07] bg-[#0f131a] overflow-hidden h-full">
      {/* Simulator Header */}
      <header className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2.5 shrink-0">
        <div>
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-100">
            ConversationRelay Simulator
          </h2>
          <p className="font-mono text-[10px] text-zinc-500 mt-0.5">
            REAL WS /ws/voice WIRE PROTOCOL
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAudioEnabled((v) => !v)}
          title={audioEnabled ? 'Mute browser speech playback' : 'Enable browser speech playback'}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors active:scale-[0.96] ${
            audioEnabled
              ? 'border-sky-400/40 bg-sky-500/15 text-sky-300'
              : 'border-white/[0.08] bg-[#151b24] text-zinc-400 hover:text-zinc-200'
          }`}
          aria-label="Toggle speech synthesis playback"
        >
          {audioEnabled ? <VolumeIcon className="h-4 w-4" /> : <VolumeMuteIcon className="h-4 w-4" />}
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* Call Connect / Speaking Telemetry Box */}
        <div className="rounded-lg border border-white/[0.07] bg-[#0a0d12] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.6)]' : 'bg-zinc-600'
                }`}
              />
              <span className="font-mono text-xs font-semibold text-zinc-200">
                {connected ? 'BRIDGE ACTIVE' : 'BRIDGE STANDBY'}
              </span>
            </div>

            {connected ? (
              <button
                type="button"
                onClick={disconnectCall}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-500/15 border border-red-500/35 px-3 py-1.5 font-mono text-xs font-semibold text-red-300 hover:bg-red-500/25 transition-colors active:scale-[0.96]"
              >
                <PhoneOffIcon className="h-3.5 w-3.5" />
                Hang Up
              </button>
            ) : (
              <button
                type="button"
                onClick={connectCall}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors active:scale-[0.96]"
              >
                <PhoneIcon className="h-3.5 w-3.5" />
                Connect Call
              </button>
            )}
          </div>

          {/* Live Voice Stream Visualizer */}
          <div className="mt-2.5 flex items-center justify-between gap-3 rounded-md bg-[#0f131a] border border-white/[0.05] px-2.5 py-2">
            <div className="flex items-end gap-1 h-4">
              {[0, 120, 240, 80, 180].map((delay, idx) => (
                <span
                  key={idx}
                  className={`w-1 rounded-full ${
                    agentSpeaking ? 'bg-sky-400 h-4 voice-bar' : 'bg-zinc-700 h-1.5'
                  }`}
                  style={agentSpeaking ? { animationDelay: `${delay}ms` } : undefined}
                />
              ))}
            </div>
            <div className="flex-1 min-w-0 font-mono text-[11px] text-zinc-400 truncate">
              {agentSpeaking
                ? liveBuffer || 'Streaming TTS tokens...'
                : connected
                  ? 'Listening for voice prompt or DTMF...'
                  : 'Connect to open Twilio ConversationRelay session'}
            </div>
          </div>
        </div>

        {/* Mid-Sentence Barge-In Controls */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            <span>Barge-In Interruption Controls</span>
            <span className={agentSpeaking ? 'text-amber-400 font-semibold' : ''}>
              {agentSpeaking ? 'STREAM LIVE — INTERRUPT NOW' : 'READY'}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <button
              type="button"
              disabled={!connected}
              onClick={() => triggerBargeIn()}
              className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 font-mono text-xs font-semibold transition-colors active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed ${
                agentSpeaking
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                  : 'border-white/[0.09] bg-[#151b24] text-zinc-300 hover:border-amber-400/40 hover:text-amber-200'
              }`}
            >
              <ZapIcon className="h-3.5 w-3.5" />
              Interrupt Mid-Sentence (Barge-In)
            </button>
            <button
              type="button"
              disabled={!connected}
              onClick={() => triggerBargeIn('Wait, check the database latency first')}
              className="rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 font-mono text-[11px] font-medium text-amber-200 hover:bg-amber-500/15 transition-colors active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Barge-In → &ldquo;Wait, check the database latency first&rdquo;
            </button>
          </div>
        </div>

        {/* Guided SRE Voice Prompts */}
        <div className="space-y-1.5">
          <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            Quick Voice Turns (1-Click Demo Flow)
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {QUICK_PROMPTS.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => sendPrompt(item.text)}
                className="rounded-lg border border-white/[0.08] bg-[#151b24] px-2.5 py-2 text-left hover:border-sky-400/35 hover:bg-[#19212c] transition-colors active:scale-[0.96]"
              >
                <div className="font-mono text-[11px] font-semibold text-zinc-200 truncate">
                  {item.label}
                </div>
                <div className="text-[10px] text-zinc-500 truncate mt-0.5">{item.text}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Custom Caller Speech Prompt Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!customPrompt.trim()) return;
            sendPrompt(customPrompt);
            setCustomPrompt('');
          }}
          className="flex gap-1.5"
        >
          <input
            type="text"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="Speak a custom caller utterance..."
            className="flex-1 min-w-0 rounded-lg border border-white/[0.09] bg-[#0a0d12] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-400/50 focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Send voice prompt"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-sky-400/35 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 transition-colors active:scale-[0.96] shrink-0"
          >
            <SendIcon className="h-3.5 w-3.5" />
          </button>
        </form>

        {/* Real Telephone DTMF Keypad */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider">
            <span className="text-zinc-500">DTMF Verification Keypad</span>
            {gatePending ? (
              <span className="text-amber-400 font-semibold">PRESS [1] CONFIRM · [0] ABORT</span>
            ) : (
              <span className="text-zinc-500">STANDBY</span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {KEYPAD_KEYS.map((key) => {
              const isConfirmKey = key.digit === '1' && gatePending;
              const isAbortKey = key.digit === '0' && gatePending;
              const style = isConfirmKey
                ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30 shadow-[0_0_0_1px_rgba(16,185,129,0.25)]'
                : isAbortKey
                  ? 'border-red-400/60 bg-red-500/20 text-red-200 hover:bg-red-500/30 shadow-[0_0_0_1px_rgba(239,68,68,0.25)]'
                  : 'border-white/[0.07] bg-[#141923] text-zinc-200 hover:border-white/20 hover:bg-[#1a212e]';

              return (
                <button
                  key={key.digit}
                  type="button"
                  disabled={!connected}
                  onClick={() => sendDtmf(key.digit)}
                  className={`flex flex-col items-center justify-center rounded-lg border py-2 transition-colors active:scale-[0.96] disabled:opacity-35 disabled:cursor-not-allowed ${style}`}
                >
                  <span className="font-mono text-sm font-bold leading-none tabular-nums">
                    {key.digit}
                  </span>
                  {key.sub && (
                    <span className="font-mono text-[9px] tracking-wider opacity-75 mt-1">
                      {key.sub}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Raw Twilio ConversationRelay Wire Frame Inspector */}
        <div className="rounded-lg border border-white/[0.07] bg-[#0a0d12] overflow-hidden">
          <button
            type="button"
            onClick={() => setShowWireLog((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 font-mono text-[11px] text-zinc-400 hover:text-zinc-200 transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <CodeIcon className="h-3.5 w-3.5" />
              Raw ConversationRelay JSON Frames
            </span>
            <span className="tabular-nums text-zinc-500">{wireFrames.length}</span>
          </button>
          {showWireLog && (
            <div className="max-h-48 overflow-y-auto border-t border-white/[0.06] p-2 space-y-1 font-mono text-[10px]">
              {wireFrames.length === 0 ? (
                <div className="text-zinc-500 px-1 py-2">No frames captured yet.</div>
              ) : (
                wireFrames.map((item) => (
                  <div
                    key={item.id}
                    className="rounded bg-[#07090d] px-2 py-1 text-zinc-300 break-all"
                  >
                    <span
                      className={
                        item.dir === 'tx' ? 'text-amber-400 font-semibold' : 'text-sky-400 font-semibold'
                      }
                    >
                      {item.dir === 'tx' ? '→ TX' : '← RX'}
                    </span>{' '}
                    <span className="text-zinc-500 tabular-nums">{item.ts}</span>{' '}
                    <span>{JSON.stringify(item.frame)}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
