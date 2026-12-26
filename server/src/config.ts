export interface OpsLineConfig {
  port: number;
  host: string;
  publicBaseUrl: string;
  twilioAuthToken: string;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  llmTimeoutMs: number;
  approvalTtlMs: number;
  wsPingIntervalMs: number;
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
  const parsedLlmTimeout = Number.parseInt(env.LLM_TIMEOUT_MS ?? '6000', 10);
  const parsedApprovalTtl = Number.parseInt(env.APPROVAL_TTL_MS ?? '90000', 10);
  const parsedWsPing = Number.parseInt(env.WS_PING_INTERVAL_MS ?? '25000', 10);

  return {
    port: Number.isFinite(parsedPort) ? parsedPort : 3001,
    host: env.HOST ?? '0.0.0.0',
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
    twilioAuthToken: env.TWILIO_AUTH_TOKEN ?? '',
    llmBaseUrl: (env.LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
    llmApiKey: env.LLM_API_KEY ?? '',
    llmModel: env.LLM_MODEL ?? 'gpt-4o-mini',
    llmTimeoutMs: Number.isFinite(parsedLlmTimeout) ? parsedLlmTimeout : 6000,
    approvalTtlMs: Number.isFinite(parsedApprovalTtl) ? parsedApprovalTtl : 90000,
    wsPingIntervalMs: Number.isFinite(parsedWsPing) ? parsedWsPing : 25000,
    streamTokenDelayMs: Number.isFinite(parsedDelay) ? parsedDelay : 28,
    telemetryIntervalMs: Number.isFinite(parsedTelemetry) ? parsedTelemetry : 1500,
    twilioVoice: env.TWILIO_VOICE ?? 'en-US-Journey-D',
    twilioTtsProvider: env.TWILIO_TTS_PROVIDER ?? 'Google',
    twilioSttProvider: env.TWILIO_STT_PROVIDER ?? 'Deepgram',
    ...overrides,
  };
}
