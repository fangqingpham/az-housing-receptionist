'use strict';

const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const { config, validate, mediaStreamUrl } = require('./config');
const { buildIncomingTwiml, validateIncoming, endCall } = require('./twilio');
const { RealtimeSession } = require('./realtimeSession');
const { appendLead } = require('./googleSheets');
const { notifyOwner } = require('./notify');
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

/**
 * Shared lead pipeline: save to Google Sheets, then notify the owner.
 * Notification failures do not fail the save. Returns a compact result the
 * realtime model can act on.
 */
async function saveLeadAndNotify(lead) {
  const result = { saved: false, notified: null };
  try {
    const sheet = await appendLead(lead);
    result.saved = !!(sheet && sheet.ok);
  } catch (err) {
    result.saved = false;
    result.saveError = err && err.message ? err.message : String(err);
    log('lead save failed:', result.saveError);
  }
  try {
    result.notified = await notifyOwner(lead);
  } catch (err) {
    result.notified = { error: err && err.message ? err.message : String(err) };
  }
  return result;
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
  res.type('text/xml').send(buildIncomingTwiml());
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

// Manual owner notification (useful for testing SMS/email config).
app.post('/notify-owner', async (req, res) => {
  try {
    const out = await notifyOwner(req.body || {});
    res.json({ ok: true, result: out });
  } catch (err) {
    res.status(500).json({ ok: false, error: err && err.message ? err.message : String(err) });
  }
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
  let realtimeReady = false;
  let streamStarted = false;
  let greeted = false;
  let closing = false;
  let leadSaved = false;
  let usageLogged = false;
  const startedAt = Date.now();

  let wrapTimer = null;
  let hardTimer = null;
  let hangupFallback = null;

  function sendToTwilio(obj) {
    if (twilioWs.readyState === twilioWs.OPEN) {
      twilioWs.send(JSON.stringify(obj));
    }
  }

  function clearTimers() {
    [wrapTimer, hardTimer, hangupFallback].forEach((t) => t && clearTimeout(t));
    wrapTimer = hardTimer = hangupFallback = null;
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
      maybeGreet();
    },
    onAudioDelta(b64) {
      if (streamSid) sendToTwilio({ event: 'media', streamSid, media: { payload: b64 } });
    },
    onSpeechStarted() {
      // Barge-in: stop whatever is currently playing to the caller.
      if (streamSid) sendToTwilio({ event: 'clear', streamSid });
    },
    async onFunctionCall({ name, call_id, args }) {
      if (name === 'save_lead') {
        if (leadSaved) {
          session.sendFunctionResult(call_id, { status: 'already_saved' });
          return;
        }
        leadSaved = true;
        log('save_lead:', { name: args.name, phone: args.phone, service: args.service_needed });
        const result = await saveLeadAndNotify({ ...args, call_sid: callSid });
        session.sendFunctionResult(call_id, {
          status: result.saved ? 'saved' : 'save_failed',
          owner_notified: result.notified,
        });
      } else if (name === 'end_call') {
        session.sendFunctionResult(call_id, { status: 'ending' });
        endCallAfterPlayback('end_call tool');
      }
    },
    onTranscript(role, text) {
      if (config.debug) log(`transcript[${role}]:`, text);
    },
    onError(err) {
      log('realtime error:', err && err.message ? err.message : err);
    },
    onClose() {
      log('realtime session closed');
    },
  });

  function maybeGreet() {
    if (realtimeReady && streamStarted && !greeted) {
      greeted = true;
      // The model opens with the scripted greeting per its instructions.
      session.createResponse();
    }
  }

  session.connect();

  // --- Twilio -> us ---
  twilioWs.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch (_e) { return; }

    switch (data.event) {
      case 'start': {
        streamSid = data.start && data.start.streamSid;
        callSid = data.start && data.start.callSid;
        streamStarted = true;
        log('stream start', { callSid });

        // Cost-control timers.
        const wrapMs = Math.max(0, (config.call.maxSeconds - config.call.wrapUpLeadSeconds) * 1000);
        wrapTimer = setTimeout(() => {
          log('wrap-up nudge');
          session.sendSystemMessage(WRAPUP_NOTE);
          session.createResponse();
        }, wrapMs);
        hardTimer = setTimeout(() => hangup('max call duration'), config.call.maxSeconds * 1000);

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
  log(`Media stream URL: ${mediaStreamUrl() || '(set PUBLIC_BASE_URL)'}`);
  if (warnings.length) {
    log('Config warnings:');
    warnings.forEach((w) => log('  -', w));
  }
});

module.exports = { app, server, saveLeadAndNotify };
