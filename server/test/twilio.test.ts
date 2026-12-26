import { describe, expect, it } from 'vitest';
import {
  buildConversationRelayTwiml,
  computeTwilioSignature,
  escapeXmlAttr,
  httpToWsUrl,
  verifyTwilioSignature,
} from '../src/twilio.js';
import { loadConfig } from '../src/config.js';

describe('Twilio ConversationRelay TwiML & Security', () => {
  it('generates valid ConversationRelay TwiML with dtmfDetection and interruptible attributes', () => {
    const config = loadConfig();
    const xml = buildConversationRelayTwiml({
      wsUrl: 'wss://opsline.example.com/ws/voice',
      welcomeGreeting: 'OpsLine online & ready for "SEV-1" triage.',
      config,
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<Response>');
    expect(xml).toContain('<Connect>');
    expect(xml).toContain('<ConversationRelay');
    expect(xml).toContain('url="wss://opsline.example.com/ws/voice"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('interruptible="any"');
    expect(xml).toContain('welcomeGreetingInterruptible="true"');
    expect(xml).toContain('hints="OpsLine, checkout API, Postgres');
    expect(xml).toContain('welcomeGreeting="OpsLine online &amp; ready for &quot;SEV-1&quot; triage."');
    expect(xml).toContain('</Connect>');
    expect(xml).toContain('</Response>');
  });

  it('escapes XML special characters safely', () => {
    expect(escapeXmlAttr(`a & b <c> "d" 'e'`)).toBe('a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;');
  });

  it('converts HTTP/HTTPS public base URLs to WebSocket URLs properly', () => {
    expect(httpToWsUrl('https://demo.trycloudflare.com', '/ws/voice')).toBe(
      'wss://demo.trycloudflare.com/ws/voice',
    );
    expect(httpToWsUrl('http://demo.ngrok-free.app', '/ws/voice')).toBe(
      'wss://demo.ngrok-free.app/ws/voice',
    );
    expect(httpToWsUrl('http://localhost:3001', '/ws/voice')).toBe(
      'ws://localhost:3001/ws/voice',
    );
  });

  it('verifies X-Twilio-Signature HMAC-SHA1 accurately', () => {
    const authToken = 'test_twilio_auth_token_12345';
    const url = 'https://opsline.example.com/twilio/voice';
    const formParams = {
      CallSid: 'CA1234567890abcdef',
      From: '+14155550100',
      To: '+18005550199',
      AccountSid: 'AC9999999999',
    };

    const validSig = computeTwilioSignature(authToken, url, formParams);

    expect(
      verifyTwilioSignature({
        authToken,
        signatureHeader: validSig,
        url,
        formParams,
      }),
    ).toBe(true);

    // Tampered form param fails
    expect(
      verifyTwilioSignature({
        authToken,
        signatureHeader: validSig,
        url,
        formParams: { ...formParams, From: '+19999999999' },
      }),
    ).toBe(false);

    // Missing header fails when authToken is configured
    expect(
      verifyTwilioSignature({
        authToken,
        signatureHeader: undefined,
        url,
        formParams,
      }),
    ).toBe(false);

    // Unconfigured authToken stays open for local dev
    expect(
      verifyTwilioSignature({
        authToken: '',
        signatureHeader: undefined,
        url,
        formParams,
      }),
    ).toBe(true);
  });
});
