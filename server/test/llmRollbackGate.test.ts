import { afterEach, describe, expect, it, vi } from 'vitest';
import { sanitizeSpeechToken, streamVoiceTurn } from '../src/agent/llmRouter.js';
import { loadConfig } from '../src/config.js';
import { IncidentEngine } from '../src/incidentEngine.js';

function sse(delta: unknown): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
}

function toolCalls(...names: string[]): Response {
  return sse({
    tool_calls: names.map((name, index) => ({
      index,
      id: `call_${index}`,
      function: { name, arguments: '{"incidentId":"INC-4021"}' },
    })),
  });
}

async function turn(engine: IncidentEngine, utterance: string, ...tools: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(toolCalls(...tools)).mockResolvedValueOnce(sse({ content: 'Done.' })),
  );
  await streamVoiceTurn({
    callSid: 'CA-LLM',
    utterance,
    focusedIncidentId: 'INC-4021',
    history: [{ role: 'user', content: utterance }],
    engine,
    config: { ...loadConfig(), llmApiKey: 'test', llmBaseUrl: 'http://llm.test/v1' },
    signal: new AbortController().signal,
    onToken: () => {},
  });
}

describe('rollback gate in LLM mode', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses to arm and execute in one turn, blocks false positives, then executes once confirmed', async () => {
    const engine = new IncidentEngine();

    await turn(engine, 'Go ahead and roll back checkout', 'request_rollback', 'execute_rollback');
    expect(engine.getPendingApproval()?.status).toBe('pending');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.4');

    await turn(engine, 'What changed in that deploy?', 'execute_rollback');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.4');

    // Non-confirmation phrases must NOT bypass the gate
    await turn(engine, 'Go ahead and check database logs first', 'execute_rollback');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.4');

    await turn(engine, 'Yes, inspect logs first', 'execute_rollback');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.4');

    await turn(engine, 'Confirm rollback', 'execute_rollback');
    expect(engine.getPendingApproval()?.resolvedBy).toBe('spoken_confirm');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.3');
  });

  it('allows abort_rollback tool in LLM mode and strips markdown from streamed speech tokens', async () => {
    expect(sanitizeSpeechToken('**SEV-1** `checkout-api` ### now')).toBe('SEV-1 checkout-api  now');

    const engine = new IncidentEngine();
    engine.executeTool('CA-LLM', 'request_rollback', { incidentId: 'INC-4021' });
    const spoken: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(toolCalls('abort_rollback'))
        .mockResolvedValueOnce(sse({ content: '**Rollback** `aborted` safely.' })),
    );

    await streamVoiceTurn({
      callSid: 'CA-LLM',
      utterance: 'Cancel the rollback',
      focusedIncidentId: 'INC-4021',
      history: [{ role: 'user', content: 'Cancel the rollback' }],
      engine,
      config: { ...loadConfig(), llmApiKey: 'test', llmBaseUrl: 'http://llm.test/v1' },
      signal: new AbortController().signal,
      onToken: (tok) => spoken.push(tok),
    });

    expect(engine.getPendingApproval()?.status).toBe('aborted');
    expect(spoken.join('')).toBe('Rollback aborted safely.');
  });

  it('falls back to Smart Demo Agent when upstream LLM times out', async () => {
    const engine = new IncidentEngine();
    const spoken: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
      ),
    );

    const outcome = await streamVoiceTurn({
      callSid: 'CA-TIMEOUT',
      utterance: 'Inspect logs on checkout API',
      focusedIncidentId: 'INC-4021',
      history: [{ role: 'user', content: 'Inspect logs on checkout API' }],
      engine,
      config: {
        ...loadConfig(),
        llmApiKey: 'test',
        llmBaseUrl: 'http://llm.test/v1',
        llmTimeoutMs: 35,
        streamTokenDelayMs: 0,
      },
      signal: new AbortController().signal,
      onToken: (tok) => spoken.push(tok),
    });

    expect(outcome.aborted).toBe(false);
    expect(spoken.join('').toLowerCase()).toContain('checkout');
  });
});
