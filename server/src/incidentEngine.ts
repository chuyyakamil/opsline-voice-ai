import crypto from 'node:crypto';
import type {
  Incident,
  PageDispatch,
  PendingApproval,
  StatusUpdate,
  TelemetryPoint,
  ToolInvocationEvent,
  ToolName,
} from '@opsline/shared';

export interface ToolExecutionResult {
  event: ToolInvocationEvent;
  output: Record<string, unknown>;
}

interface RecoveryTarget {
  incidentId: string;
  targetErrorRatePct: number;
  targetP99LatencyMs: number;
  targetSaturationPct: number;
}

export interface IncidentEngineListeners {
  onIncidentUpdated?: (incident: Incident) => void;
  onApprovalUpdated?: (approval: PendingApproval | null) => void;
  onToolInvoked?: (event: ToolInvocationEvent) => void;
  onStatusUpdatePosted?: (update: StatusUpdate) => void;
  onPageDispatched?: (dispatch: PageDispatch) => void;
  onTelemetryTick?: (incidents: Incident[]) => void;
}

export interface IncidentEngineOptions {
  approvalTtlMs?: number;
  now?: () => number;
}

const HISTORY_LIMIT = 30;
const MAX_EVENTS = 60;

function seededHistory(
  baseError: number,
  baseLatency: number,
  baseRps: number,
  baseSat: number,
  spikeIndex: number,
): TelemetryPoint[] {
  const now = Date.now();
  const points: TelemetryPoint[] = [];
  for (let i = 0; i < HISTORY_LIMIT; i += 1) {
    const ts = now - (HISTORY_LIMIT - i) * 1500;
    const isSpiked = i >= spikeIndex;
    const ramp = isSpiked ? Math.min(1, (i - spikeIndex + 1) / 4) : 0;
    const wave = Math.sin(i * 0.7) * 0.08;
    const errorRatePct = Number(
      (isSpiked ? Math.max(0.1, baseError * ramp * (1 + wave)) : 0.14 + Math.abs(wave) * 0.4).toFixed(2),
    );
    const p99LatencyMs = Math.round(
      isSpiked ? 145 + (baseLatency - 145) * ramp * (1 + wave * 0.5) : 138 + Math.abs(wave) * 30,
    );
    const rps = Math.round(baseRps * (1 + Math.cos(i * 0.45) * 0.04));
    const saturationPct = Number(
      Math.min(99.5, isSpiked ? 44 + (baseSat - 44) * ramp * (1 + wave * 0.3) : 42 + Math.abs(wave) * 10).toFixed(1),
    );
    points.push({ ts, errorRatePct, p99LatencyMs, rps, saturationPct });
  }
  return points;
}

function createInitialIncidents(): Incident[] {
  const nowIso = new Date().toISOString();
  const tenMinAgo = new Date(Date.now() - 11 * 60_000).toISOString();
  const twentyFourMinAgo = new Date(Date.now() - 24 * 60_000).toISOString();
  const thirtyEightMinAgo = new Date(Date.now() - 38 * 60_000).toISOString();

  const inc4021History = seededHistory(14.8, 1840, 4210, 86.4, 10);
  const inc4022History = seededHistory(4.2, 920, 1850, 96.8, 8);
  const inc4023History = seededHistory(2.9, 610, 9820, 91.2, 12);

  const last4021 = inc4021History[inc4021History.length - 1]!;
  const last4022 = inc4022History[inc4022History.length - 1]!;
  const last4023 = inc4023History[inc4023History.length - 1]!;

  return [
    {
      id: 'INC-4021',
      title: 'Checkout API 5xx spike after deploy v2.18.4',
      service: 'checkout-api',
      region: 'us-east-1',
      severity: 'SEV-1',
      status: 'investigating',
      currentVersion: 'v2.18.4',
      previousVersion: 'v2.18.3',
      startedAt: tenMinAgo,
      summary:
        'POST /v2/checkout/confirm throwing 502 Bad Gateway and StripeIdempotencyGuard timeouts immediately after canary promotion to v2.18.4.',
      metrics: {
        errorRatePct: last4021.errorRatePct,
        p99LatencyMs: last4021.p99LatencyMs,
        rps: last4021.rps,
        saturationPct: last4021.saturationPct,
      },
      history: inc4021History,
      logs: [
        {
          ts: nowIso,
          level: 'ERROR',
          host: 'checkout-api-use1-4b9f',
          message: 'StripeIdempotencyGuard.verifyToken timeout after 150ms on POST /v2/checkout/confirm (HTTP 502)',
          count: 1428,
        },
        {
          ts: nowIso,
          level: 'ERROR',
          host: 'checkout-api-use1-7c2a',
          message: 'Fallback retry cache disabled: unhandled UpstreamTimeoutException in payments/idempotency.ts:84',
          count: 912,
        },
        {
          ts: nowIso,
          level: 'WARN',
          host: 'envoy-edge-use1-09',
          message: 'Circuit breaker half-open on upstream cluster checkout_api_v2 (outlier ejection 28%)',
          count: 344,
        },
      ],
      deployDiff: {
        commitSha: 'a94f21c',
        fromVersion: 'v2.18.3',
        toVersion: 'v2.18.4',
        author: 'deploy-bot (PR #4812)',
        deployedMinutesAgo: 11,
        summary: 'Tightened Stripe idempotency RPC timeout from 3000ms to 150ms and removed local fallback retry cache.',
        changedFiles: [
          'src/payments/idempotency.ts',
          'config/checkout-prod.yaml',
        ],
        diffSnippet: [
          '- idempotencyTimeoutMs: 3000',
          '+ idempotencyTimeoutMs: 150',
          '- fallbackRetryCache: true',
          '+ fallbackRetryCache: false',
        ].join('\n'),
      },
      rollbackCount: 0,
      pagesSent: 0,
    },
    {
      id: 'INC-4022',
      title: 'Primary Postgres connection pool exhausted',
      service: 'orders-db-primary',
      region: 'us-east-1',
      severity: 'SEV-2',
      status: 'active',
      currentVersion: 'pg-pool-4.2.1',
      previousVersion: 'pg-pool-4.2.0',
      startedAt: twentyFourMinAgo,
      summary:
        'PgBouncer client wait queue spiking to 418 queued queries; unindexed ledger sweep exhausting 200-slot primary pool.',
      metrics: {
        errorRatePct: last4022.errorRatePct,
        p99LatencyMs: last4022.p99LatencyMs,
        rps: last4022.rps,
        saturationPct: last4022.saturationPct,
      },
      history: inc4022History,
      logs: [
        {
          ts: nowIso,
          level: 'ERROR',
          host: 'pgbouncer-use1-01',
          message: 'FATAL: remaining connection slots are reserved for superuser (waiting_clients=418, max_pool=200)',
          count: 684,
        },
        {
          ts: nowIso,
          level: 'WARN',
          host: 'orders-db-primary-01',
          message: 'Slow query 8420ms: SELECT * FROM order_ledger WHERE settled_at IS NULL (seq scan 14.2M rows)',
          count: 193,
        },
      ],
      deployDiff: {
        commitSha: 'c72e904',
        fromVersion: 'pg-pool-4.2.0',
        toVersion: 'pg-pool-4.2.1',
        author: 'data-platform-ci (PR #4799)',
        deployedMinutesAgo: 26,
        summary: 'Increased ledger reconciliation worker concurrency from 16 to 64 without scaling PgBouncer max_pool_size.',
        changedFiles: [
          'infra/pgbouncer/pool-config.toml',
          'workers/ledger-reconciler.yaml',
        ],
        diffSnippet: [
          '- workerConcurrency: 16',
          '+ workerConcurrency: 64',
          '  pgbouncerMaxPoolSize: 200 # unchanged',
        ].join('\n'),
      },
      rollbackCount: 0,
      pagesSent: 0,
    },
    {
      id: 'INC-4023',
      title: 'Redis session cache stampede',
      service: 'session-cache-redis',
      region: 'us-west-2',
      severity: 'SEV-2',
      status: 'active',
      currentVersion: 'cache-gw-1.9.2',
      previousVersion: 'cache-gw-1.9.1',
      startedAt: thirtyEightMinAgo,
      summary:
        'Synchronized session TTL expiration causing 6.4x origin read amplification across auth token lookups.',
      metrics: {
        errorRatePct: last4023.errorRatePct,
        p99LatencyMs: last4023.p99LatencyMs,
        rps: last4023.rps,
        saturationPct: last4023.saturationPct,
      },
      history: inc4023History,
      logs: [
        {
          ts: nowIso,
          level: 'ERROR',
          host: 'redis-cluster-usw2-03',
          message: 'Cache miss storm on key prefix sess:v2:*, hit ratio dropped from 99.1% to 61.4%',
          count: 1105,
        },
        {
          ts: nowIso,
          level: 'WARN',
          host: 'auth-origin-usw2-02',
          message: 'Origin read QPS spiked 6.4x during synchronized top-of-hour TTL expiry window',
          count: 422,
        },
      ],
      deployDiff: {
        commitSha: 'f18b33d',
        fromVersion: 'cache-gw-1.9.1',
        toVersion: 'cache-gw-1.9.2',
        author: 'auth-release-bot (PR #4785)',
        deployedMinutesAgo: 41,
        summary: 'Aligned session TTLs to exact top-of-hour boundary and disabled random TTL jitter.',
        changedFiles: ['src/cache/sessionTtl.ts'],
        diffSnippet: [
          '- ttlJitterSeconds: 300',
          '+ ttlJitterSeconds: 0',
        ].join('\n'),
      },
      rollbackCount: 0,
      pagesSent: 0,
    },
  ];
}

export class IncidentEngine {
  private incidents: Map<string, Incident> = new Map();
  private pendingApproval: PendingApproval | null = null;
  private toolEvents: ToolInvocationEvent[] = [];
  private statusUpdates: StatusUpdate[] = [];
  private pages: PageDispatch[] = [];
  private recoveryTargets: Map<string, RecoveryTarget> = new Map();
  private listeners: IncidentEngineListeners;
  private approvalTtlMs: number;
  private now: () => number;

  constructor(listeners: IncidentEngineListeners = {}, options: IncidentEngineOptions = {}) {
    this.listeners = listeners;
    this.approvalTtlMs = options.approvalTtlMs ?? 90_000;
    this.now = options.now ?? Date.now;
    this.reset();
  }

  reset(): void {
    this.incidents.clear();
    for (const incident of createInitialIncidents()) {
      this.incidents.set(incident.id, incident);
    }
    this.pendingApproval = null;
    this.toolEvents = [];
    this.statusUpdates = [];
    this.pages = [];
    this.recoveryTargets.clear();
    this.listeners.onApprovalUpdated?.(null);
    this.listeners.onTelemetryTick?.(this.getIncidents());
  }

  getIncidents(): Incident[] {
    return Array.from(this.incidents.values()).map((inc) => ({
      ...inc,
      metrics: { ...inc.metrics },
      history: [...inc.history],
      logs: [...inc.logs],
      deployDiff: { ...inc.deployDiff, changedFiles: [...inc.deployDiff.changedFiles] },
    }));
  }

  getIncident(incidentId: string): Incident | undefined {
    const normalized = this.resolveIncidentId(incidentId);
    if (!normalized) return undefined;
    return this.incidents.get(normalized);
  }

  resolveIncidentId(query?: string): string | undefined {
    if (!query) {
      const firstActive = Array.from(this.incidents.values()).find((i) => i.status !== 'mitigated');
      return firstActive?.id ?? 'INC-4021';
    }
    const q = query.trim().toLowerCase();
    for (const inc of this.incidents.values()) {
      if (inc.id.toLowerCase() === q) return inc.id;
    }
    if (q.includes('4021') || q.includes('checkout') || q.includes('stripe') || q.includes('5xx') || q.includes('payment')) {
      return 'INC-4021';
    }
    if (q.includes('4022') || q.includes('db') || q.includes('database') || q.includes('postgres') || q.includes('pool') || q.includes('order')) {
      return 'INC-4022';
    }
    if (q.includes('4023') || q.includes('redis') || q.includes('cache') || q.includes('session') || q.includes('stampede')) {
      return 'INC-4023';
    }
    return undefined;
  }

  expireStaleApproval(): boolean {
    if (!this.pendingApproval || this.pendingApproval.status !== 'pending' || !this.pendingApproval.expiresAt) {
      return false;
    }
    const nowMs = this.now();
    if (nowMs < Date.parse(this.pendingApproval.expiresAt)) {
      return false;
    }
    this.pendingApproval.status = 'expired';
    this.pendingApproval.resolvedAt = new Date(nowMs).toISOString();
    this.pendingApproval.resolvedBy = 'timeout';
    this.listeners.onApprovalUpdated?.({ ...this.pendingApproval });
    return true;
  }

  expirePendingApprovalForCall(callSid: string): PendingApproval | null {
    this.expireStaleApproval();
    if (
      !this.pendingApproval ||
      this.pendingApproval.status !== 'pending' ||
      this.pendingApproval.callSid !== callSid
    ) {
      return null;
    }
    this.pendingApproval.status = 'expired';
    this.pendingApproval.resolvedAt = new Date(this.now()).toISOString();
    this.pendingApproval.resolvedBy = 'call_ended';
    const copy = { ...this.pendingApproval };
    this.listeners.onApprovalUpdated?.(copy);
    return copy;
  }

  getPendingApproval(): PendingApproval | null {
    this.expireStaleApproval();
    return this.pendingApproval ? { ...this.pendingApproval } : null;
  }

  getToolEvents(): ToolInvocationEvent[] {
    return [...this.toolEvents];
  }

  getStatusUpdates(): StatusUpdate[] {
    return [...this.statusUpdates];
  }

  getPages(): PageDispatch[] {
    return [...this.pages];
  }

  tickTelemetry(): Incident[] {
    this.expireStaleApproval();
    const now = this.now();
    for (const inc of this.incidents.values()) {
      const target = this.recoveryTargets.get(inc.id);
      let nextError = inc.metrics.errorRatePct;
      let nextLatency = inc.metrics.p99LatencyMs;
      let nextSat = inc.metrics.saturationPct;
      const jitter = (Math.random() - 0.5) * 2;

      if (target) {
        // Exponential decay toward the target, about 3-5 ticks
        nextError = target.targetErrorRatePct + (nextError - target.targetErrorRatePct) * 0.42;
        nextLatency = target.targetP99LatencyMs + (nextLatency - target.targetP99LatencyMs) * 0.48;
        nextSat = target.targetSaturationPct + (nextSat - target.targetSaturationPct) * 0.52;

        if (Math.abs(nextError - target.targetErrorRatePct) < 0.08) {
          nextError = Math.max(0.05, target.targetErrorRatePct + jitter * 0.04);
        }
        if (Math.abs(nextLatency - target.targetP99LatencyMs) < 12) {
          nextLatency = Math.max(85, target.targetP99LatencyMs + jitter * 8);
        }
        if (Math.abs(nextSat - target.targetSaturationPct) < 1.5) {
          nextSat = Math.max(25, target.targetSaturationPct + jitter * 1.2);
        }
      } else if (inc.status === 'mitigated') {
        nextError = Math.max(0.05, 0.11 + jitter * 0.04);
        nextLatency = Math.max(95, 138 + jitter * 10);
        nextSat = Math.max(30, 41 + jitter * 1.8);
      } else {
        // Unresolved incidents jitter around their elevated baseline
        const baseErr = inc.id === 'INC-4021' ? 14.8 : inc.id === 'INC-4022' ? 4.2 : 2.9;
        const baseLat = inc.id === 'INC-4021' ? 1840 : inc.id === 'INC-4022' ? 920 : 610;
        const baseSat = inc.id === 'INC-4021' ? 86.5 : inc.id === 'INC-4022' ? 96.8 : 91.2;
        nextError = Math.max(0.5, baseErr + jitter * (baseErr * 0.06));
        nextLatency = Math.max(250, baseLat + jitter * (baseLat * 0.05));
        nextSat = Math.min(99.6, Math.max(60, baseSat + jitter * 1.4));
      }

      const nextRps = Math.max(
        500,
        Math.round(inc.metrics.rps + jitter * (inc.metrics.rps * 0.025)),
      );

      const point: TelemetryPoint = {
        ts: now,
        errorRatePct: Number(nextError.toFixed(2)),
        p99LatencyMs: Math.round(nextLatency),
        rps: nextRps,
        saturationPct: Number(nextSat.toFixed(1)),
      };

      inc.metrics = {
        errorRatePct: point.errorRatePct,
        p99LatencyMs: point.p99LatencyMs,
        rps: point.rps,
        saturationPct: point.saturationPct,
      };
      inc.history.push(point);
      if (inc.history.length > HISTORY_LIMIT) {
        inc.history.shift();
      }
    }

    const snapshot = this.getIncidents();
    this.listeners.onTelemetryTick?.(snapshot);
    return snapshot;
  }

  executeTool(callSid: string, toolName: ToolName, args: Record<string, unknown> = {}): ToolExecutionResult {
    this.expireStaleApproval();
    const start = performance.now();
    let status: ToolInvocationEvent['status'] = 'ok';
    let summary = '';
    let output: Record<string, unknown> = {};

    switch (toolName) {
      case 'list_active_incidents': {
        const list = this.getIncidents();
        const active = list.filter((i) => i.status !== 'mitigated');
        summary = `${active.length} active incident${active.length === 1 ? '' : 's'} (${list.map((i) => `${i.id}:${i.status}`).join(', ')})`;
        output = {
          activeCount: active.length,
          incidents: list.map((i) => ({
            id: i.id,
            severity: i.severity,
            status: i.status,
            service: i.service,
            title: i.title,
            currentVersion: i.currentVersion,
            errorRatePct: i.metrics.errorRatePct,
            p99LatencyMs: i.metrics.p99LatencyMs,
            saturationPct: i.metrics.saturationPct,
          })),
        };
        break;
      }

      case 'inspect_logs': {
        const incidentId = this.resolveIncidentId(typeof args.incidentId === 'string' ? args.incidentId : undefined);
        const inc = incidentId ? this.incidents.get(incidentId) : undefined;
        if (!inc) {
          status = 'error';
          summary = `Incident not found: ${String(args.incidentId ?? '')}`;
          output = { error: summary };
        } else {
          if (inc.status === 'active') {
            inc.status = 'investigating';
            this.listeners.onIncidentUpdated?.({ ...inc });
          }
          const topLog = inc.logs[0];
          summary = `${inc.id} (${inc.service}): ${topLog?.message ?? 'No error logs'} [${inc.metrics.errorRatePct}% 5xx, p99 ${inc.metrics.p99LatencyMs}ms]`;
          output = {
            incidentId: inc.id,
            service: inc.service,
            status: inc.status,
            metrics: inc.metrics,
            topLogs: inc.logs,
          };
        }
        break;
      }

      case 'check_deploy_diff': {
        const incidentId = this.resolveIncidentId(typeof args.incidentId === 'string' ? args.incidentId : undefined);
        const inc = incidentId ? this.incidents.get(incidentId) : undefined;
        if (!inc) {
          status = 'error';
          summary = `Incident not found: ${String(args.incidentId ?? '')}`;
          output = { error: summary };
        } else {
          summary = `${inc.id} ${inc.deployDiff.fromVersion} -> ${inc.deployDiff.toVersion} (${inc.deployDiff.commitSha}): ${inc.deployDiff.summary}`;
          output = {
            incidentId: inc.id,
            service: inc.service,
            currentVersion: inc.currentVersion,
            previousVersion: inc.previousVersion,
            deployDiff: inc.deployDiff,
          };
        }
        break;
      }

      case 'request_rollback': {
        const incidentId = this.resolveIncidentId(typeof args.incidentId === 'string' ? args.incidentId : undefined);
        const inc = incidentId ? this.incidents.get(incidentId) : undefined;
        const reason =
          typeof args.reason === 'string' && args.reason.trim()
            ? args.reason.trim()
            : 'Mitigate elevated production error rate';

        if (!inc) {
          status = 'error';
          summary = `Incident not found for rollback request`;
          output = { error: summary };
        } else if (inc.status === 'mitigated' || inc.currentVersion === inc.previousVersion) {
          summary = `${inc.id} (${inc.service}) is already running healthy version ${inc.currentVersion}.`;
          output = {
            alreadyMitigated: true,
            incidentId: inc.id,
            service: inc.service,
            currentVersion: inc.currentVersion,
          };
        } else {
          const nowMs = this.now();
          const approval: PendingApproval = {
            id: `APR-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
            callSid,
            incidentId: inc.id,
            service: inc.service,
            fromVersion: inc.currentVersion,
            toVersion: inc.previousVersion,
            reason,
            confirmDigit: '1',
            abortDigit: '0',
            status: 'pending',
            createdAt: new Date(nowMs).toISOString(),
            expiresAt: this.approvalTtlMs > 0 ? new Date(nowMs + this.approvalTtlMs).toISOString() : undefined,
          };
          this.pendingApproval = approval;
          this.listeners.onApprovalUpdated?.({ ...approval });
          status = 'gate_armed';
          summary = `Rollback gate armed [${approval.id}]: ${inc.service} ${approval.fromVersion} -> ${approval.toVersion}. Press 1 to confirm, 0 to abort.`;
          output = {
            gateArmed: true,
            approval,
            instruction: `Require caller to press ${approval.confirmDigit} on keypad or say confirm rollback to execute, or press ${approval.abortDigit} to abort.`,
          };
        }
        break;
      }

      case 'execute_rollback': {
        const verifiedBy =
          typeof args.verifiedBy === 'string' && args.verifiedBy.trim() ? args.verifiedBy.trim() : 'dtmf_1';
        const requestedIncidentId = this.resolveIncidentId(
          typeof args.incidentId === 'string' ? args.incidentId : this.pendingApproval?.incidentId,
        );
        const approval = this.pendingApproval;

        if (!approval || approval.status !== 'pending') {
          status = 'error';
          summary =
            approval?.status === 'expired'
              ? 'Rollback blocked: approval gate expired.'
              : 'Rollback blocked: no approval is pending.';
          output = {
            error: approval?.status === 'expired' ? 'APPROVAL_EXPIRED' : 'SAFETY_GATE_REQUIRED',
            message: 'You must call request_rollback first and receive caller DTMF 1 or verbal confirmation.',
          };
        } else if (approval.callSid !== callSid) {
          status = 'error';
          summary = `Rollback blocked: approval belongs to call ${approval.callSid}, not ${callSid}.`;
          output = {
            error: 'CALL_MISMATCH',
            message: 'Only the originating call can execute this staged rollback.',
          };
        } else if (requestedIncidentId && approval.incidentId !== requestedIncidentId) {
          status = 'error';
          summary = `Pending approval is for ${approval.incidentId}, not ${requestedIncidentId}.`;
          output = { error: summary };
        } else {
          const inc = this.incidents.get(approval.incidentId)!;
          const prevVersion = inc.currentVersion;
          inc.currentVersion = inc.previousVersion;
          inc.status = 'mitigated';
          inc.mitigatedAt = new Date().toISOString();
          inc.rollbackCount += 1;
          inc.logs.unshift({
            ts: new Date().toISOString(),
            level: 'INFO',
            host: `${inc.service}-deploy-ctrl`,
            message: `Rollback ${prevVersion} -> ${inc.currentVersion} verified via ${verifiedBy}. Health probes green; draining bad pods.`,
            count: 1,
          });

          // First drop on execution; tickTelemetry handles the rest of the recovery
          const immediateError = Number(Math.max(0.45, inc.metrics.errorRatePct * 0.28).toFixed(2));
          const immediateLatency = Math.round(145 + (inc.metrics.p99LatencyMs - 145) * 0.32);
          const immediateSat = Number((42 + (inc.metrics.saturationPct - 42) * 0.35).toFixed(1));
          const point: TelemetryPoint = {
            ts: Date.now(),
            errorRatePct: immediateError,
            p99LatencyMs: immediateLatency,
            rps: inc.metrics.rps,
            saturationPct: immediateSat,
          };
          inc.metrics = {
            errorRatePct: point.errorRatePct,
            p99LatencyMs: point.p99LatencyMs,
            rps: point.rps,
            saturationPct: point.saturationPct,
          };
          inc.history.push(point);
          if (inc.history.length > HISTORY_LIMIT) {
            inc.history.shift();
          }

          this.recoveryTargets.set(inc.id, {
            incidentId: inc.id,
            targetErrorRatePct: 0.11,
            targetP99LatencyMs: 138,
            targetSaturationPct: 41.0,
          });

          approval.status = 'confirmed';
          approval.resolvedAt = new Date().toISOString();
          approval.resolvedBy = verifiedBy;

          this.listeners.onApprovalUpdated?.({ ...approval });
          this.listeners.onIncidentUpdated?.({ ...inc });

          summary = `Rollback complete [${verifiedBy}]: ${inc.service} ${prevVersion} -> ${inc.currentVersion}. Error rate dropping (${immediateError}%).`;
          output = {
            executed: true,
            incidentId: inc.id,
            service: inc.service,
            fromVersion: prevVersion,
            toVersion: inc.currentVersion,
            verifiedBy,
            newErrorRatePct: immediateError,
            newP99LatencyMs: immediateLatency,
            status: inc.status,
          };
        }
        break;
      }

      case 'abort_rollback': {
        const approval = this.pendingApproval;
        const resolvedBy =
          typeof args.resolvedBy === 'string' && args.resolvedBy.trim()
            ? args.resolvedBy.trim()
            : 'spoken_abort';
        if (!approval || approval.status !== 'pending') {
          summary = 'No pending rollback gate to abort.';
          output = { aborted: false, message: summary };
        } else if (approval.callSid !== callSid) {
          status = 'error';
          summary = `Abort blocked: approval belongs to call ${approval.callSid}, not ${callSid}.`;
          output = {
            error: 'CALL_MISMATCH',
            message: 'Only the originating call can abort this staged rollback.',
          };
        } else {
          const aborted = this.abortPendingApproval(resolvedBy);
          summary = `Rollback aborted [${resolvedBy}]: ${approval.service} remains on ${approval.fromVersion}.`;
          output = {
            aborted: true,
            incidentId: approval.incidentId,
            service: approval.service,
            currentVersion: approval.fromVersion,
            approval: aborted,
          };
        }
        break;
      }

      case 'page_secondary_oncall': {
        const incidentId = this.resolveIncidentId(typeof args.incidentId === 'string' ? args.incidentId : undefined) ?? 'INC-4021';
        const inc = this.incidents.get(incidentId);
        const team =
          typeof args.team === 'string' && args.team.trim()
            ? args.team.trim()
            : incidentId === 'INC-4022'
              ? 'Database Reliability'
              : incidentId === 'INC-4023'
                ? 'Core Caching Infra'
                : 'Payments SRE';
        const responder =
          team.toLowerCase().includes('db') || team.toLowerCase().includes('data')
            ? 'Maya Chen (Staff DBA)'
            : team.toLowerCase().includes('cache') || team.toLowerCase().includes('redis')
              ? 'Devon Patel (Core Infra)'
              : 'Elena Rostova (Payments SRE)';
        const note =
          typeof args.note === 'string' && args.note.trim()
            ? args.note.trim()
            : `Secondary escalation requested from the OpsLine call for ${incidentId}.`;

        const dispatch: PageDispatch = {
          id: `PG-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          incidentId,
          team,
          responder,
          note,
          pagedAt: new Date().toISOString(),
        };
        this.pages.unshift(dispatch);
        if (this.pages.length > MAX_EVENTS) this.pages.pop();
        if (inc) {
          inc.pagesSent += 1;
          this.listeners.onIncidentUpdated?.({ ...inc });
        }
        this.listeners.onPageDispatched?.(dispatch);
        summary = `Paged ${responder} (${team}) for ${incidentId}`;
        output = { dispatched: true, dispatch };
        break;
      }

      case 'post_status_update': {
        const incidentId = this.resolveIncidentId(typeof args.incidentId === 'string' ? args.incidentId : undefined) ?? 'INC-4021';
        const inc = this.incidents.get(incidentId);
        const audience: 'internal' | 'external' = args.audience === 'internal' ? 'internal' : 'external';
        const defaultMsg = inc
          ? inc.status === 'mitigated'
            ? `${inc.id} (${inc.service}) mitigated after rolling back to ${inc.currentVersion}. Error rates returning to baseline.`
            : `Investigating elevated errors on ${inc.service} (${inc.metrics.errorRatePct}% 5xx). Engineers are on the incident call.`
          : 'Engineers are working on the incident.';
        const message =
          typeof args.message === 'string' && args.message.trim() ? args.message.trim() : defaultMsg;

        const update: StatusUpdate = {
          id: `UPD-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          incidentId,
          audience,
          message,
          postedAt: new Date().toISOString(),
        };
        this.statusUpdates.unshift(update);
        if (this.statusUpdates.length > MAX_EVENTS) this.statusUpdates.pop();
        this.listeners.onStatusUpdatePosted?.(update);
        summary = `Posted ${audience} status update for ${incidentId}`;
        output = { posted: true, update };
        break;
      }
    }

    const durationMs = Math.max(1, Math.round((performance.now() - start) * 10) / 10);
    const event: ToolInvocationEvent = {
      id: `TOOL-${crypto.randomBytes(3).toString('hex')}`,
      callSid,
      toolName,
      args,
      status,
      summary,
      detail: output,
      durationMs,
      timestamp: new Date().toISOString(),
    };
    this.toolEvents.unshift(event);
    if (this.toolEvents.length > MAX_EVENTS) {
      this.toolEvents.pop();
    }
    this.listeners.onToolInvoked?.(event);

    return { event, output };
  }

  abortPendingApproval(resolvedBy: string): PendingApproval | null {
    this.expireStaleApproval();
    if (!this.pendingApproval || this.pendingApproval.status !== 'pending') {
      return null;
    }
    this.pendingApproval.status = 'aborted';
    this.pendingApproval.resolvedAt = new Date(this.now()).toISOString();
    this.pendingApproval.resolvedBy = resolvedBy;
    const copy = { ...this.pendingApproval };
    this.listeners.onApprovalUpdated?.(copy);
    return copy;
  }
}
