import { describe, expect, it } from 'vitest';
import { IncidentEngine } from '../src/incidentEngine.js';

describe('IncidentEngine Deterministic SRE Tools & Safety Gate', () => {
  it('seeds 3 active production incidents and lists them accurately', () => {
    const engine = new IncidentEngine();
    const res = engine.executeTool('CA-TEST', 'list_active_incidents');

    expect(res.event.status).toBe('ok');
    expect(res.output.activeCount).toBe(3);
    const incidents = engine.getIncidents();
    expect(incidents.map((i) => i.id)).toEqual(['INC-4021', 'INC-4022', 'INC-4023']);
    expect(incidents[0]!.metrics.errorRatePct).toBeGreaterThan(10);
  });

  it('blocks execute_rollback when no 2-step approval gate is armed', () => {
    const engine = new IncidentEngine();
    const res = engine.executeTool('CA-TEST', 'execute_rollback', {
      incidentId: 'INC-4021',
      verifiedBy: 'unauthorized_attempt',
    });

    expect(res.event.status).toBe('error');
    expect(res.output.error).toBe('SAFETY_GATE_REQUIRED');
    expect(engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.4');
    expect(engine.getIncident('INC-4021')!.status).toBe('investigating');
  });

  it('executes rollback after request_rollback gate and drives live error-rate recovery', () => {
    const engine = new IncidentEngine();
    const initialErr = engine.getIncident('INC-4021')!.metrics.errorRatePct;

    const reqRes = engine.executeTool('CA-TEST', 'request_rollback', {
      incidentId: 'INC-4021',
      reason: 'StripeIdempotencyGuard timeout regression',
    });
    expect(reqRes.event.status).toBe('gate_armed');
    expect(engine.getPendingApproval()?.status).toBe('pending');
    expect(engine.getPendingApproval()?.confirmDigit).toBe('1');
    expect(engine.getPendingApproval()?.abortDigit).toBe('0');

    // Production MUST remain unchanged before confirmation
    expect(engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.4');

    const execRes = engine.executeTool('CA-TEST', 'execute_rollback', {
      incidentId: 'INC-4021',
      verifiedBy: 'dtmf_1',
    });
    expect(execRes.event.status).toBe('ok');
    expect(execRes.output.executed).toBe(true);
    expect(engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.3');
    expect(engine.getIncident('INC-4021')!.status).toBe('mitigated');

    // Tick telemetry several times and verify error rate converges below 0.5%
    for (let i = 0; i < 6; i += 1) {
      engine.tickTelemetry();
    }
    const postErr = engine.getIncident('INC-4021')!.metrics.errorRatePct;
    expect(postErr).toBeLessThan(initialErr * 0.1);
    expect(postErr).toBeLessThan(0.5);
  });

  it('aborts pending rollback safely without mutating production state', () => {
    const engine = new IncidentEngine();
    engine.executeTool('CA-TEST', 'request_rollback', { incidentId: 'INC-4021' });
    const aborted = engine.abortPendingApproval('dtmf_0');

    expect(aborted?.status).toBe('aborted');
    expect(aborted?.resolvedBy).toBe('dtmf_0');
    expect(engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.4');
    expect(engine.getIncident('INC-4021')!.status).not.toBe('mitigated');
  });

  it('supports paging secondary on-call and posting status updates', () => {
    const engine = new IncidentEngine();
    const page = engine.executeTool('CA-TEST', 'page_secondary_oncall', {
      incidentId: 'INC-4022',
      team: 'Database Reliability',
    });
    expect(page.output.dispatched).toBe(true);
    expect(engine.getPages()).toHaveLength(1);

    const status = engine.executeTool('CA-TEST', 'post_status_update', {
      incidentId: 'INC-4021',
      audience: 'external',
      message: 'Rolling back checkout-api to v2.18.3.',
    });
    expect(status.output.posted).toBe(true);
    expect(engine.getStatusUpdates()).toHaveLength(1);
  });
});
