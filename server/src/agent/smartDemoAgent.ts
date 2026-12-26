import type { IncidentEngine } from '../incidentEngine.js';

export interface SmartAgentTurnResult {
  replyText: string;
  focusedIncidentId: string;
  shouldEndCall?: boolean;
  handoffReason?: string;
}

const SPOKEN_ABORT = /\b(abort|cancel|stop|hold off|never mind|do not|don't)\b/;
const SPOKEN_CONFIRM =
  /\b(confirm|confirmed|approve|approved|yes execute|execute rollback|do it)\b|\bgo ahead(?: and)? (?:roll\s*back|rollback|revert|execute)\b/;

export function isSpokenConfirmation(utterance: string): boolean {
  const lower = utterance.toLowerCase();
  return SPOKEN_CONFIRM.test(lower) && !SPOKEN_ABORT.test(lower);
}

export function runSmartDemoAgent(params: {
  callSid: string;
  utterance: string;
  focusedIncidentId: string;
  engine: IncidentEngine;
}): SmartAgentTurnResult {
  const { callSid, utterance, engine } = params;
  const text = utterance.trim();
  const lower = text.toLowerCase();

  // Detect if caller explicitly named another service or incident
  let focused = params.focusedIncidentId;
  const explicitlyMentioned = detectMentionedIncident(lower);
  if (explicitlyMentioned) {
    focused = explicitlyMentioned;
  }

  const pending = engine.getPendingApproval();

  // 1. Check for end-of-call intent
  if (/\b(goodbye|bye|hang up|end call|that's all|we're done|all clear sign off)\b/.test(lower)) {
    const incidents = engine.getIncidents();
    const mitigatedCount = incidents.filter((i) => i.status === 'mitigated').length;
    return {
      replyText: `Copy that. ${mitigatedCount} incident${mitigatedCount === 1 ? '' : 's'} mitigated. Closing the call now.`,
      focusedIncidentId: focused,
      shouldEndCall: true,
      handoffReason: 'caller_completed',
    };
  }

  // 2. If a 2-step rollback gate is pending, check for verbal confirm or abort
  if (pending && pending.status === 'pending') {
    if (SPOKEN_ABORT.test(lower)) {
      engine.abortPendingApproval('spoken_abort');
      return {
        replyText: `Rollback aborted for ${pending.service.replaceAll('-', ' ')}. Production remains on ${pending.fromVersion}. What should we inspect next?`,
        focusedIncidentId: pending.incidentId,
      };
    }
    if (SPOKEN_CONFIRM.test(lower)) {
      const res = engine.executeTool(callSid, 'execute_rollback', {
        incidentId: pending.incidentId,
        verifiedBy: 'spoken_confirm',
      });
      if (res.output.executed) {
        return {
          replyText: `Spoken confirmation verified. Rolling back ${pending.service.replaceAll('-', ' ')} from ${pending.fromVersion} to ${pending.toVersion} now. Five-hundred errors just dropped to ${String(res.output.newErrorRatePct)} percent and recovery is underway.`,
          focusedIncidentId: pending.incidentId,
        };
      }
    }
  }

  // 3. Rollback request arms the gate, never executes
  if (/\b(roll\s*back|rollback|revert|undo deploy|previous version)\b/.test(lower)) {
    const targetId = explicitlyMentioned ?? focused;
    const res = engine.executeTool(callSid, 'request_rollback', {
      incidentId: targetId,
      reason: `Caller asked for rollback: "${text}"`,
    });
    if (res.output.alreadyMitigated) {
      return {
        replyText: `${targetId} is already mitigated on healthy release ${String(res.output.currentVersion)}. Want me to post a status update or check another service?`,
        focusedIncidentId: targetId,
      };
    }
    const approval = res.output.approval as {
      service: string;
      fromVersion: string;
      toVersion: string;
      confirmDigit: string;
      abortDigit: string;
    };
    return {
      replyText: `Rollback staged for ${approval.service.replaceAll('-', ' ')}, reverting ${approval.fromVersion} back to ${approval.toVersion}. Safety gate armed. Press ${approval.confirmDigit} on your keypad or say confirm rollback to execute, or press ${approval.abortDigit} to abort.`,
      focusedIncidentId: targetId,
    };
  }

  // 4. Deploy diff / recent changes
  if (/\b(diff|deploy|release|commit|what changed|change|pr|pull request|version)\b/.test(lower)) {
    const targetId = explicitlyMentioned ?? focused;
    const res = engine.executeTool(callSid, 'check_deploy_diff', { incidentId: targetId });
    const diff = res.output.deployDiff as {
      fromVersion: string;
      toVersion: string;
      commitSha: string;
      deployedMinutesAgo: number;
      summary: string;
    };
    const svc = String(res.output.service).replaceAll('-', ' ');
    return {
      replyText: `${targetId} on ${svc} shipped ${diff.toVersion} ${diff.deployedMinutesAgo} minutes ago in commit ${diff.commitSha}. ${diff.summary} Say roll back ${svc} if you want me to arm the rollback gate.`,
      focusedIncidentId: targetId,
    };
  }

  // 5. Page secondary on-call
  if (/\b(page|escalate|wake|call secondary|on-call|oncall|dba|sre)\b/.test(lower)) {
    const targetId = explicitlyMentioned ?? focused;
    const team = lower.includes('db') || lower.includes('dba')
      ? 'Database Reliability'
      : lower.includes('redis') || lower.includes('cache')
        ? 'Core Caching Infra'
        : 'Payments SRE';
    const res = engine.executeTool(callSid, 'page_secondary_oncall', {
      incidentId: targetId,
      team,
      note: `Escalated from OpsLine voice call during ${targetId}.`,
    });
    const dispatch = res.output.dispatch as { responder: string; team: string };
    return {
      replyText: `Paged ${dispatch.responder} from ${dispatch.team} for ${targetId}. The page includes the incident ID.`,
      focusedIncidentId: targetId,
    };
  }

  // 6. Status page update
  if (/\b(status update|post update|status page|notify customers|publish|comms)\b/.test(lower)) {
    const targetId = explicitlyMentioned ?? focused;
    const res = engine.executeTool(callSid, 'post_status_update', {
      incidentId: targetId,
      audience: 'external',
    });
    const update = res.output.update as { message: string };
    return {
      replyText: `Published external status update for ${targetId}: ${update.message}`,
      focusedIncidentId: targetId,
    };
  }

  // 6b. Voice-first incident recap / timeline / pages summary
  if (/\b(summary|recap|timeline|who was paged|what have we done|actions taken)\b/.test(lower)) {
    const incidents = engine.getIncidents();
    const mitigated = incidents.filter((i) => i.status === 'mitigated');
    const active = incidents.filter((i) => i.status !== 'mitigated');
    const pages = engine.getPages();
    const updates = engine.getStatusUpdates();
    const parts: string[] = [
      `${mitigated.length} of ${incidents.length} incidents mitigated`,
    ];
    if (active.length > 0) {
      parts.push(`still open: ${active.map((i) => `${i.id} on ${i.service.replaceAll('-', ' ')}`).join(' and ')}`);
    }
    if (pages.length > 0) {
      parts.push(`${pages.length} page${pages.length === 1 ? '' : 's'} dispatched (${pages[0]!.responder})`);
    }
    if (updates.length > 0) {
      parts.push(`${updates.length} status update${updates.length === 1 ? '' : 's'} posted`);
    }
    return {
      replyText: `Incident recap: ${parts.join('. ')}. What would you like to tackle next?`,
      focusedIncidentId: focused,
    };
  }

  // 7. Inspect logs / latency / root cause / specific service query
  if (
    /\b(log|logs|error|errors|latency|p99|database|postgres|pool|redis|cache|checkout|inspect|check|why|root cause|failing|spike|metrics|health)\b/.test(
      lower,
    )
  ) {
    const targetId = explicitlyMentioned ?? focused;
    const res = engine.executeTool(callSid, 'inspect_logs', { incidentId: targetId });
    const metrics = res.output.metrics as {
      errorRatePct: number;
      p99LatencyMs: number;
      saturationPct: number;
    };
    const topLogs = res.output.topLogs as Array<{ message: string; count: number }>;
    const top = topLogs[0];
    const svc = String(res.output.service).replaceAll('-', ' ');

    if (res.output.status === 'mitigated') {
      return {
        replyText: `${targetId} on ${svc} is mitigated. Error rate is down to ${metrics.errorRatePct} percent and p99 latency is ${metrics.p99LatencyMs} milliseconds.`,
        focusedIncidentId: targetId,
      };
    }

    const logExcerpt = top ? summarizeLogForSpeech(top.message) : 'elevated error volume';
    return {
      replyText: `Checking ${svc} under ${targetId}. Error rate is ${metrics.errorRatePct} percent with p99 latency at ${metrics.p99LatencyMs} milliseconds and ${metrics.saturationPct} percent saturation. Top error signature is ${logExcerpt}. Want me to check the deploy diff or arm a rollback?`,
      focusedIncidentId: targetId,
    };
  }

  // 8. Default / status overview -> list active incidents
  const res = engine.executeTool(callSid, 'list_active_incidents', {});
  const list = res.output.incidents as Array<{
    id: string;
    severity: string;
    status: string;
    service: string;
    errorRatePct: number;
    p99LatencyMs: number;
  }>;
  const active = list.filter((i) => i.status !== 'mitigated');

  if (active.length === 0) {
    return {
      replyText: 'All production incidents are currently mitigated and metrics are nominal. Say post status update or goodbye to end the call.',
      focusedIncidentId: focused,
    };
  }

  const top = active[0]!;
  const others = active.slice(1).map((i) => `${i.id} on ${i.service.replaceAll('-', ' ')}`).join(' and ');
  const tail = others ? ` We also have SEV-2 alerts on ${others}.` : '';
  return {
    replyText: `We have ${active.length} active incidents. Top priority is ${top.severity} ${top.id} on ${top.service.replaceAll('-', ' ')} at ${top.errorRatePct} percent errors and ${top.p99LatencyMs} milliseconds p99.${tail} Which one should we inspect first?`,
    focusedIncidentId: top.id,
  };
}

function detectMentionedIncident(lower: string): string | undefined {
  if (lower.includes('4021') || lower.includes('checkout') || lower.includes('stripe') || lower.includes('2.18')) {
    return 'INC-4021';
  }
  if (lower.includes('4022') || lower.includes('database') || lower.includes('postgres') || /\bdb\b/.test(lower) || lower.includes('pool')) {
    return 'INC-4022';
  }
  if (lower.includes('4023') || lower.includes('redis') || lower.includes('cache') || lower.includes('stampede') || lower.includes('session')) {
    return 'INC-4023';
  }
  return undefined;
}

function summarizeLogForSpeech(msg: string): string {
  if (msg.includes('StripeIdempotencyGuard')) {
    return 'Stripe idempotency guard timing out at 150 milliseconds on checkout confirm';
  }
  if (msg.includes('remaining connection slots')) {
    return 'PgBouncer connection pool exhaustion with 418 queued clients hitting the 200 slot cap';
  }
  if (msg.includes('Cache miss storm')) {
    return 'a Redis session cache miss storm dropping hit ratio to 61 percent';
  }
  return msg.slice(0, 95);
}
