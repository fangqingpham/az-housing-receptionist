'use strict';

const twilio = require('twilio');
const { config, mediaStreamUrl } = require('./config');

const FALLBACK_MESSAGE =
  'Thank you for calling A-Z Housing Solutions. Our virtual receptionist is temporarily unavailable right now. ' +
  'Please leave your name, phone number, and reason for calling, and our team will follow up with you as soon as possible.';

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
 * (No <Say> — the greeting is spoken by the AI as realtime audio.)
 */
function buildIncomingTwiml(params = {}) {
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
  const stream = connect.stream({ url: wsUrl });
  if (params.From) stream.parameter({ name: 'From', value: params.From });
  if (params.Caller) stream.parameter({ name: 'Caller', value: params.Caller });
  if (params.CallSid) stream.parameter({ name: 'CallSid', value: params.CallSid });
  return response.toString();
}

function buildFallbackTwiml() {
  const response = new twilio.twiml.VoiceResponse();
  response.say(FALLBACK_MESSAGE);
  response.record({
    action: `${config.publicBaseUrl}/twilio/voice/fallback-recording`,
    method: 'POST',
    maxLength: 90,
    playBeep: true,
    trim: 'trim-silence',
  });
  response.hangup();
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

async function redirectCallToFallback(callSid) {
  const c = client();
  if (!c || !callSid) throw new Error('Twilio call redirect not configured.');
  await c.calls(callSid).update({ twiml: buildFallbackTwiml() });
}

/** Send an SMS to the owner. */
async function sendSms(to, body) {
  const c = client();
  if (!c || !to || !config.twilio.phoneNumber) {
    throw new Error('Twilio SMS not configured (need TWILIO_PHONE_NUMBER and credentials).');
  }
  return c.messages.create({ from: config.twilio.phoneNumber, to, body });
}

module.exports = {
  FALLBACK_MESSAGE,
  buildIncomingTwiml,
  buildFallbackTwiml,
  validateIncoming,
  endCall,
  redirectCallToFallback,
  sendSms,
  client,
};
