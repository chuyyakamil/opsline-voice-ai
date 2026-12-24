import fs from 'node:fs';
import path from 'node:path';
import { createOpsLineServer } from './app.js';

function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
  ];
  const envPath = candidates.find((p) => fs.existsSync(p));
  if (!envPath) return;

  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const { app, config } = await createOpsLineServer();

  const shutdown = async (signal: string) => {
    console.log(`\n[opsline] Received ${signal}, shutting down cleanly...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  const mode = config.llmApiKey ? `OpenAI-compat (${config.llmModel})` : 'Zero-Key Smart Demo Agent';
  const auth = config.twilioAuthToken ? 'ENFORCED' : 'open (dev mode)';
  console.log(`[opsline] Voice Incident Commander listening on http://${config.host}:${config.port}`);
  console.log(`[opsline] Twilio TwiML Webhook : POST /twilio/voice (signature: ${auth})`);
  console.log(`[opsline] ConversationRelay WS : WS   /ws/voice`);
  console.log(`[opsline] War-Room Dashboard WS: WS   /ws/dashboard`);
  console.log(`[opsline] Voice Engine Mode    : ${mode}`);
}

void main();
