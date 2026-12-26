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
import type { IncidentEngine } from './incidentEngine.js';
import type { DashboardHub } from './dashboardHub.js';
import { SessionRegistry } from './sessionRegistry.js';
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
  sessions: SessionRegistry;
  stopTelemetry: () => void;
}

interface SessionQuery {
  Querystring: { session?: string | string[] };
}

const SESSIONS_FULL = 'All demo sessions are in use, try again shortly';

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

  const sessions = new SessionRegistry(runtimeConfig, {
    approvalTtlMs: config.approvalTtlMs,
  });
  // Twilio calls carry no session, so they always land in the default one
  const { engine, hub } = sessions.defaultSession;

  const app = Fastify({
    logger: false,
  });

  await app.register(cors, { origin: true });
  await app.register(formbody);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  // Health and state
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
      dashboardClients: sessions.all().reduce((n, s) => n + s.hub.getClientCount(), 0),
      sessions: sessions.size,
      activeCallStatus: hub.getActiveCall()?.status ?? 'idle',
    };
  });

  app.get<SessionQuery>('/api/state', async (req, reply) => {
    const session = sessions.acquire(req.query.session);
    if (!session) return reply.code(503).send({ error: SESSIONS_FULL });
    return session.hub.getSnapshot();
  });

  app.post<SessionQuery>('/api/incidents/reset', async (req, reply) => {
    const session = sessions.acquire(req.query.session);
    if (!session) return reply.code(503).send({ error: SESSIONS_FULL });
    session.engine.reset();
    session.hub.resetSessionTranscript();
    return { ok: true, snapshot: session.hub.getSnapshot() };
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

    if (config.twilioAuthToken) {
      const signatureHeader =
        typeof req.headers['x-twilio-signature'] === 'string'
          ? req.headers['x-twilio-signature']
          : undefined;
      const formParams =
        req.method === 'POST' && req.body && typeof req.body === 'object'
          ? (req.body as Record<string, string | undefined>)
          : {};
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
  app.get<SessionQuery>('/ws/voice', { websocket: true }, (socket, req) => {
    const session = sessions.acquire(req.query.session);
    if (!session) {
      socket.close(1013, SESSIONS_FULL);
      return;
    }
    sessions.attach(session, socket);
    new VoiceSessionHandler({
      socket,
      engine: session.engine,
      hub: session.hub,
      config,
    });
  });

  // Dashboard event stream
  app.get<SessionQuery>('/ws/dashboard', { websocket: true }, (socket, req) => {
    const session = sessions.acquire(req.query.session);
    if (!session) {
      socket.close(1013, SESSIONS_FULL);
      return;
    }
    sessions.attach(session, socket);
    session.hub.addClient(socket);
  });

  // Serve the built web app when present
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

  // Simulated telemetry tick (disabled if interval <= 0)
  let telemetryTimer: ReturnType<typeof setInterval> | null = null;
  if (config.telemetryIntervalMs > 0) {
    telemetryTimer = setInterval(() => {
      for (const session of sessions.all()) session.engine.tickTelemetry();
    }, config.telemetryIntervalMs);
    telemetryTimer.unref();
  }

  const sweepTimer = setInterval(() => sessions.sweep(), 60_000);
  sweepTimer.unref();

  const stopTelemetry = () => {
    if (telemetryTimer) {
      clearInterval(telemetryTimer);
      telemetryTimer = null;
    }
  };

  app.addHook('onClose', async () => {
    stopTelemetry();
    clearInterval(sweepTimer);
  });

  return { app, config, engine, hub, sessions, stopTelemetry };
}
