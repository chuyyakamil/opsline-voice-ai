export interface OpsLineConfig {
  port: number;
  host: string;
  publicBaseUrl: string;
  twilioAuthToken: string;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  streamTokenDelayMs: number;
  telemetryIntervalMs: number;
  twilioVoice: string;
  twilioTtsProvider: string;
  twilioSttProvider: string;
}

export function loadConfig(overrides: Partial<OpsLineConfig> = {}): OpsLineConfig {
  const env = process.env;
  const parsedPort = Number.parseInt(env.PORT ?? '3001', 10);
  const parsedDelay = Number.parseInt(env.STREAM_TOKEN_DELAY_MS ?? '28', 10);
  const parsedTelemetry = Number.parseInt(env.TELEMETRY_INTERVAL_MS ?? '1500', 10);

  return {
    port: Number.isFinite(parsedPort) ? parsedPort : 3001,
    host: env.HOST ?? '0.0.0.0',
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
    twilioAuthToken: env.TWILIO_AUTH_TOKEN ?? '',
    llmBaseUrl: (env.LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
    llmApiKey: env.LLM_API_KEY ?? '',
    llmModel: env.LLM_MODEL ?? 'gpt-4o-mini',
    streamTokenDelayMs: Number.isFinite(parsedDelay) ? parsedDelay : 28,
    telemetryIntervalMs: Number.isFinite(parsedTelemetry) ? parsedTelemetry : 1500,
    twilioVoice: env.TWILIO_VOICE ?? 'en-US-Journey-D',
    twilioTtsProvider: env.TWILIO_TTS_PROVIDER ?? 'Google',
    twilioSttProvider: env.TWILIO_STT_PROVIDER ?? 'Deepgram',
    ...overrides,
  };
}
