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
  private pingTimer: ReturnType<typeof setInterval> | null = null;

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

    if (this.config.wsPingIntervalMs > 0) {
      this.pingTimer = setInterval(() => {
        if (this.socket.readyState === 1) {
          this.socket.ping();
        }
      }, this.config.wsPingIntervalMs);
      this.pingTimer.unref();
    }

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
      text: `ConversationRelay connected (${source}, ${this.session.from} to ${this.session.to})`,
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
    this.cancelActiveTurn();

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
        if (abortController.signal.aborted || this.activeTurn?.turnId !== turnId) return;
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

    // Only commit focus and final turn terminator if this turn is still active and not aborted
    if (!abortController.signal.aborted && !outcome.aborted && this.activeTurn?.turnId === turnId) {
      session.focusedIncidentId = outcome.focusedIncidentId;
      this.sendFrame({
        type: 'text',
        token: '',
        last: true,
      });
      this.hub.finalizeTranscriptEntry(transcriptId, turnState.emittedText);
      this.history.push({ role: 'assistant', content: turnState.emittedText });

      this.activeTurn = null;
      session.activeTurnId = null;
      this.hub.setActiveCall(session);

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

      // Keep only what the caller heard in the history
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
        text: `Caller interrupted at ${msg.durationUntilInterruptMs ?? 0} ms, after the reply was sent${heard ? ` ("${heard}")` : ''}`,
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
    this.cancelActiveTurn();
    session.activeTurnId = null;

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
          ? `Confirm rollback of ${pending.service} (${pending.fromVersion} -> ${pending.toVersion})`
          : digit === '0' && pending?.status === 'pending'
            ? `Abort rollback of ${pending.service}`
            : `Keypad ${digit}`,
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
    } else if (pending && pending.status === 'expired' && (digit === pending.confirmDigit || digit === pending.abortDigit)) {
      reply = `The rollback approval gate for ${pending.service.replaceAll('-', ' ')} expired. Ask to roll back again to re-arm the gate.`;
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

  private cancelActiveTurn(): void {
    const active = this.activeTurn;
    if (!active) return;
    active.abortController.abort();
    this.activeTurn = null;
    this.hub.finalizeTranscriptEntry(active.transcriptId, active.emittedText);
  }

  private cleanupOnDisconnect(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.cancelActiveTurn();
    if (this.session) {
      this.engine.expirePendingApprovalForCall(this.session.callSid);
    }
    if (this.session && this.session.status === 'connected') {
      this.session.status = 'ended';
      this.session.endedAt = new Date().toISOString();
      this.session.activeTurnId = null;
      this.hub.setActiveCall(this.session);
    }
  }
}
