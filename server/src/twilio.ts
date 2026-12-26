import crypto from 'node:crypto';
import type { Incident } from '@opsline/shared';
import type { OpsLineConfig } from './config.js';

export function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function resolvePublicHttpBaseUrl(
  config: OpsLineConfig,
  headers: Record<string, string | string[] | undefined>,
): string {
  if (config.publicBaseUrl) {
    return config.publicBaseUrl;
  }
  const forwardedProto = firstHeader(headers['x-forwarded-proto']);
  const forwardedHost = firstHeader(headers['x-forwarded-host']);
  const host = forwardedHost ?? firstHeader(headers['host']) ?? `localhost:${config.port}`;
  const proto = forwardedProto ?? (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export function httpToWsUrl(httpBaseUrl: string, wsPath: string): string {
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  if (httpBaseUrl.startsWith('https://')) {
    return `wss://${httpBaseUrl.slice('https://'.length)}${normalizedPath}`;
  }
  if (httpBaseUrl.startsWith('http://')) {
    // Twilio ConversationRelay requires wss:// in production; keep ws:// only for localhost
    const rest = httpBaseUrl.slice('http://'.length);
    const isLocal = rest.startsWith('localhost') || rest.startsWith('127.0.0.1');
    return `${isLocal ? 'ws' : 'wss'}://${rest}${normalizedPath}`;
  }
  return `wss://${httpBaseUrl}${normalizedPath}`;
}

export function buildWelcomeGreeting(incidents: Incident[]): string {
  const active = incidents.filter((inc) => inc.status !== 'mitigated');
  const sev1 = active.find((inc) => inc.severity === 'SEV-1') ?? active[0];
  if (!sev1) {
    return 'OpsLine is online. No open incidents. Ask for a status check anytime.';
  }
  const errPct = sev1.metrics.errorRatePct.toFixed(1);
  return `OpsLine is online. Active ${sev1.severity} on ${sev1.service.replaceAll('-', ' ')} at ${errPct} percent errors. Say status, inspect logs, or ask for a deploy diff.`;
}

const SRE_STT_HINTS =
  'OpsLine, checkout API, Postgres, PgBouncer, Redis, rollback, deploy diff, SEV-1, SEV-2, p99, latency';

export function buildConversationRelayTwiml(params: {
  wsUrl: string;
  welcomeGreeting: string;
  config: OpsLineConfig;
}): string {
  const { wsUrl, welcomeGreeting, config } = params;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect>',
    `    <ConversationRelay url="${escapeXmlAttr(wsUrl)}" welcomeGreeting="${escapeXmlAttr(welcomeGreeting)}" welcomeGreetingInterruptible="true" dtmfDetection="true" interruptible="any" interruptSensitivity="high" speechTimeout="auto" hints="${escapeXmlAttr(SRE_STT_HINTS)}" voice="${escapeXmlAttr(config.twilioVoice)}" ttsProvider="${escapeXmlAttr(config.twilioTtsProvider)}" transcriptionProvider="${escapeXmlAttr(config.twilioSttProvider)}" />`,
    '  </Connect>',
    '</Response>',
  ].join('\n');
}

/**
 * Computes Twilio's HMAC-SHA1 request signature:
 * HMAC-SHA1(authToken, fullUrl + sorted(formParams).map(k => k + v).join('')) base64.
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  formParams: Record<string, string | undefined>,
): string {
  const keys = Object.keys(formParams).sort();
  let data = url;
  for (const key of keys) {
    const val = formParams[key];
    if (val !== undefined) {
      data += key + val;
    }
  }
  return crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function verifyTwilioSignature(params: {
  authToken: string;
  signatureHeader: string | undefined;
  url: string;
  formParams: Record<string, string | undefined>;
}): boolean {
  const { authToken, signatureHeader, url, formParams } = params;
  if (!authToken) return true;
  if (!signatureHeader) return false;

  const expected = computeTwilioSignature(authToken, url, formParams);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function firstHeader(header: string | string[] | undefined): string | undefined {
  if (!header) return undefined;
  if (Array.isArray(header)) return header[0];
  return header.split(',')[0]?.trim();
}
