import type WebSocket from 'ws';
import type { RuntimeConfigInfo } from '@opsline/shared';
import { DashboardHub } from './dashboardHub.js';
import { IncidentEngine } from './incidentEngine.js';

export const DEFAULT_SESSION_ID = 'default';

const MAX_ID_LENGTH = 48;

export interface ConsoleSession {
  id: string;
  engine: IncidentEngine;
  hub: DashboardHub;
  sockets: Set<WebSocket>;
  lastUsedAt: number;
}

export interface SessionRegistryOptions {
  maxSessions?: number;
  idleTtlMs?: number;
  approvalTtlMs?: number;
  now?: () => number;
}

export function sanitizeSessionId(raw: unknown): string {
  const value: unknown = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return DEFAULT_SESSION_ID;
  return value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, MAX_ID_LENGTH) || DEFAULT_SESSION_ID;
}

export class SessionRegistry {
  readonly defaultSession: ConsoleSession;
  private sessions = new Map<string, ConsoleSession>();
  private runtimeConfig: RuntimeConfigInfo;
  private maxSessions: number;
  private idleTtlMs: number;
  private approvalTtlMs: number;
  private now: () => number;

  constructor(runtimeConfig: RuntimeConfigInfo, options: SessionRegistryOptions = {}) {
    this.runtimeConfig = runtimeConfig;
    this.maxSessions = options.maxSessions ?? 64;
    this.idleTtlMs = options.idleTtlMs ?? 30 * 60_000;
    this.approvalTtlMs = options.approvalTtlMs ?? 90_000;
    this.now = options.now ?? Date.now;
    this.defaultSession = this.create(DEFAULT_SESSION_ID);
  }

  get size(): number {
    return this.sessions.size;
  }

  all(): ConsoleSession[] {
    return [...this.sessions.values()];
  }

  /** Returns null when the map is full and every session is in use. */
  acquire(rawId: unknown): ConsoleSession | null {
    const id = sanitizeSessionId(rawId);
    const existing = this.sessions.get(id);
    if (existing) {
      existing.lastUsedAt = this.now();
      return existing;
    }
    this.sweep();
    if (this.sessions.size >= this.maxSessions && !this.evictOne()) return null;
    return this.create(id);
  }

  attach(session: ConsoleSession, socket: WebSocket): void {
    session.sockets.add(socket);
    socket.on('message', () => {
      session.lastUsedAt = this.now();
    });
    socket.on('close', () => {
      session.sockets.delete(socket);
      session.lastUsedAt = this.now();
    });
  }

  sweep(): void {
    for (const session of this.all()) {
      if (session !== this.defaultSession && session.sockets.size === 0 && this.isIdle(session)) {
        this.sessions.delete(session.id);
      }
    }
  }

  private isIdle(session: ConsoleSession): boolean {
    return this.now() - session.lastUsedAt >= this.idleTtlMs;
  }

  // An open tab is only evictable once it has gone idle; a closed one always is.
  private evictOne(): boolean {
    const [oldest] = this.all()
      .filter((s) => s !== this.defaultSession && (s.sockets.size === 0 || this.isIdle(s)))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    if (!oldest) return false;
    this.sessions.delete(oldest.id);
    for (const socket of oldest.sockets) socket.close(1001, 'Session expired');
    return true;
  }

  private create(id: string): ConsoleSession {
    let hub: DashboardHub | undefined;
    const engine = new IncidentEngine({
      onIncidentUpdated: (incident) => {
        hub?.broadcast({ type: 'incident_updated', payload: { incident } });
      },
      onApprovalUpdated: (pendingApproval) => {
        hub?.broadcast({ type: 'approval_updated', payload: { pendingApproval } });
      },
      onToolInvoked: (event) => {
        hub?.broadcast({ type: 'tool_invoked', payload: { event } });
      },
      onStatusUpdatePosted: (update) => {
        hub?.broadcast({ type: 'status_update_posted', payload: { update } });
      },
      onPageDispatched: (dispatch) => {
        hub?.broadcast({ type: 'page_dispatched', payload: { dispatch } });
      },
      onTelemetryTick: (incidents) => {
        hub?.broadcast({
          type: 'telemetry_tick',
          payload: { incidents, serverTime: new Date().toISOString() },
        });
      },
    }, { approvalTtlMs: this.approvalTtlMs, now: this.now });
    hub = new DashboardHub(engine, this.runtimeConfig);

    const session: ConsoleSession = { id, engine, hub, sockets: new Set(), lastUsedAt: this.now() };
    this.sessions.set(id, session);
    return session;
  }
}
