'use strict';

const twilio = require('twilio');
const { config, mediaStreamUrl } = require('./config');

let _client = null;
function client() {
  if (_client) return _client;
  if (config.twilio.accountSid && config.twilio.authToken) {
    _client = twilio(config.twilio.accountSid, config.twilio.authToken);
  }
  return _client;
}

/**
 * TwiML returned for an inbound call. It opens a bidirectional Media Stream to
 * our WebSocket endpoint; the AI then greets and runs the whole conversation.
 * (No <Say> — the greeting is spoken by the AI so the disclosure is part of the
 * realtime audio.)
 */
function buildIncomingTwiml() {
  const wsUrl = mediaStreamUrl();
  const response = new twilio.twiml.VoiceResponse();
  if (!wsUrl) {
    response.say(
      'Sorry, the virtual receptionist is not configured yet. Please call back later.'
    );
    response.hangup();
    return response.toString();
  }
  const connect = response.connect();
  connect.stream({ url: wsUrl });
  return response.toString();
}

/** Validate the X-Twilio-Signature header for an incoming webhook request. */
function validateIncoming(req) {
  if (!config.twilio.validateSignature) return true;
  const signature = req.header('X-Twilio-Signature') || '';
  const url = config.publicBaseUrl + req.originalUrl;
  return twilio.validateRequest(config.twilio.authToken, signature, url, req.body || {});
}

/** End an in-progress call via the REST API (deterministic hangup). */
async function endCall(callSid) {
  const c = client();
  if (!c || !callSid) return;
  await c.calls(callSid).update({ status: 'completed' });
}

/** Send an SMS to the owner. */
async function sendSms(to, body) {
  const c = client();
  if (!c || !to || !config.twilio.phoneNumber) {
    throw new Error('Twilio SMS not configured (need TWILIO_PHONE_NUMBER and credentials).');
  }
  return c.messages.create({ from: config.twilio.phoneNumber, to, body });
}

module.exports = { buildIncomingTwiml, validateIncoming, endCall, sendSms, client };
