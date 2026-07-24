# Deploy Guide — A-Z Housing AI Receptionist

GitHub → Railway → Twilio, start to finish. Includes fixes for the two issues that
came up on the first push (private-email block + flattened file layout).

---

## 0. One-time prerequisites
- A GitHub account (you have one: `fangqingpham`).
- A Railway account (sign in with GitHub).
- A Twilio account with a **Voice-capable** phone number.
- An OpenAI API key with **Realtime API** access.
- A Google Cloud **service account** JSON with the **Sheets API** enabled, and the leads
  spreadsheet **shared with the service-account email as Editor**.

---

## 1. Fix the repo layout (do this once, locally)

The app expects the source files inside a `src/` folder — `package.json` runs
`node src/server.js`, and the `require('./config')` calls assume the files sit together
in `src/`. If your `git status` shows `config.js`, `server.js`, etc. at the repo root,
move them in:

```bash
mkdir src
git mv config.js googleSheets.js notify.js realtimeProvider.js realtimeSession.js receptionistPrompt.js server.js twilio.js src/
```

Leave `package.json`, `README.md`, `DEPLOY.md`, `.env.example`, and `.gitignore` at the
**root**. Final layout:

```
az-housing-receptionist/
├─ package.json
├─ README.md
├─ DEPLOY.md
├─ .env.example
├─ .gitignore
└─ src/
   ├─ server.js
   ├─ config.js
   ├─ realtimeProvider.js
   ├─ realtimeSession.js
   ├─ receptionistPrompt.js
   ├─ twilio.js
   ├─ googleSheets.js
   └─ notify.js
```

> If you already pushed a flat layout, just run the `git mv` above, then commit and push
> (`git commit -m "Move source files into src/"`).

---

## 2. Fix the GitHub private-email block (GH007)

GitHub rejected the push because the commit used your real email. Use GitHub's `noreply`
address instead:

1. Copy your noreply email from https://github.com/settings/emails — it looks like
   `12345678+fangqingpham@users.noreply.github.com`.
2. Set it and rewrite the existing commit so it carries the new email:

```bash
git config user.email "12345678+fangqingpham@users.noreply.github.com"
git commit --amend --reset-author --no-edit
```

(Use `git config --global user.email "..."` if you want all future repos to use it too.)

---

## 3. Confirm secrets are NOT being committed

`.gitignore` already excludes `.env`. Verify before pushing — `.env` must **not** appear:

```bash
git status              # .env should not be listed
git ls-files | findstr .env     # should show only .env.example (PowerShell)
```

If your real `.env` is tracked, untrack it: `git rm --cached .env`.

---

## 4. Push to GitHub

```bash
git add .
git commit -m "Move source files into src/"   # if not already committed in step 1
git push -u origin main
```

If the remote isn't set yet:
```bash
git remote add origin https://github.com/fangqingpham/az-housing-receptionist.git
git branch -M main
git push -u origin main
```

---

## 5. Deploy to Railway

1. Railway → **New Project → Deploy from GitHub repo** → pick `az-housing-receptionist`.
2. Railway auto-detects Node, runs `npm install`, then `npm start`.
3. Open the service → **Variables** → add everything from `.env.example` **except** `PORT`
   (Railway sets `PORT` itself). At minimum:

   | Variable | Value |
   |----------|-------|
   | `PROVIDER` | `openai` |
   | `OPENAI_API_KEY` | your key |
   | `OPENAI_REALTIME_MODEL` | `gpt-realtime-mini` |
   | `TWILIO_ACCOUNT_SID` | from Twilio |
   | `TWILIO_AUTH_TOKEN` | from Twilio |
   | `TWILIO_PHONE_NUMBER` | `+1…` |
   | `OWNER_NOTIFICATION_PHONE` | your mobile `+1…` |
   | `OWNER_NOTIFICATION_EMAIL` | `info@azhouse.ca` |
   | `GOOGLE_SHEETS_SPREADSHEET_ID` | from the sheet URL |
   | `GOOGLE_SERVICE_ACCOUNT_JSON` | **base64** of the JSON file (easiest here) |
   | `AUDIT_VERBOSE_TRANSCRIPTS` | `false` normally; set `true` only for transcript troubleshooting |
   | *(optional email)* `SMTP_HOST` … `SMTP_FROM` | Zoho SMTP |

   To make the base64 service-account value (PowerShell):
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("service-account.json")) | Set-Clipboard
   ```

4. **Settings → Networking → Generate Domain.** Copy the `https://…up.railway.app` URL.
5. Add one more variable: `PUBLIC_BASE_URL=https://<your-railway-domain>` and **redeploy**.
6. Check it: open `https://<your-railway-domain>/health` — you should see
   `{"status":"ok","provider":"openai", ... }` and the correct `mediaStreamUrl`.

---

## 6. Point Twilio at the server

1. Twilio Console → **Phone Numbers → Manage → Active numbers** → your number.
2. **Voice Configuration → A call comes in** → **Webhook**, **HTTP POST**:
   ```
   https://<your-railway-domain>/twilio/voice/incoming
   ```
3. **Save.**

CLI alternative:
```bash
twilio phone-numbers:update <PHONE_SID> --voice-url=https://<your-railway-domain>/twilio/voice/incoming
```

---

## 7. Test one call

Call your Twilio number. You should hear the short callback-intake greeting, then a
short callback intake: name, one name confirmation or spelling pass, callback-number
confirmation or callback number, and call purpose. If the caller asks what services are
available, the receptionist gives the short service list and asks which service the caller
is calling about. It saves the callback lead only after a genuine purpose is confirmed,
thanks you, and hangs up. Normal calls should finish in 30-75 seconds; the 3-minute cap
remains as a fallback.

Then verify the three outputs:
- **Lead:** a new row in the **Leads** tab of your Google Sheet.
- **Notification:** SMS to `OWNER_NOTIFICATION_PHONE` (and email if SMTP is set).
- **Usage/audit:** a `call usage` line and `AUDIT` entries in Railway logs. Search by
  Call SID, for example: `railway logs | findstr CAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`.

Test the pieces without calling (replace the domain):
```bash
curl -X POST https://<your-railway-domain>/lead/save \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Test Caller\",\"name_verified\":true,\"name_original_transcript\":\"Test Caller\",\"callback_phone\":\"+14165550123\",\"original_caller_id\":\"+14165550123\",\"purpose_category\":\"tenant_placement\",\"purpose_original_words\":\"I need tenant screening.\",\"purpose_summary\":\"Caller needs tenant screening.\",\"purpose_confirmed\":true}"

curl -X POST https://<your-railway-domain>/notify-owner \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Test Caller\",\"name_verified\":true,\"name_original_transcript\":\"Test Caller\",\"callback_phone\":\"+14165550123\",\"purpose_category\":\"tenant_placement\",\"purpose_original_words\":\"I need tenant screening.\",\"purpose_summary\":\"Caller needs tenant screening.\",\"purpose_confirmed\":true}"
```

Existing Google Sheets are migrated safely. The app appends missing new headers, such as
`Name Verified`, `Original Name Transcript`, `Name Spelling`, and `Purpose Original Words`,
to the current header row instead of overwriting existing columns.

---

## 8. Harden for production

- Set `VALIDATE_TWILIO_SIGNATURE=true` (now that `PUBLIC_BASE_URL` is stable) and redeploy.
- Re-test one call to confirm the webhook still passes (it must match scheme + host + path
  exactly).

---

## 9. Updating later

```bash
git add .
git commit -m "Describe the change"
git push
```
Railway redeploys automatically on push to `main`. To change the model or switch providers,
just edit the Railway **Variables** (e.g. `PROVIDER=azure` + the `AZURE_*` vars) and redeploy
— no code change.

---

## Quick troubleshooting

| Symptom | Likely cause / fix |
|--------|--------------------|
| Push rejected `GH007` | Use the GitHub noreply email (Step 2). |
| `npm start` can't find `src/server.js` | Files not in `src/` (Step 1). |
| Call connects then silence/drops | `PUBLIC_BASE_URL` wrong, or host blocked WebSockets. Check `/health`. |
| `401` from OpenAI | Bad `OPENAI_API_KEY`. |
| `404` / model error | Account lacks Realtime access, or `OPENAI_REALTIME_MODEL` ≠ `gpt-realtime-mini`. |
| Lead not saved | Sheet not shared with service-account email as Editor, or Sheets API off. |
| Owner not notified | SMS needs SMS-capable Twilio number + `OWNER_NOTIFICATION_PHONE`; email needs all `SMTP_*`. |
| Webhook `403` | With signature validation on, `PUBLIC_BASE_URL` must exactly match Twilio's URL. |
