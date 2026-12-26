# OpsLine

OpsLine lets an on-call engineer work an incident over a phone call. It answers through Twilio `<ConversationRelay>`, reads logs and deploy diffs, and stages rollbacks that only run after the caller confirms. A web console shows the same call live: incidents, transcript, tool calls and the rollback gate.

Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/), Track 1.

The three incidents, their logs, deploys and metrics are simulated. A rollback changes in-memory demo state and does not touch a real cluster. Pages and status posts are recorded in the console and sent nowhere.

## Run it

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3001`. No API key or phone is needed. In the call simulator:

1. **Ask what is failing** starts a call and lists the open incidents.
2. **Interrupt a reply** asks for checkout logs, then cuts in mid-sentence with a database question.
3. **Request a rollback** arms the gate for `checkout-api`. Press **1 Confirm** or **0 Abort**.

The simulator opens the same `/ws/voice` WebSocket as Twilio and sends the same message types. The "Protocol frames" section shows the raw JSON.

Each browser tab gets its own session, passed as `?session=<id>` to both WebSockets, `/api/state` and the reset endpoint. Incidents, transcript, tool calls and the rollback gate are separate per session. The server keeps at most 64 sessions in memory and drops disconnected ones after 30 minutes idle.

For development, `npm run dev` starts the server on `:3001` and Vite on `:5173`.

## How a call works

```
Phone -> Twilio number -> POST /twilio/voice   returns TwiML with <ConversationRelay>
                              |
        Twilio (speech to text, text to speech)
                              |
                         WS /ws/voice          setup, prompt, interrupt, dtmf in
                              |                text tokens, end out
                        OpsLine server         agent, tools, rollback gate
                              |
                         WS /ws/dashboard      snapshot, then incremental events
                              |
                         Web console
```

**Interruptions.** Every reply has its own `AbortController`. When Twilio sends `interrupt`, the server aborts the token stream (and the LLM request, if one is open), then trims the conversation history to `utteranceUntilInterrupt`, so the agent knows what the caller actually heard.

**Rollback gate.** `request_rollback` creates a pending approval and changes nothing else. `execute_rollback` returns `SAFETY_GATE_REQUIRED` unless an approval is pending. The caller approves with key `1` or by saying "confirm rollback", and cancels with key `0` or by saying "abort". In LLM mode the server checks the caller's own words before it runs `execute_rollback`, so the model cannot approve a rollback itself.

**Agent.** Without `LLM_API_KEY`, a local rule-based agent called Smart Demo matches phrases to tools and replies from templates. With a key, replies stream from any OpenAI-compatible `/chat/completions` endpoint that supports tool calls. If that request fails, the turn falls back to Smart Demo.

### Tools

| Tool | What it does |
| --- | --- |
| `list_active_incidents` | Lists incidents with severity, version, error rate and p99 |
| `inspect_logs` | Returns the top log lines and current metrics |
| `check_deploy_diff` | Returns the last deploy: commit, summary and diff |
| `request_rollback` | Arms the rollback gate |
| `execute_rollback` | Rolls back once the caller has approved |
| `abort_rollback` | Cancels a pending rollback without mutating state |
| `page_secondary_oncall` | Records a page to the secondary on-call |
| `post_status_update` | Records an internal or external status post |

## Connect a Twilio number

You need a US number with Voice. ConversationRelay does not use SMS, so A2P 10DLC registration does not apply.

1. Expose the server over HTTPS:

   ```bash
   cloudflared tunnel --url http://localhost:3001
   # or: ngrok http 3001
   ```

2. Copy `.env.example` to `.env`, set these, and restart:

   ```bash
   PUBLIC_BASE_URL=https://<your-tunnel-domain>
   TWILIO_AUTH_TOKEN=<your-auth-token>
   ```

3. In the Twilio console, open your number's voice configuration and set "A call comes in" to `https://<your-tunnel-domain>/twilio/voice`, method POST.

4. Open `/?session=default` to watch phone calls. Twilio connects without a session ID, so its calls use the shared `default` session.

With `TWILIO_AUTH_TOKEN` set, the server rejects webhook requests without a valid `X-Twilio-Signature` on both `POST` and `GET /twilio/voice`. The WebSockets and the reset endpoint have no authentication, and anyone can open the `default` session, so treat a public deployment as a demo.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT`, `HOST` | `3001`, `0.0.0.0` | Listen address |
| `PUBLIC_BASE_URL` | request host | Base for the `wss://` URL in the TwiML |
| `TWILIO_AUTH_TOKEN` | unset | Turns on webhook signature checks |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | unset, OpenAI, `gpt-4o-mini` | LLM mode |
| `LLM_TIMEOUT_MS` | `6000` | Per-request timeout before Smart Demo fallback |
| `APPROVAL_TTL_MS` | `90000` | Rollback approval gate expiration TTL |
| `WS_PING_INTERVAL_MS` | `25000` | Voice WebSocket keepalive ping interval |
| `STREAM_TOKEN_DELAY_MS` | `28` | Delay between Smart Demo chunks |
| `TWILIO_VOICE`, `TWILIO_TTS_PROVIDER`, `TWILIO_STT_PROVIDER` | `en-US-Journey-D`, `Google`, `Deepgram` | Speech settings in the TwiML |

## Checks

```bash
npm run build       # shared types, web bundle, server; run this first
npm run typecheck
npm test            # 27 tests
```

The integration tests start the server and drive `/ws/voice` over a real WebSocket: a full call through DTMF confirm, a mid-reply interrupt, a DTMF abort, split prompts and two isolated sessions. The LLM gate test uses a stubbed model response.

## License

[MIT](./LICENSE)
