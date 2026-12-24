import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import type { RuntimeConfigInfo } from '@opsline/shared';
import { loadConfig, type OpsLineConfig } from './config.js';
import { IncidentEngine } from './incidentEngine.js';
import { DashboardHub } from './dashboardHub.js';
import { VoiceSessionHandler } from './voiceSession.js';
import {
  buildConversationRelayTwiml,
  buildWelcomeGreeting,
  httpToWsUrl,
  resolvePublicHttpBaseUrl,
  verifyTwilioSignature,
} from './twilio.js';

export interface OpsLineServerContext {
  app: FastifyInstance;
  config: OpsLineConfig;
  engine: IncidentEngine;
  hub: DashboardHub;
  stopTelemetry: () => void;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function createOpsLineServer(
  configOverrides: Partial<OpsLineConfig> = {},
): Promise<OpsLineServerContext> {
  const config = loadConfig(configOverrides);
  const startedAtMs = Date.now();

  const runtimeConfig: RuntimeConfigInfo = {
    llmMode: config.llmApiKey ? 'openai-compat' : 'smart-demo',
    llmModel: config.llmApiKey ? config.llmModel : 'opsline-smart-demo-v1',
    twilioAuthEnforced: Boolean(config.twilioAuthToken),
    voicePath: '/ws/voice',
    dashboardPath: '/ws/dashboard',
  };

  let hub!: DashboardHub;

  const engine = new IncidentEngine({
    onIncidentUpdated: (incident) => {
      hub?.broadcast({ type: 'incident_updated', payload: { incident } });
    },
    onApprovalUpdated: (pendingApproval) => {
      hub?.broadcast({ type: 'approval_updated', payload: { pendingApproval } });
    },
    onToolInvoked: (event) => {
      hub?.broadcast({ type: 'tool_invoked', payload: { event } });
    },
    onStatusUpdatePosted: (update) => {
      hub?.broadcast({ type: 'status_update_posted', payload: { update } });
    },
    onPageDispatched: (dispatch) => {
      hub?.broadcast({ type: 'page_dispatched', payload: { dispatch } });
    },
    onTelemetryTick: (incidents) => {
      hub?.broadcast({
        type: 'telemetry_tick',
        payload: { incidents, serverTime: new Date().toISOString() },
      });
    },
  });

  hub = new DashboardHub(engine, runtimeConfig);

  const app = Fastify({
    logger: false,
  });

  await app.register(cors, { origin: true });
  await app.register(formbody);
  await app.register(websocket);

  // Health & War-Room State APIs
  app.get('/api/health', async () => {
    const incidents = engine.getIncidents();
    const activeIncidents = incidents.filter((i) => i.status !== 'mitigated').length;
    return {
      status: 'ok',
      service: 'opsline-voice-ai',
      uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
      llmMode: runtimeConfig.llmMode,
      twilioAuthEnforced: runtimeConfig.twilioAuthEnforced,
      activeIncidents,
      dashboardClients: hub.getClientCount(),
      activeCallStatus: hub.getActiveCall()?.status ?? 'idle',
    };
  });

  app.get('/api/state', async () => hub.getSnapshot());

  app.post('/api/incidents/reset', async () => {
    engine.reset();
    hub.resetSessionTranscript();
    return { ok: true, snapshot: hub.getSnapshot() };
  });

  app.get('/api/twiml-preview', async (req) => {
    const httpBase = resolvePublicHttpBaseUrl(config, req.headers);
    const wsUrl = httpToWsUrl(httpBase, '/ws/voice');
    const welcomeGreeting = buildWelcomeGreeting(engine.getIncidents());
    const twiml = buildConversationRelayTwiml({ wsUrl, welcomeGreeting, config });
    return {
      webhookUrl: `${httpBase}/twilio/voice`,
      wsUrl,
      twilioAuthEnforced: runtimeConfig.twilioAuthEnforced,
      twiml,
    };
  });

  // Twilio Voice Webhook -> <ConversationRelay> TwiML
  const handleTwilioVoiceWebhook = async (
    req: {
      url: string;
      headers: Record<string, string | string[] | undefined>;
      body: unknown;
      method: string;
    },
    reply: {
      code: (status: number) => { type: (t: string) => { send: (body: string) => unknown } };
      type: (t: string) => { send: (body: string) => unknown };
    },
  ) => {
    const httpBase = resolvePublicHttpBaseUrl(config, req.headers);

    if (config.twilioAuthToken && req.method === 'POST') {
      const signatureHeader =
        typeof req.headers['x-twilio-signature'] === 'string'
          ? req.headers['x-twilio-signature']
          : undefined;
      const formParams =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, string | undefined>) : {};
      const fullUrl = `${httpBase}${req.url}`;
      const valid = verifyTwilioSignature({
        authToken: config.twilioAuthToken,
        signatureHeader,
        url: fullUrl,
        formParams,
      });
      if (!valid) {
        return reply
          .code(403)
          .type('text/plain; charset=utf-8')
          .send('Invalid X-Twilio-Signature');
      }
    }

    const wsUrl = httpToWsUrl(httpBase, '/ws/voice');
    const welcomeGreeting = buildWelcomeGreeting(engine.getIncidents());
    const xml = buildConversationRelayTwiml({ wsUrl, welcomeGreeting, config });

    return reply.type('text/xml; charset=utf-8').send(xml);
  };

  app.post('/twilio/voice', handleTwilioVoiceWebhook);
  app.get('/twilio/voice', handleTwilioVoiceWebhook);

  // Twilio <ConversationRelay> WebSocket Endpoint
  app.get('/ws/voice', { websocket: true }, (socket) => {
    new VoiceSessionHandler({
      socket,
      engine,
      hub,
      config,
    });
  });

  // Companion War-Room Live Telemetry WebSocket Endpoint
  app.get('/ws/dashboard', { websocket: true }, (socket) => {
    hub.addClient(socket);
  });

  // Serve built React War-Room frontend when present
  const webDistCandidates = [
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(__dirname, '../../../web/dist'),
  ];
  const webDistDir = webDistCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
  if (webDistDir) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api/') ||
        req.url.startsWith('/twilio/') ||
        req.url.startsWith('/ws/')
      ) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      return reply.sendFile('index.html');
    });
  }

  // Periodic realistic telemetry tick loop (disabled if interval <= 0)
  let telemetryTimer: ReturnType<typeof setInterval> | null = null;
  if (config.telemetryIntervalMs > 0) {
    telemetryTimer = setInterval(() => {
      engine.tickTelemetry();
    }, config.telemetryIntervalMs);
    telemetryTimer.unref();
  }

  const stopTelemetry = () => {
    if (telemetryTimer) {
      clearInterval(telemetryTimer);
      telemetryTimer = null;
    }
  };

  app.addHook('onClose', async () => {
    stopTelemetry();
  });

  return { app, config, engine, hub, stopTelemetry };
}
