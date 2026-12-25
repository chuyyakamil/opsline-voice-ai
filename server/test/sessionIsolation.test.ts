import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ConsoleSnapshot, DashboardEvent, RuntimeConfigInfo } from '@opsline/shared';
import { createOpsLineServer, type OpsLineServerContext } from '../src/app.js';
import { SessionRegistry, sanitizeSessionId } from '../src/sessionRegistry.js';

const runtimeConfig: RuntimeConfigInfo = {
  llmMode: 'smart-demo',
  llmModel: 'test',
  twilioAuthEnforced: false,
  voicePath: '/ws/voice',
  dashboardPath: '/ws/dashboard',
};

function open(url: string): Promise<{ ws: WebSocket; events: DashboardEvent[] }> {
  return new Promise((resolve, reject) => {
    const events: DashboardEvent[] = [];
    const ws = new WebSocket(url);
    ws.on('message', (raw) => events.push(JSON.parse(String(raw)) as DashboardEvent));
    ws.once('open', () => resolve({ ws, events }));
    ws.once('error', reject);
  });
}

function sendTurn(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No last:true frame')), 5000);
    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(String(raw)) as { type: string; last?: boolean };
      if (msg.type !== 'text' || !msg.last) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve();
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify(frame));
  });
}

const say = (voicePrompt: string) => ({ type: 'prompt', voicePrompt, last: true });

describe('session isolation', () => {
  let ctx: OpsLineServerContext | null = null;

  afterEach(async () => {
    await ctx?.app.close();
    ctx = null;
  });

  it('keeps transcripts, tool calls, rollbacks and resets inside one session', async () => {
    ctx = await createOpsLineServer({
      twilioAuthToken: '',
      llmApiKey: '',
      telemetryIntervalMs: 0,
      streamTokenDelayMs: 0,
    });
    const { app } = ctx;
    const base = (await app.listen({ port: 0, host: '127.0.0.1' })).replace(/^http/, 'ws');
    const state = async (id?: string) =>
      (await app.inject(id ? `/api/state?session=${id}` : '/api/state')).json() as ConsoleSnapshot;

    const dashA = await open(`${base}/ws/dashboard?session=a`);
    const dashB = await open(`${base}/ws/dashboard?session=b`);
    const voiceA = await open(`${base}/ws/voice?session=a`);
    const voiceB = await open(`${base}/ws/voice?session=b`);

    voiceA.ws.send(JSON.stringify({ type: 'setup', callSid: 'SIM-A' }));
    voiceB.ws.send(JSON.stringify({ type: 'setup', callSid: 'SIM-B' }));
    await sendTurn(voiceA.ws, say('Roll back checkout API now'));
    await sendTurn(voiceB.ws, say('Inspect logs on redis cache'));
    await sendTurn(voiceA.ws, { type: 'dtmf', digit: '1' });
    await new Promise((r) => setTimeout(r, 40));

    const rawA = JSON.stringify(dashA.events);
    const rawB = JSON.stringify(dashB.events);
    expect(rawA).toContain('Roll back checkout API now');
    expect(rawA).not.toContain('SIM-B');
    expect(rawA).not.toContain('Inspect logs on redis cache');
    expect(rawB).toContain('Inspect logs on redis cache');
    expect(rawB).not.toContain('SIM-A');
    expect(rawB).not.toContain('Roll back checkout API now');

    const a = await state('a');
    const b = await state('b');
    expect(a.toolEvents.map((e) => e.toolName).sort()).toEqual(['execute_rollback', 'request_rollback']);
    expect(b.toolEvents.map((e) => e.toolName)).toEqual(['inspect_logs']);
    expect(a.incidents.find((i) => i.id === 'INC-4021')?.currentVersion).toBe('v2.18.3');
    expect(b.incidents.find((i) => i.id === 'INC-4021')?.currentVersion).toBe('v2.18.4');
    expect(b.pendingApproval).toBeNull();

    const shared = await state();
    expect(shared.transcript).toEqual([]);
    expect(shared.toolEvents).toEqual([]);

    await app.inject({ method: 'POST', url: '/api/incidents/reset?session=b' });
    expect((await state('b')).transcript).toEqual([]);
    expect((await state('a')).transcript.length).toBeGreaterThan(0);

    for (const { ws } of [dashA, dashB, voiceA, voiceB]) ws.close();
  });

  it('sanitizes ids and falls back to the default session', () => {
    expect(sanitizeSessionId(undefined)).toBe('default');
    expect(sanitizeSessionId('../<>')).toBe('default');
    expect(sanitizeSessionId('a/b_c-1')).toBe('ab_c-1');
    expect(sanitizeSessionId(['x', 'y'])).toBe('x');
    expect(sanitizeSessionId('z'.repeat(200))).toHaveLength(48);
  });

  it('evicts the least recently used closed session at the cap and refuses when all are open', () => {
    let now = 0;
    const registry = new SessionRegistry(runtimeConfig, { maxSessions: 3, idleTtlMs: 1000, now: () => now });
    const a = registry.acquire('a')!;
    now = 1;
    registry.acquire('b');
    now = 2;
    registry.acquire('a');
    now = 3;
    registry.acquire('c');
    expect(registry.all().map((s) => s.id)).toEqual(['default', 'a', 'c']);

    const closed: number[] = [];
    const socket = () => ({ on: () => {}, close: (code: number) => closed.push(code) }) as unknown as WebSocket;
    registry.attach(a, socket());
    registry.attach(registry.acquire('c')!, socket());
    expect(registry.acquire('d')).toBeNull();
    expect(registry.size).toBe(3);

    now = 5000;
    expect(registry.acquire('d')?.id).toBe('d');
    expect(registry.all().map((s) => s.id)).toEqual(['default', 'c', 'd']);
    expect(closed).toEqual([1001]);
  });

  it('sweeps idle closed sessions but keeps the default one', () => {
    let now = 0;
    const registry = new SessionRegistry(runtimeConfig, { idleTtlMs: 1000, now: () => now });
    registry.acquire('a');
    now = 999;
    registry.sweep();
    expect(registry.size).toBe(2);
    now = 1000;
    registry.sweep();
    expect(registry.all()).toEqual([registry.defaultSession]);
  });
});
