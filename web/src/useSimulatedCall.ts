import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationRelayInboundMessage, ConversationRelayOutboundMessage } from '@opsline/shared';
import { withSession } from './session.ts';

export interface WireFrame {
  id: number;
  dir: 'sent' | 'received';
  at: string;
  frame: ConversationRelayInboundMessage | ConversationRelayOutboundMessage;
}

export type CallState = 'idle' | 'connecting' | 'connected';

// Phone audio trails the token stream, so a caller has not heard the newest tokens yet.
const UNHEARD_TOKENS = 3;
const INTERRUPT_AFTER_TOKENS = 8;

function randomHex(): string {
  return Math.random().toString(16).slice(2, 10);
}

function prompt(text: string): ConversationRelayInboundMessage {
  return { type: 'prompt', voicePrompt: text, lang: 'en-US', last: true };
}

function stopSpeech() {
  window.speechSynthesis?.cancel();
}

export function useSimulatedCall() {
  const wsRef = useRef<WebSocket | null>(null);
  const queueRef = useRef<ConversationRelayInboundMessage[]>([]);
  const tokensRef = useRef<string[]>([]);
  const spokenUpToRef = useRef(0);
  const replyStartRef = useRef(0);
  const interruptWithRef = useRef<string | null>(null);
  const frameIdRef = useRef(0);
  const speechRef = useRef(false);

  const [state, setState] = useState<CallState>('idle');
  const [speaking, setSpeaking] = useState(false);
  const [frames, setFrames] = useState<WireFrame[]>([]);
  const [speech, setSpeech] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    speechRef.current = speech;
    if (!speech) stopSpeech();
  }, [speech]);

  useEffect(
    () => () => {
      wsRef.current?.close();
      stopSpeech();
    },
    [],
  );

  const log = (dir: WireFrame['dir'], frame: WireFrame['frame']) => {
    frameIdRef.current += 1;
    const entry = { id: frameIdRef.current, dir, at: new Date().toISOString(), frame };
    setFrames((prev) => [entry, ...prev].slice(0, 40));
  };

  const write = (ws: WebSocket, frame: ConversationRelayInboundMessage) => {
    ws.send(JSON.stringify(frame));
    log('sent', frame);
  };

  const clearReply = () => {
    tokensRef.current = [];
    spokenUpToRef.current = 0;
    setSpeaking(false);
    stopSpeech();
  };

  const flushSpeech = (final: boolean) => {
    if (!speechRef.current || !window.speechSynthesis) return;
    const full = tokensRef.current.join('');
    const pending = full.slice(spokenUpToRef.current);
    if (!pending.trim()) return;

    if (final) {
      spokenUpToRef.current = full.length;
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(pending.trim()));
      return;
    }

    // Speak each finished sentence as it streams so audio barge-in is audible mid-reply.
    const match = pending.match(/^[\s\S]*?[.!?](?=\s|$)/);
    if (match && match[0].trim().length >= 8) {
      spokenUpToRef.current += match[0].length;
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(match[0].trim()));
    }
  };

  const connect = useCallback(() => {
    if (wsRef.current) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}${withSession('/ws/voice')}`);
    wsRef.current = ws;
    setState('connecting');
    setFailed(false);

    ws.onopen = () => {
      setState('connected');
      write(ws, {
        type: 'setup',
        sessionId: `VX-${randomHex()}`,
        callSid: `SIM-${randomHex().toUpperCase()}`,
        from: '+14155550199',
        to: '+18005550142',
        direction: 'inbound',
        callStatus: 'in-progress',
        customParameters: { source: 'simulator' },
      });
      for (const frame of queueRef.current.splice(0)) write(ws, frame);
    };

    ws.onmessage = (evt) => {
      const frame = JSON.parse(String(evt.data)) as ConversationRelayOutboundMessage;
      log('received', frame);

      if (frame.type === 'end') {
        ws.close();
        return;
      }
      if (frame.type !== 'text') return;

      if (frame.last) {
        setSpeaking(false);
        interruptWithRef.current = null;
        flushSpeech(true);
        return;
      }

      if (tokensRef.current.length === 0) replyStartRef.current = performance.now();
      tokensRef.current.push(frame.token);
      setSpeaking(true);
      flushSpeech(false);

      const followUp = interruptWithRef.current;
      if (followUp && tokensRef.current.length >= INTERRUPT_AFTER_TOKENS) interrupt(followUp);
    };

    ws.onerror = () => setFailed(true);
    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
      queueRef.current = [];
      interruptWithRef.current = null;
      setState('idle');
      setSpeaking(false);
    };
  }, []);

  const send = (frame: ConversationRelayInboundMessage) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      write(ws, frame);
      return;
    }
    queueRef.current.push(frame);
    connect();
  };

  const say = (text: string) => {
    interruptWithRef.current = null;
    clearReply();
    send(prompt(text));
  };

  const interrupt = (followUp?: string) => {
    interruptWithRef.current = null;
    const len = tokensRef.current.length;
    const cut = len > UNHEARD_TOKENS ? len - UNHEARD_TOKENS : len > 0 ? 1 : 0;
    const heard = tokensRef.current.slice(0, cut).join('').trim();
    const elapsed = Math.round(performance.now() - replyStartRef.current);
    clearReply();
    send({ type: 'interrupt', utteranceUntilInterrupt: heard, durationUntilInterruptMs: elapsed });
    if (followUp) send(prompt(followUp));
  };

  const sayThenInterrupt = (text: string, followUp: string) => {
    say(text);
    interruptWithRef.current = followUp;
  };

  const press = (digit: string) => {
    interruptWithRef.current = null;
    clearReply();
    send({ type: 'dtmf', digit });
  };

  const hangUp = () => {
    clearReply();
    wsRef.current?.close();
  };

  return {
    state,
    speaking,
    frames,
    failed,
    speech,
    setSpeech,
    connect,
    hangUp,
    say,
    interrupt,
    sayThenInterrupt,
    press,
  };
}

export type SimulatedCall = ReturnType<typeof useSimulatedCall>;
