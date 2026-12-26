import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type {
  ConversationRelayOutboundMessage,
  DashboardEvent,
} from '@opsline/shared';
import { createOpsLineServer, type OpsLineServerContext } from '../src/app.js';
import { computeTwilioSignature } from '../src/twilio.js';

function openWsWithRecorder<T>(url: string): Promise<{ ws: WebSocket; events: T[] }> {
  return new Promise((resolve, reject) => {
    const events: T[] = [];
    const ws = new WebSocket(url);
    ws.on('message', (raw) => {
      events.push(JSON.parse(String(raw)) as T);
    });
    ws.once('open', () => resolve({ ws, events }));
    ws.once('error', reject);
  });
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function collectTurnFrames(
  ws: WebSocket,
  timeoutMs = 5000,
): Promise<{ text: string; frames: ConversationRelayOutboundMessage[] }> {
  return new Promise((resolve, reject) => {
    const frames: ConversationRelayOutboundMessage[] = [];
    let text = '';
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for last:true frame. Collected: ${JSON.stringify(frames)}`));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(String(raw)) as ConversationRelayOutboundMessage;
      frames.push(frame);
      if (frame.type === 'text') {
        text += frame.token;
        if (frame.last) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve({ text, frames });
        }
      }
    };

    ws.on('message', onMsg);
  });
}

describe('OpsLine ConversationRelay Full WebSocket & HTTP Integration', () => {
  let ctx: OpsLineServerContext | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.app.close();
      ctx = null;
    }
  });

  it('serves valid ConversationRelay TwiML and enforces X-Twilio-Signature when configured', async () => {
    const authToken = 'secret_hackathon_token_987';
    ctx = await createOpsLineServer({
      twilioAuthToken: authToken,
      publicBaseUrl: 'https://opsline.test.dev',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 0,
    });

    // Missing signature -> 403
    const rejected = await ctx.app.inject({
      method: 'POST',
      url: '/twilio/voice',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'CallSid=CA111&From=%2B14155550101&To=%2B18005550142',
    });
    expect(rejected.statusCode).toBe(403);

    // Valid Twilio signature -> 200 TwiML
    const formParams = {
      CallSid: 'CA111',
      From: '+14155550101',
      To: '+18005550142',
    };
    const sig = computeTwilioSignature(authToken, 'https://opsline.test.dev/twilio/voice', formParams);
    const accepted = await ctx.app.inject({
      method: 'POST',
      url: '/twilio/voice',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': sig,
      },
      payload: 'CallSid=CA111&From=%2B14155550101&To=%2B18005550142',
    });

    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers['content-type']).toContain('text/xml');
    expect(accepted.body).toContain('<ConversationRelay');
    expect(accepted.body).toContain('url="wss://opsline.test.dev/ws/voice"');
    expect(accepted.body).toContain('dtmfDetection="true"');
    expect(accepted.body).toContain('interruptible="any"');
  });

  it('runs setup -> prompt -> tool calls -> pending rollback gate -> DTMF "1" -> rollback executed + dashboard sync', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 2,
    });

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');

    const { ws: dashWs, events: dashEvents } = await openWsWithRecorder<DashboardEvent>(
      `${wsBase}/ws/dashboard`,
    );

    const voiceWs = await openWs(`${wsBase}/ws/voice`);

    // 1. Setup
    voiceWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-INT-1',
        callSid: 'CA-INT-001',
        from: '+14155550199',
        to: '+18005550142',
      }),
    );

    // 2. Inspect logs
    const logsPromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Inspect logs on checkout API',
        last: true,
      }),
    );
    const logsTurn = await logsPromise;
    expect(logsTurn.text.toLowerCase()).toContain('checkout');
    expect(logsTurn.text.toLowerCase()).toContain('stripe idempotency');

    // 3. Check deploy diff
    const diffPromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Check the deploy diff for v2.18.4',
        last: true,
      }),
    );
    const diffTurn = await diffPromise;
    expect(diffTurn.text).toContain('v2.18.4');
    expect(diffTurn.text).toContain('a94f21c');

    // 4. Request rollback -> MUST arm 2-step gate without mutating production
    const gatePromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Roll back checkout API now',
        last: true,
      }),
    );
    const gateTurn = await gatePromise;
    expect(gateTurn.text.toLowerCase()).toContain('press 1');
    expect(ctx.engine.getPendingApproval()?.status).toBe('pending');
    expect(ctx.engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.4');

    // 5. DTMF "1" -> Executes rollback & drops 5xx rate immediately
    const confirmPromise = collectTurnFrames(voiceWs);
    voiceWs.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
    const confirmTurn = await confirmPromise;
    expect(confirmTurn.text.toLowerCase()).toContain('dtmf 1 verified');
    expect(confirmTurn.text).toContain('v2.18.3');

    const inc = ctx.engine.getIncident('INC-4021')!;
    expect(inc.status).toBe('mitigated');
    expect(inc.currentVersion).toBe('v2.18.3');
    expect(inc.metrics.errorRatePct).toBeLessThan(6);

    // Wait briefly for final dashboard broadcasts
    await new Promise((r) => setTimeout(r, 40));

    const eventTypes = new Set(dashEvents.map((e) => e.type));
    expect(eventTypes.has('snapshot')).toBe(true);
    expect(eventTypes.has('call_updated')).toBe(true);
    expect(eventTypes.has('tool_invoked')).toBe(true);
    expect(eventTypes.has('approval_updated')).toBe(true);
    expect(eventTypes.has('incident_updated')).toBe(true);

    const toolNames = dashEvents
      .filter((e): e is Extract<DashboardEvent, { type: 'tool_invoked' }> => e.type === 'tool_invoked')
      .map((e) => e.payload.event.toolName);
    expect(toolNames).toEqual([
      'inspect_logs',
      'check_deploy_diff',
      'request_rollback',
      'execute_rollback',
    ]);

    voiceWs.close();
    dashWs.close();
  });

  it('cancels in-flight streaming tokens immediately on mid-stream barge-in interrupt and pivots cleanly', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 35,
    });

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');

    const { ws: dashWs, events: dashEvents } = await openWsWithRecorder<DashboardEvent>(
      `${wsBase}/ws/dashboard`,
    );

    const voiceWs = await openWs(`${wsBase}/ws/voice`);
    voiceWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-BARGE',
        callSid: 'CA-BARGE-01',
      }),
    );

    const receivedBeforeInterrupt: ConversationRelayOutboundMessage[] = [];
    let sawTerminalLastOnInterruptedTurn = false;
    let interrupted = false;

    await new Promise<void>((resolve) => {
      const onMessage = (raw: WebSocket.RawData) => {
        const frame = JSON.parse(String(raw)) as ConversationRelayOutboundMessage;
        receivedBeforeInterrupt.push(frame);
        if (frame.type === 'text' && frame.last) {
          sawTerminalLastOnInterruptedTurn = true;
        }
        if (!interrupted && receivedBeforeInterrupt.length >= 2) {
          interrupted = true;
          const heard = receivedBeforeInterrupt
            .filter((f): f is Extract<ConversationRelayOutboundMessage, { type: 'text' }> => f.type === 'text')
            .map((f) => f.token)
            .join('');
          voiceWs.send(
            JSON.stringify({
              type: 'interrupt',
              utteranceUntilInterrupt: heard.trim(),
              durationUntilInterruptMs: 240,
            }),
          );
          // Wait 180ms to prove NO further tokens leak from the aborted stream
          setTimeout(() => {
            voiceWs.off('message', onMessage);
            resolve();
          }, 180);
        }
      };
      voiceWs.on('message', onMessage);
      voiceWs.send(
        JSON.stringify({
          type: 'prompt',
          voicePrompt: "What's on fire right now?",
          last: true,
        }),
      );
    });

    expect(interrupted).toBe(true);
    expect(sawTerminalLastOnInterruptedTurn).toBe(false);
    // Stream had ~25+ chunks total; cancelling after 2 chunks must leave total tiny
    expect(receivedBeforeInterrupt.length).toBeLessThan(6);

    const interruptEvents = dashEvents.filter(
      (e): e is Extract<DashboardEvent, { type: 'voice_interrupt' }> => e.type === 'voice_interrupt',
    );
    expect(interruptEvents.length).toBe(1);
    expect(interruptEvents[0]!.payload.bargeInCount).toBe(1);

    // Caller immediately pivots after interrupting -> switches to database incident INC-4022
    const pivotPromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Wait, check the database latency first',
        last: true,
      }),
    );
    const pivotTurn = await pivotPromise;
    expect(pivotTurn.text.toLowerCase()).toContain('orders db primary');
    expect(pivotTurn.text).toContain('INC-4022');

    voiceWs.close();
    dashWs.close();
  });

  it('safely aborts staged rollback on DTMF "0" and emits { type: "end" } on caller sign-off', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 1,
    });

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');
    const voiceWs = await openWs(`${wsBase}/ws/voice`);

    voiceWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-ABORT',
        callSid: 'CA-ABORT-01',
      }),
    );

    // Stage rollback
    const stagePromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Roll back checkout API',
        last: true,
      }),
    );
    await stagePromise;
    expect(ctx.engine.getPendingApproval()?.status).toBe('pending');

    // Press DTMF 0 to abort safely
    const abortPromise = collectTurnFrames(voiceWs);
    voiceWs.send(JSON.stringify({ type: 'dtmf', digit: '0' }));
    const abortTurn = await abortPromise;
    expect(abortTurn.text.toLowerCase()).toContain('aborted safely');
    expect(ctx.engine.getPendingApproval()?.status).toBe('aborted');
    expect(ctx.engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.4');
    expect(ctx.engine.getIncident('INC-4021')!.status).not.toBe('mitigated');

    // Sign off -> verify { type: "end" } frame emitted!
    const endFramePromise = new Promise<Extract<ConversationRelayOutboundMessage, { type: 'end' }>>(
      (resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected end frame')), 3000);
        voiceWs.on('message', (raw) => {
          const frame = JSON.parse(String(raw)) as ConversationRelayOutboundMessage;
          if (frame.type === 'end') {
            clearTimeout(timer);
            resolve(frame);
          }
        });
      },
    );

    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Goodbye, end call',
        last: true,
      }),
    );
    const endFrame = await endFramePromise;
    expect(endFrame.type).toBe('end');
    expect(endFrame.handoffData).toContain('caller_completed');

    voiceWs.close();
  });

  it('buffers interim prompt chunks (last: false -> last: true) and exposes healthy REST endpoints', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 1,
    });

    const health = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    const healthJson = health.json() as { status: string; activeIncidents: number; llmMode: string };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.activeIncidents).toBe(3);
    expect(healthJson.llmMode).toBe('smart-demo');

    const preview = await ctx.app.inject({ method: 'GET', url: '/api/twiml-preview' });
    expect(preview.statusCode).toBe(200);
    expect((preview.json() as { twiml: string }).twiml).toContain('<ConversationRelay');

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');
    const voiceWs = await openWs(`${wsBase}/ws/voice`);

    voiceWs.send(JSON.stringify({ type: 'setup', sessionId: 'VX-BUF', callSid: 'CA-BUF-01' }));

    const turnPromise = collectTurnFrames(voiceWs);
    // Interim chunk should be buffered until last: true arrives
    voiceWs.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Inspect logs on', last: false }));
    voiceWs.send(JSON.stringify({ type: 'prompt', voicePrompt: 'redis cache', last: true }));

    const turn = await turnPromise;
    expect(turn.text).toContain('INC-4023');
    expect(turn.text.toLowerCase()).toContain('redis');

    // Reset endpoint restores initial state cleanly
    const resetRes = await ctx.app.inject({ method: 'POST', url: '/api/incidents/reset' });
    expect(resetRes.statusCode).toBe(200);
    expect((resetRes.json() as { ok: boolean }).ok).toBe(true);

    voiceWs.close();
  });

  it('enforces X-Twilio-Signature on GET /twilio/voice as well as POST', async () => {
    const authToken = 'secret_get_webhook_token';
    ctx = await createOpsLineServer({
      twilioAuthToken: authToken,
      publicBaseUrl: 'https://opsline.test.dev',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 0,
    });

    const unsignedGet = await ctx.app.inject({
      method: 'GET',
      url: '/twilio/voice?CallSid=CA999',
    });
    expect(unsignedGet.statusCode).toBe(403);

    const sig = computeTwilioSignature(authToken, 'https://opsline.test.dev/twilio/voice?CallSid=CA999', {});
    const signedGet = await ctx.app.inject({
      method: 'GET',
      url: '/twilio/voice?CallSid=CA999',
      headers: { 'x-twilio-signature': sig },
    });
    expect(signedGet.statusCode).toBe(200);
    expect(signedGet.body).toContain('<ConversationRelay');
    expect(signedGet.body).toContain('welcomeGreetingInterruptible="true"');
  });

  it('preserves pivoted incident focus on barge-in, expires gate on disconnect, and answers voice recap', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 25,
    });

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');
    const voiceWs = await openWs(`${wsBase}/ws/voice`);

    voiceWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-FOCUS',
        callSid: 'CA-FOCUS-01',
      }),
    );

    // Start slow reply on INC-4023 (Redis), barge in immediately, pivot to INC-4022 (Postgres)
    await new Promise<void>((resolve) => {
      let seen = 0;
      const onMsg = (raw: WebSocket.RawData) => {
        const frame = JSON.parse(String(raw)) as ConversationRelayOutboundMessage;
        if (frame.type === 'text' && !frame.last) {
          seen += 1;
          if (seen === 2) {
            voiceWs.off('message', onMsg);
            voiceWs.send(
              JSON.stringify({
                type: 'interrupt',
                utteranceUntilInterrupt: 'Checking session',
                durationUntilInterruptMs: 90,
              }),
            );
            resolve();
          }
        }
      };
      voiceWs.on('message', onMsg);
      voiceWs.send(
        JSON.stringify({
          type: 'prompt',
          voicePrompt: 'Inspect logs on redis cache',
          last: true,
        }),
      );
    });

    const dbTurnPromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Check database latency instead',
        last: true,
      }),
    );
    const dbTurn = await dbTurnPromise;
    expect(dbTurn.text).toContain('INC-4022');

    // Follow-up without naming a service MUST resolve to INC-4022 (not aborted INC-4023)
    const diffPromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Check the deploy diff',
        last: true,
      }),
    );
    const diffTurn = await diffPromise;
    expect(diffTurn.text).toContain('INC-4022');
    expect(diffTurn.text).toContain('pg-pool-4.2.1');

    // Voice recap summarizes open/mitigated incidents
    const recapPromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Give me an incident recap',
        last: true,
      }),
    );
    const recapTurn = await recapPromise;
    expect(recapTurn.text.toLowerCase()).toContain('incident recap');
    expect(recapTurn.text).toContain('0 of 3 incidents mitigated');

    // Arm rollback, then hang up -> pending approval MUST expire with call_ended
    const stagePromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Roll back orders db',
        last: true,
      }),
    );
    await stagePromise;
    expect(ctx.engine.getPendingApproval()?.status).toBe('pending');

    voiceWs.close();
    await new Promise((r) => setTimeout(r, 60));
    expect(ctx.engine.getPendingApproval()?.status).toBe('expired');
    expect(ctx.engine.getPendingApproval()?.resolvedBy).toBe('call_ended');
  });

  it('informs caller cleanly when pressing DTMF 1 after approval gate TTL expires', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 0,
      approvalTtlMs: 30,
    });

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');
    const voiceWs = await openWs(`${wsBase}/ws/voice`);

    voiceWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-EXP',
        callSid: 'CA-EXP-01',
      }),
    );

    const stagePromise = collectTurnFrames(voiceWs);
    voiceWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Roll back checkout API',
        last: true,
      }),
    );
    await stagePromise;

    await new Promise((r) => setTimeout(r, 50));

    const dtmfPromise = collectTurnFrames(voiceWs);
    voiceWs.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
    const dtmfTurn = await dtmfPromise;

    expect(dtmfTurn.text.toLowerCase()).toContain('expired');
    expect(ctx.engine.getIncident('INC-4021')!.currentVersion).toBe('v2.18.4');

    voiceWs.close();
  });
});
