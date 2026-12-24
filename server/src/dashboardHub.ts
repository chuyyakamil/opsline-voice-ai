import type WebSocket from 'ws';
import type {
  DashboardEvent,
  RuntimeConfigInfo,
  TranscriptEntry,
  VoiceCallSession,
  WarRoomSnapshot,
} from '@opsline/shared';
import type { IncidentEngine } from './incidentEngine.js';

const MAX_TRANSCRIPT_ENTRIES = 120;

export class DashboardHub {
  private clients = new Set<WebSocket>();
  private activeCall: VoiceCallSession | null = null;
  private transcript: TranscriptEntry[] = [];
  private engine: IncidentEngine;
  private runtimeConfig: RuntimeConfigInfo;

  constructor(engine: IncidentEngine, runtimeConfig: RuntimeConfigInfo) {
    this.engine = engine;
    this.runtimeConfig = runtimeConfig;
  }

  addClient(socket: WebSocket): void {
    this.clients.add(socket);
    this.sendTo(socket, { type: 'snapshot', payload: this.getSnapshot() });
    socket.on('close', () => {
      this.clients.delete(socket);
    });
    socket.on('error', () => {
      this.clients.delete(socket);
    });
  }

  getClientCount(): number {
    return this.clients.size;
  }

  getActiveCall(): VoiceCallSession | null {
    return this.activeCall ? { ...this.activeCall, ttftSamplesMs: [...this.activeCall.ttftSamplesMs] } : null;
  }

  setActiveCall(call: VoiceCallSession | null): void {
    this.activeCall = call ? { ...call, ttftSamplesMs: [...call.ttftSamplesMs] } : null;
    this.broadcast({ type: 'call_updated', payload: { activeCall: this.getActiveCall() } });
  }

  addTranscriptEntry(entry: TranscriptEntry): void {
    this.transcript.push({ ...entry });
    if (this.transcript.length > MAX_TRANSCRIPT_ENTRIES) {
      this.transcript.shift();
    }
    this.broadcast({ type: 'transcript_entry', payload: { entry: { ...entry } } });
  }

  updateTranscriptDelta(params: {
    id: string;
    turnId: string;
    token: string;
    fullText: string;
    ttftMs?: number;
  }): void {
    const existing = this.transcript.find((t) => t.id === params.id);
    if (existing) {
      existing.text = params.fullText;
      if (params.ttftMs !== undefined && existing.ttftMs === undefined) {
        existing.ttftMs = params.ttftMs;
      }
    }
    this.broadcast({ type: 'transcript_delta', payload: params });
  }

  finalizeTranscriptEntry(id: string, fullText: string): void {
    const existing = this.transcript.find((t) => t.id === id);
    if (existing) {
      existing.text = fullText;
      existing.streaming = false;
      this.broadcast({ type: 'transcript_entry', payload: { entry: { ...existing } } });
    }
  }

  markTranscriptInterrupted(params: {
    id: string;
    turnId: string;
    utteranceUntilInterrupt: string;
    cancelledChars: number;
    durationUntilInterruptMs?: number;
    bargeInCount: number;
  }): void {
    const existing = this.transcript.find((t) => t.id === params.id);
    if (existing) {
      existing.streaming = false;
      existing.interrupted = true;
      existing.utteranceUntilInterrupt = params.utteranceUntilInterrupt;
      existing.cancelledChars = params.cancelledChars;
      existing.durationUntilInterruptMs = params.durationUntilInterruptMs;
    }
    this.broadcast({ type: 'voice_interrupt', payload: params });
  }

  resetSessionTranscript(): void {
    this.transcript = [];
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
  }

  getSnapshot(): WarRoomSnapshot {
    return {
      incidents: this.engine.getIncidents(),
      activeCall: this.getActiveCall(),
      pendingApproval: this.engine.getPendingApproval(),
      transcript: this.transcript.map((t) => ({ ...t })),
      toolEvents: this.engine.getToolEvents(),
      statusUpdates: this.engine.getStatusUpdates(),
      pages: this.engine.getPages(),
      runtimeConfig: { ...this.runtimeConfig },
      serverTime: new Date().toISOString(),
    };
  }

  broadcast(event: DashboardEvent): void {
    const raw = JSON.stringify(event);
    for (const socket of this.clients) {
      if (socket.readyState === 1) {
        socket.send(raw);
      }
    }
  }

  private sendTo(socket: WebSocket, event: DashboardEvent): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(event));
    }
  }
}
