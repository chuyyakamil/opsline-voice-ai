import type { ToolName } from '@opsline/shared';
import type { OpsLineConfig } from '../config.js';
import type { IncidentEngine } from '../incidentEngine.js';
import { isSpokenConfirmation, runSmartDemoAgent } from './smartDemoAgent.js';
import { OPENAI_TOOL_SCHEMAS, OPSLINE_SYSTEM_PROMPT } from './tools.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: OpenAiToolCall[];
}

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface StreamTurnParams {
  callSid: string;
  utterance: string;
  focusedIncidentId: string;
  history: ChatMessage[];
  engine: IncidentEngine;
  config: OpsLineConfig;
  signal: AbortSignal;
  onToken: (token: string) => void;
}

export interface StreamTurnOutcome {
  fullText: string;
  aborted: boolean;
  focusedIncidentId: string;
  shouldEndCall?: boolean;
  handoffReason?: string;
}

export function sanitizeSpeechToken(token: string): string {
  return token.replace(/[*`#]+/g, '');
}

export function chunkTextForVoiceStreaming(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    const slice = words.slice(i, i + 2).join(' ');
    const needsTrailingSpace = i + 2 < words.length;
    chunks.push(needsTrailingSpace ? `${slice} ` : slice);
  }
  return chunks;
}

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal.aborted);
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function streamVoiceTurn(params: StreamTurnParams): Promise<StreamTurnOutcome> {
  if (params.config.llmApiKey) {
    let emittedAny = false;
    const trackedOnToken = (token: string) => {
      emittedAny = true;
      params.onToken(token);
    };
    try {
      return await streamOpenAiCompatibleTurn({ ...params, onToken: trackedOnToken });
    } catch (err) {
      if (params.signal.aborted) {
        return { fullText: '', aborted: true, focusedIncidentId: params.focusedIncidentId };
      }
      if (emittedAny) {
        return { fullText: '', aborted: false, focusedIncidentId: params.focusedIncidentId };
      }
      // Fall back to the local agent if the LLM fails or times out before speaking
      console.warn('[opsline] LLM API fallback to Smart Demo Agent:', err instanceof Error ? err.message : String(err));
    }
  }

  return streamSmartDemoTurn(params);
}

async function streamSmartDemoTurn(params: StreamTurnParams): Promise<StreamTurnOutcome> {
  const { callSid, utterance, focusedIncidentId, engine, config, signal, onToken } = params;

  const result = runSmartDemoAgent({
    callSid,
    utterance,
    focusedIncidentId,
    engine,
  });

  const chunks = chunkTextForVoiceStreaming(result.replyText);
  let emitted = '';

  for (let i = 0; i < chunks.length; i += 1) {
    if (signal.aborted) {
      return {
        fullText: emitted,
        aborted: true,
        focusedIncidentId: result.focusedIncidentId,
      };
    }
    const token = chunks[i]!;
    emitted += token;
    onToken(token);

    if (i < chunks.length - 1 && config.streamTokenDelayMs > 0) {
      const ok = await sleep(config.streamTokenDelayMs, signal);
      if (!ok) {
        return {
          fullText: emitted,
          aborted: true,
          focusedIncidentId: result.focusedIncidentId,
        };
      }
    }
  }

  return {
    fullText: emitted,
    aborted: signal.aborted,
    focusedIncidentId: result.focusedIncidentId,
    shouldEndCall: result.shouldEndCall,
    handoffReason: result.handoffReason,
  };
}

async function streamOpenAiCompatibleTurn(params: StreamTurnParams): Promise<StreamTurnOutcome> {
  const { callSid, utterance, focusedIncidentId, history, engine, config, signal, onToken } = params;
  const endpoint = `${config.llmBaseUrl}/chat/completions`;

  const messages: ChatMessage[] = [
    { role: 'system', content: OPSLINE_SYSTEM_PROMPT },
    ...history,
  ];

  // The model can ask for execute_rollback at any time. Only the caller can approve it,
  // and only for a gate that was armed before this turn.
  const gate = engine.getPendingApproval();
  const approvedGateId =
    gate?.status === 'pending' && isSpokenConfirmation(utterance) ? gate.id : null;

  // Up to 2 rounds: (1) tool-call round -> execute tools -> (2) streamed spoken response
  let currentFocus = focusedIncidentId;

  for (let round = 0; round < 2; round += 1) {
    const reqController = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => reqController.abort();
    if (signal.aborted) {
      reqController.abort();
    } else {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timeoutId =
      config.llmTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            reqController.abort();
          }, config.llmTimeoutMs)
        : null;

    let parsed: { content: string; toolCalls: OpenAiToolCall[]; aborted: boolean };
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.llmApiKey}`,
        },
        body: JSON.stringify({
          model: config.llmModel,
          messages,
          tools: OPENAI_TOOL_SCHEMAS,
          tool_choice: round === 0 ? 'auto' : 'none',
          stream: true,
          temperature: 0.2,
          max_tokens: 180,
        }),
        signal: reqController.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`LLM HTTP ${response.status}`);
      }

      parsed = await consumeOpenAiSse(response.body, reqController.signal, (tok) => {
        const clean = sanitizeSpeechToken(tok);
        if (clean) onToken(clean);
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      signal.removeEventListener('abort', onCallerAbort);
    }

    if (timedOut && !signal.aborted) {
      throw new Error(`LLM request timed out after ${config.llmTimeoutMs}ms`);
    }

    if (parsed.aborted || signal.aborted) {
      return {
        fullText: parsed.content,
        aborted: true,
        focusedIncidentId: currentFocus,
      };
    }

    if (parsed.toolCalls.length === 0) {
      return {
        fullText: parsed.content,
        aborted: false,
        focusedIncidentId: currentFocus,
      };
    }

    messages.push({
      role: 'assistant',
      content: parsed.content || '',
      tool_calls: parsed.toolCalls,
    });

    for (const tc of parsed.toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = tc.function.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
      } catch {
        args = {};
      }
      if (typeof args.incidentId === 'string') {
        const resolved = engine.resolveIncidentId(args.incidentId);
        if (resolved) currentFocus = resolved;
      }
      const toolName = tc.function.name as ToolName;
      if (toolName === 'execute_rollback') {
        if (!approvedGateId || engine.getPendingApproval()?.id !== approvedGateId) {
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({
              error: 'CALLER_CONFIRMATION_REQUIRED',
              message: 'Ask the caller to press 1 or say confirm rollback.',
            }),
          });
          continue;
        }
        args.verifiedBy = 'spoken_confirm';
      }
      const result = engine.executeTool(callSid, toolName, args);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(result.output),
      });
    }
  }

  return {
    fullText: 'Tool check completed. What would you like to do next?',
    aborted: false,
    focusedIncidentId: currentFocus,
  };
}

async function consumeOpenAiSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onToken: (token: string) => void,
): Promise<{ content: string; toolCalls: OpenAiToolCall[]; aborted: boolean }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  const toolCallsByIndex = new Map<number, OpenAiToolCall>();

  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel();
        return { content, toolCalls: [], aborted: true };
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          content += delta.content;
          onToken(delta.content);
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const existing = toolCallsByIndex.get(idx) ?? {
              id: tc.id ?? `call_${idx}`,
              type: 'function' as const,
              function: { name: '', arguments: '' },
            };
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.function.name += tc.function.name;
            if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
            toolCallsByIndex.set(idx, existing);
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return {
    content,
    toolCalls: Array.from(toolCallsByIndex.values()),
    aborted: signal.aborted,
  };
}
