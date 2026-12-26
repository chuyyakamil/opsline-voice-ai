// ============================================================================
// Twilio <ConversationRelay> Wire Protocol Types
// ============================================================================

export interface RelaySetupMessage {
  type: 'setup';
  sessionId: string;
  callSid: string;
  accountSid?: string;
  from?: string;
  to?: string;
  direction?: string;
  callStatus?: string;
  customParameters?: Record<string, string>;
}

export interface RelayPromptMessage {
  type: 'prompt';
  voicePrompt?: string;
  text?: string;
  lang?: string;
  last?: boolean;
}

export interface RelayInterruptMessage {
  type: 'interrupt';
  utteranceUntilInterrupt: string;
  durationUntilInterruptMs?: number;
}

export interface RelayDtmfMessage {
  type: 'dtmf';
  digit: string;
}

export interface RelayErrorMessage {
  type: 'error';
  description: string;
}

export type ConversationRelayInboundMessage =
  | RelaySetupMessage
  | RelayPromptMessage
  | RelayInterruptMessage
  | RelayDtmfMessage
  | RelayErrorMessage;

export interface RelayTextOutMessage {
  type: 'text';
  token: string;
  last: boolean;
  interruptible?: boolean;
  preemptible?: boolean;
}

export interface RelayEndOutMessage {
  type: 'end';
  handoffData?: string;
}

export interface RelaySendDigitsOutMessage {
  type: 'sendDigits';
  digits: string;
}

export type ConversationRelayOutboundMessage =
  | RelayTextOutMessage
  | RelayEndOutMessage
  | RelaySendDigitsOutMessage;

// ============================================================================
// Production Incident & Telemetry Domain Types
// ============================================================================

export type IncidentSeverity = 'SEV-1' | 'SEV-2' | 'SEV-3';
export type IncidentStatus = 'active' | 'investigating' | 'rolling_back' | 'mitigated';

export interface TelemetryPoint {
  ts: number;
  errorRatePct: number;
  p99LatencyMs: number;
  rps: number;
  saturationPct: number;
}

export interface LogEntry {
  ts: string;
  level: 'ERROR' | 'WARN' | 'INFO';
  host: string;
  message: string;
  count: number;
}

export interface DeployDiff {
  commitSha: string;
  fromVersion: string;
  toVersion: string;
  author: string;
  deployedMinutesAgo: number;
  summary: string;
  changedFiles: string[];
  diffSnippet: string;
}

export interface Incident {
  id: string;
  title: string;
  service: string;
  region: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  currentVersion: string;
  previousVersion: string;
  startedAt: string;
  mitigatedAt?: string;
  summary: string;
  metrics: {
    errorRatePct: number;
    p99LatencyMs: number;
    rps: number;
    saturationPct: number;
  };
  history: TelemetryPoint[];
  logs: LogEntry[];
  deployDiff: DeployDiff;
  rollbackCount: number;
  pagesSent: number;
}

export type ApprovalStatus = 'pending' | 'confirmed' | 'aborted' | 'expired';

export interface PendingApproval {
  id: string;
  callSid: string;
  incidentId: string;
  service: string;
  fromVersion: string;
  toVersion: string;
  reason: string;
  confirmDigit: string;
  abortDigit: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt?: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

export interface StatusUpdate {
  id: string;
  incidentId: string;
  audience: 'internal' | 'external';
  message: string;
  postedAt: string;
}

export interface PageDispatch {
  id: string;
  incidentId: string;
  team: string;
  responder: string;
  note: string;
  pagedAt: string;
}

// ============================================================================
// Tool Invocation & Voice Session Telemetry
// ============================================================================

export type ToolName =
  | 'list_active_incidents'
  | 'inspect_logs'
  | 'check_deploy_diff'
  | 'request_rollback'
  | 'execute_rollback'
  | 'abort_rollback'
  | 'page_secondary_oncall'
  | 'post_status_update';

export interface ToolInvocationEvent {
  id: string;
  callSid: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  status: 'ok' | 'gate_armed' | 'error';
  summary: string;
  detail?: unknown;
  durationMs: number;
  timestamp: string;
}

export type TranscriptRole = 'caller' | 'agent' | 'system' | 'dtmf';

export interface TranscriptEntry {
  id: string;
  turnId: string;
  callSid: string;
  role: TranscriptRole;
  text: string;
  streaming?: boolean;
  interrupted?: boolean;
  utteranceUntilInterrupt?: string;
  cancelledChars?: number;
  durationUntilInterruptMs?: number;
  ttftMs?: number;
  dtmfDigit?: string;
  timestamp: string;
}

export interface VoiceCallSession {
  callSid: string;
  sessionId: string;
  from: string;
  to: string;
  status: 'connected' | 'ended';
  source: 'twilio' | 'simulator';
  focusedIncidentId: string;
  startedAt: string;
  endedAt?: string;
  ttftSamplesMs: number[];
  avgTtftMs: number | null;
  bargeInCount: number;
  dtmfCount: number;
  activeTurnId: string | null;
}

export interface RuntimeConfigInfo {
  llmMode: 'openai-compat' | 'smart-demo';
  llmModel: string;
  twilioAuthEnforced: boolean;
  voicePath: string;
  dashboardPath: string;
}

export interface ConsoleSnapshot {
  incidents: Incident[];
  activeCall: VoiceCallSession | null;
  pendingApproval: PendingApproval | null;
  transcript: TranscriptEntry[];
  toolEvents: ToolInvocationEvent[];
  statusUpdates: StatusUpdate[];
  pages: PageDispatch[];
  runtimeConfig: RuntimeConfigInfo;
  serverTime: string;
}

// ============================================================================
// Dashboard WebSocket Event Stream
// ============================================================================

export type DashboardEvent =
  | { type: 'snapshot'; payload: ConsoleSnapshot }
  | { type: 'telemetry_tick'; payload: { incidents: Incident[]; serverTime: string } }
  | { type: 'incident_updated'; payload: { incident: Incident } }
  | { type: 'call_updated'; payload: { activeCall: VoiceCallSession | null } }
  | { type: 'approval_updated'; payload: { pendingApproval: PendingApproval | null } }
  | { type: 'transcript_entry'; payload: { entry: TranscriptEntry } }
  | { type: 'transcript_delta'; payload: { id: string; turnId: string; token: string; fullText: string; ttftMs?: number } }
  | {
      type: 'voice_interrupt';
      payload: {
        id: string;
        turnId: string;
        utteranceUntilInterrupt: string;
        cancelledChars: number;
        durationUntilInterruptMs?: number;
        bargeInCount: number;
      };
    }
  | { type: 'tool_invoked'; payload: { event: ToolInvocationEvent } }
  | { type: 'status_update_posted'; payload: { update: StatusUpdate } }
  | { type: 'page_dispatched'; payload: { dispatch: PageDispatch } };
