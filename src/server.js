'use strict';

const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const { config, validate, mediaStreamUrl } = require('./config');
const { buildIncomingTwiml, validateIncoming, endCall, redirectCallToFallback } = require('./twilio');
const { RealtimeSession } = require('./realtimeSession');
const { appendLead } = require('./googleSheets');
const { notifyOwner, sendLeadSms, sendLeadEmail } = require('./notify');
const { WRAPUP_NOTE } = require('./receptionistPrompt');

const app = express();
app.disable('x-powered-by');

// Twilio posts the voice webhook as form-encoded; the JSON parser serves the
// REST-style helper endpoints.
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

function log(...args) {
  // eslint-disable-next-line no-console
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Shared lead pipeline. Sheet/database, SMS, and email each run independently
 * so one failure cannot prevent the others.
 */
async function saveLeadAndNotify(lead) {
  log('LEAD_SAVE_STARTED', { name: lead.name || '', phone: lead.phone || '', service: lead.service_needed || '' });
  const result = {
    saved: false,
    sheetSaved: false,
    emailSent: false,
    smsSent: false,
    sheet: null,
    email: null,
    sms: null,
    errors: [],
  };

  try {
    const sheet = await withTimeout(appendLead(lead), 20000, 'SHEET_APPEND');
    result.sheetSaved = !!(sheet && sheet.ok);
    result.saved = result.sheetSaved;
    result.sheet = sheet;
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    result.sheetSaved = false;
    result.saved = false;
    result.sheet = { status: 'failed', error: reason };
    result.errors.push(`sheet: ${reason}`);
    log(`SHEET_APPEND_FAILED reason=${reason}`);
  }

  try {
    log('SMS_SEND_STARTED');
    const sms = await withTimeout(sendLeadSms(lead), 10000, 'SMS_SEND');
    result.sms = sms;
    result.smsSent = sms.status === 'sent';
    if (result.smsSent) log('SMS_SEND_SUCCESS');
    else {
      result.errors.push(`sms: ${sms.reason || 'skipped'}`);
      log(`SMS_SEND_FAILED reason=${sms.reason || 'skipped'}`);
    }
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    result.smsSent = false;
    result.sms = { status: 'failed', error: reason };
    result.errors.push(`sms: ${reason}`);
    log(`SMS_SEND_FAILED reason=${reason}`);
  }

  try {
    log('EMAIL_SEND_STARTED');
    const email = await withTimeout(sendLeadEmail(lead), 15000, 'EMAIL_SEND');
    result.email = email;
    result.emailSent = email.status === 'sent';
    if (result.emailSent) log('EMAIL_SEND_SUCCESS');
    else {
      result.errors.push(`email: ${email.reason || 'skipped'}`);
      log(`EMAIL_SEND_FAILED reason=${email.reason || 'skipped'}`);
    }
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    result.emailSent = false;
    result.email = { status: 'failed', error: reason };
    result.errors.push(`email: ${reason}`);
    log(`EMAIL_SEND_FAILED reason=${reason}`);
  }

  log(
    `LEAD_SAVE_RESULT sheetSaved=${result.sheetSaved} ` +
    `emailSent=${result.emailSent} smsSent=${result.smsSent}`
  );
  return result;
}

async function sendFallbackNotification(callSid, caller) {
  const message =
    `AI receptionist fallback triggered. OpenAI failed. Caller: ${caller || 'unknown'}. ` +
    'Please check Railway logs.';
  const lead = {
    caller_type: 'fallback',
    name: 'AI receptionist fallback',
    phone: caller || '',
    service_needed: 'OpenAI failed',
    notes: message,
    call_sid: callSid || '',
  };

  let sent = false;
  try {
    const sms = await withTimeout(sendLeadSms(lead, message), 10000, 'FALLBACK_SMS_SEND');
    if (sms.status === 'sent') sent = true;
  } catch (err) {
    log('FALLBACK_NOTIFICATION_SMS_FAILED', { error: err && err.message ? err.message : String(err) });
  }

  try {
    const email = await withTimeout(
      sendLeadEmail(lead, 'URGENT: AI receptionist fallback triggered', message),
      15000,
      'FALLBACK_EMAIL_SEND'
    );
    if (email.status === 'sent') sent = true;
  } catch (err) {
    log('FALLBACK_NOTIFICATION_EMAIL_FAILED', { error: err && err.message ? err.message : String(err) });
  }

  if (sent) log('FALLBACK_NOTIFICATION_SENT');
  else log('FALLBACK_NOTIFICATION_FAILED');
}

// ---------------------------------------------------------------------------
// HTTP endpoints
// ---------------------------------------------------------------------------

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'az-housing-receptionist',
    provider: config.provider,
    time: new Date().toISOString(),
    mediaStreamUrl: mediaStreamUrl() || null,
  });
});

// Twilio inbound voice webhook -> returns TwiML opening the media stream.
app.post('/twilio/voice/incoming', (req, res) => {
  if (!validateIncoming(req)) {
    log('rejected incoming webhook: invalid Twilio signature');
    return res.status(403).send('Invalid signature');
  }
  res.type('text/xml').send(buildIncomingTwiml(req.body || {}));
});

// Manual lead save (useful for testing without a live call).
app.post('/lead/save', async (req, res) => {
  const lead = req.body || {};
  if (!lead.name && !lead.phone) {
    return res.status(400).json({ error: 'Provide at least a name or phone.' });
  }
  const result = await saveLeadAndNotify(lead);
  res.status(result.saved ? 200 : 500).json(result);
});

app.get('/debug/lead-test', async (_req, res) => {
  const lead = {
    caller_type: 'debug',
    name: 'Debug Test Lead',
    phone: '+16474470097',
    email: 'debug@example.com',
    property_city: 'Toronto',
    property_type: 'condo',
    service_needed: 'tenant placement',
    unit_vacant: 'unknown',
    move_in_date: 'unknown',
    callback_time: 'debug test',
    notes: `Debug lead test from /debug/lead-test at ${new Date().toISOString()}`,
    call_sid: 'debug-lead-test',
  };
  const result = await saveLeadAndNotify(lead);
  res.status(result.sheetSaved ? 200 : 500).json({
    sheetSaved: result.sheetSaved,
    emailSent: result.emailSent,
    smsSent: result.smsSent,
    errors: result.errors,
  });
});

// Manual owner notification (useful for testing SMS/email config).
app.post('/notify-owner', async (req, res) => {
  try {
    const out = await notifyOwner(req.body || {});
    res.json({ ok: true, result: out });
  } catch (err) {
    res.status(500).json({ ok: false, error: err && err.message ? err.message : String(err) });
  }
});

app.post('/twilio/voice/fallback-recording', (req, res) => {
  log('FALLBACK_RECORDING_STARTED', {
    callSid: req.body && req.body.CallSid,
    recordingSid: req.body && req.body.RecordingSid,
    recordingUrlPresent: !!(req.body && req.body.RecordingUrl),
  });
  res.type('text/xml').send('<Response><Hangup/></Response>');
});

// ---------------------------------------------------------------------------
// WebSocket bridge: Twilio Media Streams <-> Realtime provider
// ---------------------------------------------------------------------------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/twilio/media-stream' });

wss.on('connection', (twilioWs) => {
  log('media stream connected');

  let streamSid = null;
  let callSid = null;
  let callerPhone = '';
  let realtimeReady = false;
  let realtimeConnectStarted = false;
  let streamStarted = false;
  let greeted = false;
  let aiAudioStarted = false;
  let closing = false;
  let fallbackTriggered = false;
  let leadSaveAttempted = false;
  let leadSaved = false;
  let usageLogged = false;
  let phoneReprompted = false;
  let phoneAskLogged = false;
  const startedAt = Date.now();

  let wrapTimer = null;
  let hardTimer = null;
  let hangupFallback = null;
  let realtimeStartTimer = null;

  function sendToTwilio(obj) {
    if (twilioWs.readyState === twilioWs.OPEN) {
      twilioWs.send(JSON.stringify(obj));
    }
  }

  function clearTimers() {
    [wrapTimer, hardTimer, hangupFallback, realtimeStartTimer].forEach((t) => t && clearTimeout(t));
    wrapTimer = hardTimer = hangupFallback = realtimeStartTimer = null;
  }

  // Log token usage exactly once per call (every end path funnels through here).
  function logUsage(reason) {
    if (usageLogged) return;
    usageLogged = true;
    const u = session.getUsage();
    const durationSec = Math.round((Date.now() - startedAt) / 1000);
    log('call usage', {
      callSid,
      reason,
      fallback_triggered: fallbackTriggered,
      provider: u.provider,
      model: u.model,
      duration_sec: durationSec,
      lead_saved: leadSaved,
      responses: u.responses,
      total_tokens: u.total_tokens,
      input_tokens: u.input_tokens,
      output_tokens: u.output_tokens,
      input_audio_tokens: u.input_audio_tokens,
      output_audio_tokens: u.output_audio_tokens,
      input_cached_tokens: u.input_cached_tokens,
    });
  }

  function classifyOpenAiFailure(err) {
    const msg = String((err && (err.message || err.code || err.type)) || err || '').toLowerCase();
    if (msg.includes('quota') || msg.includes('billing') || msg.includes('insufficient_quota')) {
      log('OPENAI_QUOTA_OR_BILLING_ERROR', { error: err && err.message ? err.message : String(err) });
      return;
    }
    if (msg.includes('timeout') || msg.includes('timed out')) {
      log('OPENAI_TIMEOUT', { error: err && err.message ? err.message : String(err) });
      return;
    }
    log('OPENAI_REALTIME_CONNECTION_FAILED', { error: err && err.message ? err.message : String(err) });
  }

  async function triggerOpenAiFallback(reason, err) {
    if (fallbackTriggered || closing || aiAudioStarted) return;
    fallbackTriggered = true;
    classifyOpenAiFailure(err || reason);
    log('FALLBACK_TRIGGERED_OPENAI_FAILED', { callSid, reason });
    clearTimers();
    await sendFallbackNotification(callSid, callerPhone);
    try {
      await redirectCallToFallback(callSid);
      log('FALLBACK_MESSAGE_PLAYED');
    } catch (e) {
      log('FALLBACK_REDIRECT_FAILED', { error: e && e.message ? e.message : String(e) });
      await hangup('fallback redirect failed');
    }
  }

  async function hangup(reason) {
    if (closing) return;
    closing = true;
    clearTimers();
    log('hanging up:', reason);
    logUsage(reason);
    try { if (callSid) await endCall(callSid); } catch (e) { log('endCall error:', e && e.message); }
    try { session.close(); } catch (_e) { /* noop */ }
    try { twilioWs.close(); } catch (_e) { /* noop */ }
  }

  // Ask Twilio to play out any queued audio, then hang up when it confirms
  // (with a fallback timer in case the mark is never echoed back).
  function endCallAfterPlayback(reason) {
    if (closing) return;
    if (streamSid) sendToTwilio({ event: 'mark', streamSid, mark: { name: 'endcall' } });
    hangupFallback = setTimeout(() => hangup(`${reason} (fallback)`), config.call.hangupFallbackMs);
  }

  // --- Realtime session + handlers ---
  const session = new RealtimeSession({
    onReady() {
      realtimeReady = true;
      if (realtimeStartTimer) {
        clearTimeout(realtimeStartTimer);
        realtimeStartTimer = null;
      }
      maybeGreet();
    },
    onAudioDelta(b64) {
      aiAudioStarted = true;
      if (streamSid) sendToTwilio({ event: 'media', streamSid, media: { payload: b64 } });
    },
    onSpeechStarted() {
      // Barge-in: stop whatever is currently playing to the caller.
      if (streamSid) sendToTwilio({ event: 'clear', streamSid });
    },
    async onFunctionCall({ name, call_id, args }) {
      if (name === 'save_lead') {
        const phone = String(args.phone || '').trim();
        if (phone) {
          log(`FIELD_CAPTURED field=phone value=${phone}`);
        } else {
          log('FIELD_MISSING field=phone');
          if (!phoneReprompted) {
            phoneReprompted = true;
            session.sendFunctionResult(call_id, {
              status: 'missing_required_phone',
              instruction: "Sorry, I didn't catch your phone number. Could you please say it again?",
            });
            return;
          }
          args.notes = `${args.notes || ''}${args.notes ? ' ' : ''}Phone number missing after one reprompt.`.trim();
        }
        if (leadSaveAttempted) {
          session.sendFunctionResult(call_id, { status: 'already_saved' });
          return;
        }
        leadSaveAttempted = true;
        log('save_lead:', { name: args.name, phone: args.phone, service: args.service_needed });
        const result = await saveLeadAndNotify({ ...args, call_sid: callSid });
        leadSaved = !!result.saved;
        session.sendFunctionResult(call_id, {
          status: result.saved ? 'saved' : 'save_failed',
          sheet_saved: result.sheetSaved,
          email_sent: result.emailSent,
          sms_sent: result.smsSent,
          errors: result.errors,
          sms: result.sms,
          email: result.email,
        });
      } else if (name === 'end_call') {
        session.sendFunctionResult(call_id, { status: 'ending' });
        endCallAfterPlayback('end_call tool');
      }
    },
    onTranscript(role, text) {
      if (config.debug) log(`transcript[${role}]:`, text);
      if (role === 'assistant' && !phoneAskLogged && /\b(phone|number|callback number)\b/i.test(text || '')) {
        phoneAskLogged = true;
        log('AI_ASKED_FIELD field=phone');
      }
    },
    onError(err) {
      log('realtime error:', err && err.message ? err.message : err);
      if (!aiAudioStarted) triggerOpenAiFallback('realtime error before greeting', err);
    },
    onClose() {
      log('realtime session closed');
      if (!aiAudioStarted) triggerOpenAiFallback('realtime closed before greeting', 'OpenAI Realtime websocket closed before greeting');
    },
  });

  function maybeGreet() {
    if (realtimeReady && streamStarted && !greeted) {
      greeted = true;
      // The model opens with the scripted greeting per its instructions.
      session.createResponse();
    }
  }

  // --- Twilio -> us ---
  twilioWs.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch (_e) { return; }

    switch (data.event) {
      case 'start': {
        streamSid = data.start && data.start.streamSid;
        callSid = data.start && data.start.callSid;
        const custom = data.start && data.start.customParameters;
        const start = data.start || {};
        callerPhone =
          (custom && (custom.From || custom.from || custom.Caller || custom.caller)) ||
          start.from ||
          start.caller ||
          '';
        streamStarted = true;
        log('stream start', { callSid });

        // Cost-control timers.
        const wrapupStartsAt = config.call.wrapUpAtSeconds === null
          ? Math.max(0, config.call.maxSeconds - config.call.wrapUpLeadSeconds)
          : Math.max(0, config.call.wrapUpAtSeconds);
        log(
          `WRAPUP_TIMER_CONFIG maxSeconds=${config.call.maxSeconds} ` +
          `wrapupLeadSeconds=${config.call.wrapUpLeadSeconds} wrapupStartsAt=${wrapupStartsAt}`
        );
        const wrapMs = Math.min(wrapupStartsAt, config.call.maxSeconds) * 1000;
        wrapTimer = setTimeout(() => {
          const elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
          log(`WRAPUP_TRIGGERED elapsedSeconds=${elapsedSeconds}`);
          session.sendSystemMessage(WRAPUP_NOTE);
          session.createResponse();
        }, wrapMs);
        hardTimer = setTimeout(() => hangup('max call duration'), config.call.maxSeconds * 1000);

        if (!realtimeConnectStarted) {
          realtimeConnectStarted = true;
          try {
            session.connect();
            realtimeStartTimer = setTimeout(() => {
              triggerOpenAiFallback('OpenAI Realtime startup timeout', 'OpenAI Realtime startup timeout');
            }, 10000);
          } catch (err) {
            triggerOpenAiFallback('Realtime session cannot be created', err);
          }
        }

        maybeGreet();
        break;
      }
      case 'media':
        if (data.media && data.media.payload) session.sendAudio(data.media.payload);
        break;
      case 'mark':
        if (data.mark && data.mark.name === 'endcall') hangup('playback complete');
        break;
      case 'stop':
        log('stream stop');
        hangup('twilio stop');
        break;
      default:
        break;
    }
  });

  twilioWs.on('close', () => {
    log('media stream closed');
    clearTimers();
    logUsage('twilio ws close');
    try { session.close(); } catch (_e) { /* noop */ }
  });

  twilioWs.on('error', (err) => log('twilio ws error:', err && err.message));
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

const warnings = validate();
server.listen(config.port, () => {
  log(`A-Z Housing receptionist listening on port ${config.port}`);
  log(`Realtime provider: ${config.provider}`);
  log(`Realtime voice: ${config.realtime.voice}`);
  log(`Media stream URL: ${mediaStreamUrl() || '(set PUBLIC_BASE_URL)'}`);
  log('CONFIG_PRESENCE', {
    googleSheetsWebhookConfigured: !!config.sheets.webhookUrl,
    googleSpreadsheetIdConfigured: !!config.sheets.spreadsheetId,
    googleServiceAccountConfigured: !!config.sheets.serviceAccountJson,
    smtpHostConfigured: !!config.smtp.host,
    smtpUserConfigured: !!config.smtp.user,
    smtpPassConfigured: !!config.smtp.pass,
    emailEnabled: config.smtp.enabled,
    emailRecipientConfigured: !!config.owner.email,
    smsRecipientConfigured: !!config.owner.phone,
    twilioSmsFromConfigured: !!config.twilio.phoneNumber,
    maxCallSeconds: config.call.maxSeconds,
    wrapUpLeadSeconds: config.call.wrapUpLeadSeconds,
    wrapUpAtSeconds: config.call.wrapUpAtSeconds,
    hangupFallbackMs: config.call.hangupFallbackMs,
  });
  if (warnings.length) {
    log('Config warnings:');
    warnings.forEach((w) => log('  -', w));
  }
});

module.exports = { app, server, saveLeadAndNotify };
