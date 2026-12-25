import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamVoiceTurn } from '../src/agent/llmRouter.js';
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

  it('refuses to arm and execute in one turn, then executes once the caller confirms', async () => {
    const engine = new IncidentEngine();

    await turn(engine, 'Go ahead and roll back checkout', 'request_rollback', 'execute_rollback');
    expect(engine.getPendingApproval()?.status).toBe('pending');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.4');

    await turn(engine, 'What changed in that deploy?', 'execute_rollback');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.4');

    await turn(engine, 'Confirm rollback', 'execute_rollback');
    expect(engine.getPendingApproval()?.resolvedBy).toBe('spoken_confirm');
    expect(engine.getIncident('INC-4021')?.currentVersion).toBe('v2.18.3');
  });
});
