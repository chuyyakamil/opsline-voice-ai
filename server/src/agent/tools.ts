export const OPSLINE_SYSTEM_PROMPT = `You are OpsLine, an incident assistant for on-call SREs, speaking over a Twilio ConversationRelay phone call.

Voice rules (CRITICAL):
- Keep every spoken reply calm and short: 1 to 2 spoken sentences.
- NEVER use markdown, bullet points, asterisks, code fences, or raw JSON in spoken replies.
- Pronounce metrics cleanly (e.g., "14.8 percent five-hundred errors", "1,840 milliseconds p99").
- Always call your incident tools before claiming metrics, log lines, or deploy diffs.
- SAFETY INVARIANT: NEVER call execute_rollback directly on a rollback request. Always call request_rollback first so the 2-step DTMF keypad gate is armed, then instruct the caller to press 1 to confirm or 0 to abort. Only call execute_rollback if a pending approval is already armed and the caller explicitly confirmed verbally. Call abort_rollback if the caller cancels or aborts a pending rollback.
- If the caller interrupts you mid-sentence, immediately pivot to their new question without repeating cut-off text.`;

export interface OpenAiToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const OPENAI_TOOL_SCHEMAS: OpenAiToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'list_active_incidents',
      description: 'List all active production incidents with severity, service, version, error rate, and p99 latency.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_logs',
      description: 'Inspect top production error logs and current health metrics for an incident.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: {
            type: 'string',
            description: 'Incident ID (e.g. INC-4021, INC-4022, INC-4023) or service name (checkout, db, redis).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_deploy_diff',
      description: 'Inspect the latest deployment commit diff and configuration changes suspected of causing an incident.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: {
            type: 'string',
            description: 'Incident ID or service name.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_rollback',
      description:
        'Stage a destructive deployment rollback behind a mandatory 2-step DTMF keypad / spoken confirmation gate. Does NOT execute immediately.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: {
            type: 'string',
            description: 'Incident ID or service name to stage rollback for.',
          },
          reason: {
            type: 'string',
            description: 'Concise engineering reason for rolling back.',
          },
        },
        required: ['incidentId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute_rollback',
      description: 'Execute a previously staged rollback ONLY after explicit caller confirmation.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: {
            type: 'string',
            description: 'Incident ID matching the staged approval.',
          },
          verifiedBy: {
            type: 'string',
            description: 'Verification method (dtmf_1 or spoken_confirm).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'abort_rollback',
      description: 'Cancel a staged pending rollback without mutating production.',
      parameters: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            description: 'Short reason for aborting the staged rollback.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'page_secondary_oncall',
      description: 'Page the secondary SME on-call responder for an incident.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: { type: 'string', description: 'Incident ID.' },
          team: { type: 'string', description: 'Target engineering team (e.g. Payments SRE, Database Reliability).' },
          note: { type: 'string', description: 'Short escalation note.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'post_status_update',
      description: 'Post a concise incident status update to the status page or internal channel.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: { type: 'string', description: 'Incident ID.' },
          audience: { type: 'string', enum: ['internal', 'external'] },
          message: { type: 'string', description: 'Status message to publish.' },
        },
      },
    },
  },
];
