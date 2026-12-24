import crypto from 'node:crypto';
import type WebSocket from 'ws';
import type {
  ConversationRelayInboundMessage,
  ConversationRelayOutboundMessage,
  TranscriptEntry,
  VoiceCallSession,
} from '@opsline/shared';
import type { OpsLineConfig } from './config.js';
import type { IncidentEngine } from './incidentEngine.js';
import type { DashboardHub } from './dashboardHub.js';
import {
  chunkTextForVoiceStreaming,
  streamVoiceTurn,
  type ChatMessage,
} from './agent/llmRouter.js';

interface ActiveTurnState {
  turnId: string;
  transcriptId: string;
  abortController: AbortController;
  startedAtPerf: number;
  emittedText: string;
  firstTokenEmitted: boolean;
}

export class VoiceSessionHandler {
  private socket: WebSocket;
  private engine: IncidentEngine;
  private hub: DashboardHub;
  private config: OpsLineConfig;

  private session: VoiceCallSession | null = null;
  private history: ChatMessage[] = [];
  private activeTurn: ActiveTurnState | null = null;
  private promptBuffer = '';

  constructor(params: {
    socket: WebSocket;
    engine: IncidentEngine;
    hub: DashboardHub;
    config: OpsLineConfig;
  }) {
    this.socket = params.socket;
    this.engine = params.engine;
    this.hub = params.hub;
    this.config = params.config;

    this.socket.on('message', (data) => {
      void this.handleRawMessage(String(data));
    });

    this.socket.on('close', () => {
      this.cleanupOnDisconnect();
    });

    this.socket.on('error', () => {
      this.cleanupOnDisconnect();
    });
  }

  private sendFrame(frame: ConversationRelayOutboundMessage): void {
    if (this.socket.readyState === 1) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  private async handleRawMessage(raw: string): Promise<void> {
    let msg: ConversationRelayInboundMessage;
    try {
      msg = JSON.parse(raw) as ConversationRelayInboundMessage;
    } catch {
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'setup':
        this.handleSetup(msg);
        break;
      case 'prompt':
        await this.handlePrompt(msg);
        break;
      case 'interrupt':
        this.handleInterrupt(msg);
        break;
      case 'dtmf':
        await this.handleDtmf(msg.digit);
        break;
      case 'error':
        this.handleRelayError(msg.description);
        break;
    }
  }

  private handleSetup(msg: Extract<ConversationRelayInboundMessage, { type: 'setup' }>): void {
    const callSid = msg.callSid || `CA${crypto.randomBytes(8).toString('hex')}`;
    const sessionId = msg.sessionId || `VX${crypto.randomBytes(6).toString('hex')}`;
    const source: 'twilio' | 'simulator' =
      msg.customParameters?.source === 'simulator' || callSid.startsWith('SIM-') ? 'simulator' : 'twilio';

    this.session = {
      callSid,
      sessionId,
      from: msg.from ?? '+14155550199',
      to: msg.to ?? '+18005550142',
      status: 'connected',
      source,
      focusedIncidentId: 'INC-4021',
      startedAt: new Date().toISOString(),
      ttftSamplesMs: [],
      avgTtftMs: null,
      bargeInCount: 0,
      dtmfCount: 0,
      activeTurnId: null,
    };

    this.history = [];
    this.hub.setActiveCall(this.session);

    const sysEntry: TranscriptEntry = {
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId: 'setup',
      callSid,
      role: 'system',
      text: `Twilio ConversationRelay connected (${source.toUpperCase()} · ${this.session.from} -> ${this.session.to})`,
      timestamp: new Date().toISOString(),
    };
    this.hub.addTranscriptEntry(sysEntry);
  }

  private ensureSession(): VoiceCallSession {
    if (!this.session) {
      this.handleSetup({
        type: 'setup',
        callSid: `SIM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        sessionId: `VX-${crypto.randomBytes(4).toString('hex')}`,
        from: '+14155550199',
        to: '+18005550142',
        customParameters: { source: 'simulator' },
      });
    }
    return this.session!;
  }

  private async handlePrompt(msg: Extract<ConversationRelayInboundMessage, { type: 'prompt' }>): Promise<void> {
    const session = this.ensureSession();
    const piece = (msg.voicePrompt ?? msg.text ?? '').trim();
    if (!piece) return;

    // Buffer interim segments until Twilio marks last: true (or omits last)
    if (msg.last === false) {
      this.promptBuffer = this.promptBuffer ? `${this.promptBuffer} ${piece}` : piece;
      return;
    }

    const utterance = this.promptBuffer ? `${this.promptBuffer} ${piece}` : piece;
    this.promptBuffer = '';

    // Cancel any in-flight speech if caller spoke a new turn before an explicit interrupt arrived
    if (this.activeTurn) {
      this.activeTurn.abortController.abort();
      this.activeTurn = null;
    }

    const turnId = `TURN-${crypto.randomBytes(3).toString('hex')}`;
    const promptReceivedPerf = performance.now();

    this.history.push({ role: 'user', content: utterance });
    this.hub.addTranscriptEntry({
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId,
      callSid: session.callSid,
      role: 'caller',
      text: utterance,
      timestamp: new Date().toISOString(),
    });

    const transcriptId = `TR-${crypto.randomBytes(3).toString('hex')}`;
    const abortController = new AbortController();
    const turnState: ActiveTurnState = {
      turnId,
      transcriptId,
      abortController,
      startedAtPerf: promptReceivedPerf,
      emittedText: '',
      firstTokenEmitted: false,
    };
    this.activeTurn = turnState;
    session.activeTurnId = turnId;
    this.hub.setActiveCall(session);

    this.hub.addTranscriptEntry({
      id: transcriptId,
      turnId,
      callSid: session.callSid,
      role: 'agent',
      text: '',
      streaming: true,
      timestamp: new Date().toISOString(),
    });

    const outcome = await streamVoiceTurn({
      callSid: session.callSid,
      utterance,
      focusedIncidentId: session.focusedIncidentId,
      history: this.history,
      engine: this.engine,
      config: this.config,
      signal: abortController.signal,
      onToken: (token) => {
        if (abortController.signal.aborted) return;
        let ttftMs: number | undefined;
        if (!turnState.firstTokenEmitted) {
          turnState.firstTokenEmitted = true;
          ttftMs = Math.max(1, Math.round(performance.now() - turnState.startedAtPerf));
          session.ttftSamplesMs.push(ttftMs);
          const sum = session.ttftSamplesMs.reduce((a, b) => a + b, 0);
          session.avgTtftMs = Math.round(sum / session.ttftSamplesMs.length);
          this.hub.setActiveCall(session);
        }
        turnState.emittedText += token;

        this.sendFrame({
          type: 'text',
          token,
          last: false,
          interruptible: true,
        });

        this.hub.updateTranscriptDelta({
          id: transcriptId,
          turnId,
          token,
          fullText: turnState.emittedText,
          ttftMs,
        });
      },
    });

    session.focusedIncidentId = outcome.focusedIncidentId;

    // Only emit final turn terminator if NOT interrupted/aborted
    if (!abortController.signal.aborted && !outcome.aborted) {
      this.sendFrame({
        type: 'text',
        token: '',
        last: true,
      });
      this.hub.finalizeTranscriptEntry(transcriptId, turnState.emittedText);
      this.history.push({ role: 'assistant', content: turnState.emittedText });

      if (this.activeTurn?.turnId === turnId) {
        this.activeTurn = null;
        session.activeTurnId = null;
        this.hub.setActiveCall(session);
      }

      if (outcome.shouldEndCall) {
        const mitigated = this.engine
          .getIncidents()
          .filter((i) => i.status === 'mitigated')
          .map((i) => i.id);
        this.sendFrame({
          type: 'end',
          handoffData: JSON.stringify({
            reason: outcome.handoffReason ?? 'caller_completed',
            mitigatedIncidents: mitigated,
            callSid: session.callSid,
          }),
        });
        session.status = 'ended';
        session.endedAt = new Date().toISOString();
        this.hub.setActiveCall(session);
      }
    }
  }

  private handleInterrupt(msg: Extract<ConversationRelayInboundMessage, { type: 'interrupt' }>): void {
    const session = this.ensureSession();
    const heard = (msg.utteranceUntilInterrupt ?? '').trim();
    session.bargeInCount += 1;

    const active = this.activeTurn;
    if (active) {
      active.abortController.abort();
      const cancelledChars = Math.max(0, active.emittedText.length - heard.length);
      this.activeTurn = null;
      session.activeTurnId = null;

      // Sync conversation history with exact text caller heard before interrupting!
      if (heard) {
        this.history.push({
          role: 'assistant',
          content: `${heard} [interrupted by caller]`,
        });
      }

      this.hub.markTranscriptInterrupted({
        id: active.transcriptId,
        turnId: active.turnId,
        utteranceUntilInterrupt: heard || active.emittedText,
        cancelledChars,
        durationUntilInterruptMs: msg.durationUntilInterruptMs,
        bargeInCount: session.bargeInCount,
      });
    } else {
      // Interrupt arrived right after last token finished streaming (TTS still playing on phone)
      const lastAgent = this.history[this.history.length - 1];
      if (lastAgent && lastAgent.role === 'assistant' && heard) {
        lastAgent.content = `${heard} [interrupted by caller]`;
      }
      this.hub.addTranscriptEntry({
        id: `TR-${crypto.randomBytes(3).toString('hex')}`,
        turnId: `INT-${crypto.randomBytes(2).toString('hex')}`,
        callSid: session.callSid,
        role: 'system',
        text: `Barge-in interrupt captured at ${msg.durationUntilInterruptMs ?? 0}ms${heard ? ` ("${heard}")` : ''}`,
        interrupted: true,
        utteranceUntilInterrupt: heard,
        durationUntilInterruptMs: msg.durationUntilInterruptMs,
        timestamp: new Date().toISOString(),
      });
    }

    this.hub.setActiveCall(session);
  }

  private async handleDtmf(rawDigit: string): Promise<void> {
    const session = this.ensureSession();
    const digit = (rawDigit ?? '').trim();
    if (!digit) return;

    // Immediately interrupt active playback when caller presses keypad digit
    if (this.activeTurn) {
      this.activeTurn.abortController.abort();
      this.activeTurn = null;
      session.activeTurnId = null;
    }

    session.dtmfCount += 1;
    const turnId = `DTMF-${crypto.randomBytes(3).toString('hex')}`;
    const pending = this.engine.getPendingApproval();

    this.hub.addTranscriptEntry({
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId,
      callSid: session.callSid,
      role: 'dtmf',
      dtmfDigit: digit,
      text:
        digit === '1' && pending?.status === 'pending'
          ? `Keypad DTMF [1] — CONFIRM rollback ${pending.service} (${pending.fromVersion} -> ${pending.toVersion})`
          : digit === '0' && pending?.status === 'pending'
            ? `Keypad DTMF [0] — ABORT rollback ${pending.service}`
            : `Keypad DTMF [${digit}]`,
      timestamp: new Date().toISOString(),
    });
    this.hub.setActiveCall(session);

    let reply = '';
    if (pending && pending.status === 'pending' && digit === pending.confirmDigit) {
      const res = this.engine.executeTool(session.callSid, 'execute_rollback', {
        incidentId: pending.incidentId,
        verifiedBy: `dtmf_${digit}`,
      });
      if (res.output.executed) {
        session.focusedIncidentId = pending.incidentId;
        reply = `DTMF 1 verified. Rollback executed for ${pending.service.replaceAll('-', ' ')} from ${pending.fromVersion} to ${pending.toVersion}. Five-hundred errors just dropped to ${String(res.output.newErrorRatePct)} percent and latency is recovering now.`;
      } else {
        reply = `Could not execute rollback: ${String(res.output.error ?? 'unknown error')}.`;
      }
    } else if (pending && pending.status === 'pending' && digit === pending.abortDigit) {
      this.engine.abortPendingApproval(`dtmf_${digit}`);
      reply = `DTMF 0 received. Rollback aborted safely. ${pending.service.replaceAll('-', ' ')} remains on ${pending.fromVersion}.`;
    } else if (pending && pending.status === 'pending') {
      reply = `Unrecognized keypad digit ${digit}. Press ${pending.confirmDigit} to confirm rollback of ${pending.service.replaceAll('-', ' ')}, or press ${pending.abortDigit} to abort.`;
    } else if (digit === '0') {
      reply = 'No pending destructive action to abort. Say status or ask to inspect logs anytime.';
    } else {
      reply = `Received keypad digit ${digit}. No rollback approval gate is currently armed.`;
    }

    await this.streamDirectReply(session, turnId, reply);
  }

  private async streamDirectReply(session: VoiceCallSession, turnId: string, text: string): Promise<void> {
    const startPerf = performance.now();
    const transcriptId = `TR-${crypto.randomBytes(3).toString('hex')}`;
    const abortController = new AbortController();
    const turnState: ActiveTurnState = {
      turnId,
      transcriptId,
      abortController,
      startedAtPerf: startPerf,
      emittedText: '',
      firstTokenEmitted: false,
    };
    this.activeTurn = turnState;
    session.activeTurnId = turnId;
    this.hub.setActiveCall(session);

    this.hub.addTranscriptEntry({
      id: transcriptId,
      turnId,
      callSid: session.callSid,
      role: 'agent',
      text: '',
      streaming: true,
      timestamp: new Date().toISOString(),
    });

    const chunks = chunkTextForVoiceStreaming(text);
    for (let i = 0; i < chunks.length; i += 1) {
      if (abortController.signal.aborted) return;
      const token = chunks[i]!;
      let ttftMs: number | undefined;
      if (!turnState.firstTokenEmitted) {
        turnState.firstTokenEmitted = true;
        ttftMs = Math.max(1, Math.round(performance.now() - startPerf));
        session.ttftSamplesMs.push(ttftMs);
        session.avgTtftMs = Math.round(
          session.ttftSamplesMs.reduce((a, b) => a + b, 0) / session.ttftSamplesMs.length,
        );
        this.hub.setActiveCall(session);
      }

      turnState.emittedText += token;
      this.sendFrame({ type: 'text', token, last: false, interruptible: true });
      this.hub.updateTranscriptDelta({
        id: transcriptId,
        turnId,
        token,
        fullText: turnState.emittedText,
        ttftMs,
      });

      if (i < chunks.length - 1 && this.config.streamTokenDelayMs > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.config.streamTokenDelayMs);
          abortController.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
      }
    }

    if (!abortController.signal.aborted) {
      this.sendFrame({ type: 'text', token: '', last: true });
      this.hub.finalizeTranscriptEntry(transcriptId, turnState.emittedText);
      this.history.push({ role: 'assistant', content: turnState.emittedText });
      if (this.activeTurn?.turnId === turnId) {
        this.activeTurn = null;
        session.activeTurnId = null;
        this.hub.setActiveCall(session);
      }
    }
  }

  private handleRelayError(description: string): void {
    const session = this.ensureSession();
    this.hub.addTranscriptEntry({
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId: 'error',
      callSid: session.callSid,
      role: 'system',
      text: `Twilio ConversationRelay error: ${description}`,
      timestamp: new Date().toISOString(),
    });
  }

  private cleanupOnDisconnect(): void {
    if (this.activeTurn) {
      this.activeTurn.abortController.abort();
      this.activeTurn = null;
    }
    if (this.session && this.session.status === 'connected') {
      this.session.status = 'ended';
      this.session.endedAt = new Date().toISOString();
      this.session.activeTurnId = null;
      this.hub.setActiveCall(this.session);
    }
  }
}
