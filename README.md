# OpsLine — Real-Time Voice Incident Commander

**Live NOC War-Room & Call Simulator:** [https://opsline.kamilsolutions.live](https://opsline.kamilsolutions.live) · **Repository:** [https://github.com/chuyyakamil/opsline-voice-ai](https://github.com/chuyyakamil/opsline-voice-ai)

> Built for the **[Twilio Voice AI Hackathon](https://twilio.devpost.com/)** (Track 1: The Voice AI Agent) using **Twilio `<ConversationRelay>`**, streaming WebSocket barge-in cancellation, deterministic SRE incident tools, and 2-step DTMF keypad safety gates.

OpsLine turns an on-call engineer's phone call into a hands-free production war-room. Dial a US Twilio `<ConversationRelay>` number (or launch the built-in real-protocol simulator right in the dashboard), ask what's on fire, interrupt OpsLine mid-sentence to pivot to database latency, inspect deploy diffs, and confirm destructive rollbacks with a hardware **DTMF `[1]`** press while watching live 5xx error sparklines drop to baseline on the companion war-room dashboard.

---

## Architecture

```
Caller Phone (PSTN) ──► Twilio Voice Webhook (POST /twilio/voice)
                              │  returns <Connect><ConversationRelay url="wss://.../ws/voice"
                              │          dtmfDetection="true" interruptible="any" />
                              ▼
                     Twilio <ConversationRelay>
                       (Deepgram STT + Google TTS)
                              │  WS /ws/voice (setup, prompt, interrupt, dtmf ⇄ text tokens, end)
                              ▼
              ┌───────────────────────────────────┐
              │    OpsLine Voice Server (Fastify) │
              │  • X-Twilio-Signature HMAC-SHA1   │
              │  • AbortController Barge-In Cut   │
              │  • Plug-and-Play LLM / Smart Demo │
              │  • 7 Deterministic SRE Tools      │
              │  • 2-Step DTMF Rollback Gate      │
              └───────────────┬───────────────────┘
                              │  WS /ws/dashboard (live snapshot + incremental deltas)
                              ▼
              ┌───────────────────────────────────┐
              │  OpsLine NOC War-Room Dashboard   │
              │  • Live 5xx Telemetry Sparklines  │
              │  • Streaming Transcript + TTFT ms │
              │  • Tool Execution Timeline        │
              │  • Browser <ConversationRelay>    │
              │    Simulator + DTMF Keypad        │
              └───────────────────────────────────┘
```

### Key Technical Highlights
- **Real Twilio `<ConversationRelay>` Wire Protocol (`WS /ws/voice`)**: Handles `setup`, `prompt`, `interrupt` (with `utteranceUntilInterrupt` history synchronization!), `dtmf`, and `error`, streaming `{ type: "text", token, last }` + `{ type: "end" }` frames.
- **True Mid-Sentence Barge-In Cancellation**: Every voice turn owns an `AbortController`. When Twilio fires `interrupt`, in-flight token streaming aborts immediately, conversation context trims to `utteranceUntilInterrupt`, and the dashboard highlights the interruption telemetry.
- **2-Step Safety Gate for Destructive Actions**: `execute_rollback` is hard-blocked (`SAFETY_GATE_REQUIRED`) unless `request_rollback` first arms a pending approval gate and the caller confirms via **DTMF `[1]`** (or explicit spoken confirmation). **DTMF `[0]`** safely aborts without mutating production.
- **Zero-Key Offline Mode + Plug-and-Play LLM**: Works 100% locally out of the box with the deterministic **Smart Demo Voice Agent**, and upgrades seamlessly to any OpenAI-compatible streaming LLM (`LLM_API_KEY` + `LLM_BASE_URL` + `LLM_MODEL` — OpenAI, Groq, Fireworks, Anthropic-compat, or local gateway).

---

## Quick Start (Local War-Room — Zero API Keys Required)

```bash
npm install && npm run build && npm start
```

Open **`http://localhost:3001`** to launch the OpsLine NOC War-Room Dashboard and interactive `<ConversationRelay>` Call Simulator.

For hot-reload development (backend on `:3001` + Vite frontend on `:5173`):

```bash
npm run dev
```

---

## 3-Step Live Twilio `<ConversationRelay>` Phone Setup

Voice + `<ConversationRelay>` on US local or toll-free numbers does **not** require A2P 10DLC registration (SMS-only) or country Regulatory Compliance Bundles.

### Step 1 — Claim Your `$25` Hackathon Credit & Buy a US Voice Number
1. Claim the free **`$25` Twilio hackathon promo code** from the Devpost Resources/FAQ tab and apply it in Twilio Console → Billing to upgrade your account (upgrading removes the trial voice watermark and allows judges to dial in from any phone).
2. Buy a US Voice-capable number in **Twilio Console → Phone Numbers → Buy a Number** (`~$1.15/mo`).

### Step 2 — Expose OpsLine Over HTTPS (`cloudflared` or `ngrok`)
Start OpsLine locally (`npm run build && npm start`), then expose port `3001`:

```bash
# Option A: Cloudflare Tunnel (no account required)
cloudflared tunnel --url http://localhost:3001

# Option B: ngrok
ngrok http 3001
```

Copy the generated `https://...` URL into `.env` (see `.env.example`):

```bash
cp .env.example .env
# Set:
# PUBLIC_BASE_URL=https://<your-tunnel-domain>
# TWILIO_AUTH_TOKEN=<your-twilio-auth-token>   # enables X-Twilio-Signature verification
# LLM_API_KEY=<optional-openai-compat-key>     # optional; omit to use built-in Smart Demo Agent
```

Restart OpsLine (`npm start`).

### Step 3 — Point Your Twilio Number to `/twilio/voice` & Dial In
1. Go to **Twilio Console → Phone Numbers → Manage → Active Numbers → [Your Number] → Voice Configuration**.
2. Under **A call comes in**, choose **Webhook**, enter:
   `https://<your-tunnel-domain>/twilio/voice` (`HTTP POST`)
3. Save and dial your Twilio number! Watch the live call, streaming transcript, barge-in interruptions, DTMF `[1]` rollback confirmation, and plummeting 5xx error sparklines update in real time on your OpsLine dashboard.

---

## Verification & Tests

```bash
npm run typecheck   # Strict TypeScript check across shared, server, and web
npm test            # Unit + live WebSocket ConversationRelay integration suite
npm run build       # Production build (shared + Vite web bundle + server dist)
```

## License

[MIT](./LICENSE)
