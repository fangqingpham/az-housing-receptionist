# A-Z Housing Solutions — AI Phone Receptionist (MVP)

An **inbound** AI phone receptionist for A-Z Housing Solutions (Toronto / GTA). It answers
the phone, handles a small set of approved questions, collects caller information, saves
the lead to a Google Sheet, notifies the owner (SMS and/or email), logs token usage, and
ends the call politely — all within a strict time cap.

**Stack:** Node.js · Express · WebSocket (`ws`) · Twilio Voice + Media Streams · **OpenAI
Realtime API** (`gpt-realtime-mini`) with a modular provider layer (Azure-ready) · Google
Sheets API · Twilio SMS / SMTP.

> Inbound only — **no outbound calling**. The assistant does not give legal advice, does not
> guarantee tenant approval / payment / rent collection / eviction / LTB outcomes, does not
> make final screening decisions, does not answer discrimination-sensitive questions, and does
> not collect sensitive tenant documents over the phone. No conversation memory is kept between
> calls.

---

## Realtime provider is modular

The realtime backend is selected with one variable:

```
PROVIDER=openai   # default — used now (direct OpenAI Realtime API)
PROVIDER=azure    # later — if/when Azure realtime regions are available again
```

Both providers speak the **identical GA realtime protocol**, so all conversation logic is
shared. Only the connection differs (handled in `src/realtimeProvider.js`):

| Provider | URL | Auth | Vars |
|----------|-----|------|------|
| `openai` | `wss://api.openai.com/v1/realtime?model=…` | `Authorization: Bearer` | `OPENAI_API_KEY`, `OPENAI_REALTIME_MODEL` |
| `azure`  | `wss://<resource>/openai/v1/realtime?model=…` | `api-key` | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT_NAME` |

Switching is config-only — no code changes. Model is **`gpt-realtime-mini`** by default.

---

## How it works

```
Caller ──▶ Twilio number
              │  (POST /twilio/voice/incoming → TwiML)
              ▼
        <Connect><Stream wss://…/twilio/media-stream>
              │  G.711 μ-law audio, both directions
              ▼
   This server  ◀──────────────▶  Realtime provider (gpt-realtime-mini)
        │  save_lead tool                 audio in / audio out
        ├──▶ Google Sheets (append lead)
        ├──▶ Owner notification (SMS + email)
        └──▶ Token usage logged at end of call
```

Twilio Media Streams and the Realtime API both speak **G.711 μ-law @ 8 kHz** (`audio/pcmu`),
so audio passes through with no transcoding. The model runs the whole conversation from
`src/receptionistPrompt.js`; the server bridges audio, runs the tools, enforces the time cap,
and logs usage.

---

## Files

| File | Purpose |
|------|---------|
| `src/server.js` | Express HTTP server + WebSocket bridge + endpoints + usage logging |
| `src/realtimeProvider.js` | **Modular** connection builder (openai / azure) |
| `src/realtimeSession.js` | Provider-agnostic GA realtime session + token accounting |
| `src/twilio.js` | TwiML, signature validation, end-call, SMS |
| `src/googleSheets.js` | Append leads to a Google Sheet |
| `src/notify.js` | Notify owner by SMS and/or email |
| `src/receptionistPrompt.js` | Greeting, instructions, guardrails, tool schemas |
| `src/config.js` | Environment loading + validation + provider selection |
| `.env.example` | All environment variables |

### Endpoints
- `GET  /health` — health check (also reports the active provider)
- `POST /twilio/voice/incoming` — Twilio voice webhook (returns TwiML)
- `WS   /twilio/media-stream` — Twilio Media Streams audio socket
- `POST /lead/save` — manually save a lead (testing)
- `POST /notify-owner` — manually notify the owner (testing)

---

## 1. Install

Requires **Node.js 18+**.

```bash
npm install
```

## 2. Set environment variables

```bash
cp .env.example .env   # then edit .env
```

Key variables (full list/comments in `.env.example`):

- **Provider:** `PROVIDER=openai`
- **OpenAI:** `OPENAI_API_KEY`, `OPENAI_REALTIME_MODEL=gpt-realtime-mini`
- **Twilio:** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`
- **Owner:** `OWNER_NOTIFICATION_PHONE` and/or `OWNER_NOTIFICATION_EMAIL`
- **Email (optional):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`,
  `SMTP_FROM`. If omitted, the owner is notified by SMS only.
- **Google Sheets:** `GOOGLE_SHEETS_SPREADSHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_JSON`
- **Public URL:** `PUBLIC_BASE_URL` — the public HTTPS URL of this server; the `wss://`
  media-stream URL is derived from it automatically.
- **Audit logging:** `AUDIT_VERBOSE_TRANSCRIPTS=false` by default. Minimal masked tool,
  validation, outcome, and call-end audit logs are always written.

### Google service account setup
1. In Google Cloud Console, create a **service account** and a **JSON key**.
2. Enable the **Google Sheets API** for the project.
3. Copy the spreadsheet ID from its URL
   (`https://docs.google.com/spreadsheets/d/<THIS_PART>/edit`) into `GOOGLE_SHEETS_SPREADSHEET_ID`.
4. **Share the spreadsheet** with the service-account email (`client_email` in the JSON) as
   **Editor**.
5. Put the credentials in `GOOGLE_SERVICE_ACCOUNT_JSON` — full JSON on one line, or base64 of
   the JSON file (`base64 -w0 service-account.json`), which is easier for hosting panels.

The `Leads` tab + header row are created automatically on first write.

## 3. Run locally

```bash
npm start
# → Realtime provider: openai
# → A-Z Housing receptionist listening on port 8080
curl http://localhost:8080/health
```

## 4. Expose your local server with ngrok (for Twilio testing)

```bash
ngrok http 8080
```

Put the HTTPS forwarding URL into `.env` and restart:

```
PUBLIC_BASE_URL=https://abc123.ngrok-free.app
```

Confirm `/health` shows `wss://abc123.ngrok-free.app/twilio/media-stream`.
Keep `VALIDATE_TWILIO_SIGNATURE=false` while testing with ngrok.

## 5. Configure the Twilio webhook

1. Buy/select a **Voice-capable** Twilio number.
2. Number → **Voice Configuration** → *A call comes in* → **Webhook**, **HTTP POST**:
   ```
   https://<your-public-url>/twilio/voice/incoming
   ```
3. Save. (CLI alternative: `twilio phone-numbers:update <SID> --voice-url=https://<your-public-url>/twilio/voice/incoming`)

## 6. Test one call

Call your Twilio number. You should hear:

> "Thank you for calling A-Z Housing Solutions. I can take your information and have a member
> of our team call you back."

Say your name, confirm the captured name, confirm the Twilio caller ID callback number
or provide a different number, and briefly state your reason for calling. If you ask
"What services do you have?", it gives the short service list and asks which one you are
calling about. It saves the callback lead only after a genuine purpose is confirmed,
thanks you, and hangs up. Normal calls should finish in 30-75 seconds; the 3-minute cap
remains as a fallback.

**Test the pieces without a call:**
```bash
curl -X POST http://localhost:8080/lead/save \
  -H "Content-Type: application/json" \
  -d '{"name":"Test Caller","name_verified":true,"name_original_transcript":"Test Caller","callback_phone":"+14165550123","original_caller_id":"+14165550123","purpose_category":"tenant_placement","purpose_original_words":"I need tenant screening.","purpose_summary":"Caller needs tenant screening.","purpose_confirmed":true}'

curl -X POST http://localhost:8080/notify-owner \
  -H "Content-Type: application/json" \
  -d '{"name":"Test Caller","name_verified":true,"name_original_transcript":"Test Caller","callback_phone":"+14165550123","purpose_category":"tenant_placement","purpose_original_words":"I need tenant screening.","purpose_summary":"Caller needs tenant screening.","purpose_confirmed":true}'
```

## 7. Check saved leads in Google Sheets

Open the spreadsheet from `GOOGLE_SHEETS_SPREADSHEET_ID`. Each call adds a row to the
**Leads** tab: timestamp, name, name verified, original name transcription, name spelling,
callback phone, original caller ID, purpose category, caller's original purpose words,
purpose summary, notes / voluntary details, emergency flag, call SID.

Existing sheets are migrated safely: the app reads the current header row and appends any
missing new columns to the end instead of overwriting existing column positions.

## 8. Deploy to Railway

1. Push this repo to GitHub.
2. Railway → **New Project → Deploy from GitHub repo**.
3. Railway runs `npm install` then `npm start`.
4. **Variables:** add everything from `.env` (Railway sets `PORT` itself). For
   `GOOGLE_SERVICE_ACCOUNT_JSON`, base64 is easiest here.
5. **Settings → Networking:** generate a public domain; set `PUBLIC_BASE_URL` to it; redeploy.
6. Point the Twilio webhook at `https://<railway-domain>/twilio/voice/incoming`.
7. Set `VALIDATE_TWILIO_SIGNATURE=true` for production.

Any host with long-lived WebSocket support works (Render, Fly.io, etc.).

---

## Audit and token usage logging

Every call writes production-safe structured `AUDIT` log entries keyed by Call SID for
stream start, tool calls, tool validation, final lead outcome, and call end. Phone numbers
are masked and secrets are redacted. To troubleshoot a specific call in Railway logs,
search for the Call SID, for example:

```bash
railway logs | findstr CAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Set `AUDIT_VERBOSE_TRANSCRIPTS=true` to include masked caller and assistant transcript
turns in the same audit stream. Leave it false for normal production operation.

After **every call** the server logs one structured line, e.g.:

```
[2026-06-18T01:25:58.000Z] call usage {
  callSid: 'CA…', reason: 'playback complete', provider: 'openai',
  model: 'gpt-realtime-mini', duration_sec: 96, lead_saved: true, responses: 7,
  total_tokens: 5123, input_tokens: 3110, output_tokens: 2013,
  input_audio_tokens: 2680, output_audio_tokens: 1740, input_cached_tokens: 0
}
```

Token totals come straight from each `response.done` event's `usage` object, accumulated per
call. Audio vs text token breakdown is included so you can estimate cost. Set `DEBUG_LOG=true`
to also see per-event types and transcripts (secrets are never logged).

## Cost & safety controls (built in)

- **3-minute hard cap** (`MAX_CALL_SECONDS`); a wrap-up nudge fires ~25s before, and the call
  is force-ended via the Twilio REST API at the cap.
- **Short replies** — instructions + `REALTIME_MAX_RESPONSE_TOKENS` keep turns brief.
- **Ends after the lead is saved** — invalid `save_lead` attempts reprompt; valid `save_lead`
  → thank-you line → `end_call`.
- **Inbound only** — no outbound calling anywhere.
- **No recording storage / no cross-call memory** — audio is streamed, not saved; each call is
  an isolated session.
- **Callback only** — the receptionist does not quote pricing, qualify callers, or start
  tenant, landlord, buyer, seller, rental, or landing-arrangement applications.
- **Legal / sensitive topics** redirected to a callback + optional referral, never answered.
- **Secrets** are never written to logs.

## Acceptance test checklist

| # | Test | Where handled |
|---|------|---------------|
| 1 | Caller hears the AI greeting | `<Connect><Stream>` → model opens with greeting |
| 2 | Short callback-intake greeting | `GREETING` |
| 3 | Caller ID callback confirmation | Twilio `From` custom parameter + caller-ID system note |
| 4 | Different / blocked callback number | `save_lead.callback_phone` |
| 5 | Refuses legal advice, offers callback | `LEGAL_REDIRECT` guardrail |
| 6 | Collects only confirmed/preserved name, callback number, and genuine purpose | `save_lead` required fields + purpose gate |
| 7 | Lead appears in Google Sheet | `googleSheets.appendLead` |
| 8 | Owner receives notification | `notify.notifyOwner` (SMS + email) |
| 9 | Call ends within 3 minutes | `MAX_CALL_SECONDS` hard timer |
| 10 | No API keys exposed | secrets never logged; `.env` git-ignored |
| 11 | Token usage logged per call | `RealtimeSession.getUsage()` → `call usage` log |

## Troubleshooting

- **No audio / call drops immediately:** check `PUBLIC_BASE_URL` is your current public URL and
  `/health` shows the right `mediaStreamUrl`; the host must allow WebSockets.
- **401 from OpenAI on connect:** check `OPENAI_API_KEY`. **404 / model error:** confirm
  `OPENAI_REALTIME_MODEL=gpt-realtime-mini` and that your account has Realtime access.
- **Switching to Azure later:** set `PROVIDER=azure` and fill the three `AZURE_*` vars (model
  must be deployed in a supported region). No code changes.
- **Lead not saved:** confirm the sheet is shared with the service-account email as Editor and
  the Sheets API is enabled.
- **Owner not notified:** SMS needs an SMS-capable Twilio number + `OWNER_NOTIFICATION_PHONE`;
  email needs all `SMTP_*` vars.
- **Webhook 403:** if `VALIDATE_TWILIO_SIGNATURE=true`, `PUBLIC_BASE_URL` must exactly match the
  URL Twilio calls (scheme + host + path).
