'use strict';

/**
 * Centralized configuration. Loads environment variables, applies sane
 * defaults, and surfaces (non-secret) warnings when something required is
 * missing. Secrets are never logged.
 *
 * The realtime backend is modular. Select it with PROVIDER:
 *   PROVIDER=openai  (default) -> direct OpenAI Realtime API
 *   PROVIDER=azure             -> Azure OpenAI Realtime (when available again)
 */

require('dotenv').config();

function bool(v, dflt = false) {
  if (v === undefined || v === null || v === '') return dflt;
  return ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase());
}

function int(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

function envHasValue(name) {
  return process.env[name] !== undefined && process.env[name] !== null && String(process.env[name]).trim() !== '';
}

const maxCallSeconds = int(process.env.MAX_CALL_SECONDS, 180);
const rawWrapUpLeadSeconds = int(process.env.WRAPUP_LEAD_SECONDS, 40);
const rawWrapUpAtSeconds = envHasValue('WRAPUP_AT_SECONDS')
  ? int(process.env.WRAPUP_AT_SECONDS, 140)
  : null;
const migratedWrapUpAtSeconds = rawWrapUpAtSeconds === null && rawWrapUpLeadSeconds > maxCallSeconds / 2
  ? rawWrapUpLeadSeconds
  : rawWrapUpAtSeconds;
const effectiveWrapUpLeadSeconds = migratedWrapUpAtSeconds === null
  ? rawWrapUpLeadSeconds
  : Math.max(0, maxCallSeconds - migratedWrapUpAtSeconds);

const config = {
  // --- Realtime provider selection ---
  provider: (process.env.PROVIDER || 'openai').trim().toLowerCase(),

  // --- Server ---
  port: int(process.env.PORT, 8080),
  // Public HTTPS base URL of this server (e.g. https://abc123.ngrok.io or your Railway URL).
  // Used to build the wss:// URL handed to Twilio Media Streams.
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),

  // --- OpenAI Realtime (PROVIDER=openai) ---
  openai: {
    apiKey: process.env.OPENAI_API_KEY || '',
    model: process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-mini',
    // Optional: a stable hashed user/business id sent as OpenAI-Safety-Identifier.
    safetyIdentifier: process.env.OPENAI_SAFETY_IDENTIFIER || '',
  },

  // --- Azure OpenAI Realtime (PROVIDER=azure, optional/future) ---
  azure: {
    endpoint: process.env.AZURE_OPENAI_ENDPOINT || '',
    apiKey: process.env.AZURE_OPENAI_API_KEY || '',
    deployment: process.env.AZURE_OPENAI_DEPLOYMENT_NAME || 'gpt-realtime-mini',
  },

  // --- Shared realtime behavior ---
  realtime: {
    voice: process.env.OPENAI_REALTIME_VOICE || 'coral',
    // Keep spoken answers short to control cost.
    maxResponseTokens: int(process.env.REALTIME_MAX_RESPONSE_TOKENS, 350),
  },

  // --- Twilio ---
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID || '',
    authToken: process.env.TWILIO_AUTH_TOKEN || '',
    phoneNumber: process.env.TWILIO_PHONE_NUMBER || '',
    // When true, validates X-Twilio-Signature on the incoming webhook.
    // Leave OFF for ngrok testing; turn ON in production once PUBLIC_BASE_URL is stable.
    validateSignature: bool(process.env.VALIDATE_TWILIO_SIGNATURE, false),
  },

  // --- Owner notification ---
  owner: {
    phone: process.env.OWNER_NOTIFICATION_PHONE || process.env.SMS_TO || '',
    email: process.env.OWNER_NOTIFICATION_EMAIL || process.env.EMAIL_TO || '',
  },

  // --- Optional SMTP for e-mail notifications (Zoho, etc.) ---
  // If these are not set, the app falls back to SMS-only notification via Twilio.
  smtp: {
    enabled: bool(process.env.EMAIL_ENABLED, true),
    host: process.env.SMTP_HOST || '',
    port: int(process.env.SMTP_PORT, 465),
    secure: bool(process.env.SMTP_SECURE, true),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
  },

  // --- Google Sheets ---
  sheets: {
    spreadsheetId: process.env.GOOGLE_SHEETS_SPREADSHEET_ID || '',
    // Optional Google Apps Script / webhook URL. If set, this is used before
    // the direct Google Sheets API credentials below.
    webhookUrl: process.env.GOOGLE_SHEETS_WEBHOOK_URL ||
      process.env.GOOGLE_SHEET_WEBHOOK_URL ||
      process.env.GOOGLE_APPS_SCRIPT_URL ||
      process.env.APPS_SCRIPT_WEBHOOK_URL ||
      '',
    webhookEmptyOk: bool(process.env.GOOGLE_SHEETS_WEBHOOK_EMPTY_OK, true),
    // Service-account credentials. Accepts either raw JSON or base64-encoded JSON.
    serviceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
    // Tab/range to append to.
    sheetName: process.env.GOOGLE_SHEETS_TAB || 'Leads',
  },

  // --- Call cost-control ---
  call: {
    // Hard cap on call length (seconds). Call is force-ended at this point.
    maxSeconds: maxCallSeconds,
    // Preferred: elapsed seconds after call start when the AI should begin wrapping up.
    wrapUpAtSeconds: migratedWrapUpAtSeconds,
    // Backward-compatible: seconds before the hard cap to nudge the AI to wrap up.
    wrapUpLeadSeconds: effectiveWrapUpLeadSeconds,
    // Fallback delay (ms) before hanging up if the Twilio "mark" never returns.
    hangupFallbackMs: int(process.env.HANGUP_FALLBACK_MS, 12000),
  },

  debug: bool(process.env.DEBUG_LOG, false),
  audit: {
    verboseTranscripts: bool(process.env.AUDIT_VERBOSE_TRANSCRIPTS, bool(process.env.DEBUG_LOG, false)),
  },
};

/**
 * Returns a list of human-readable warnings for missing-but-important config.
 * Does NOT throw — the server still boots so /health works and you can debug.
 */
function validate() {
  const warnings = [];
  if (!config.publicBaseUrl) warnings.push('PUBLIC_BASE_URL is not set (Twilio Media Stream URL cannot be built).');

  if (config.provider === 'openai') {
    if (!config.openai.apiKey) warnings.push('OPENAI_API_KEY is not set (required for PROVIDER=openai).');
    if (!config.openai.model) warnings.push('OPENAI_REALTIME_MODEL is not set.');
  } else if (config.provider === 'azure') {
    if (!config.azure.endpoint) warnings.push('AZURE_OPENAI_ENDPOINT is not set (required for PROVIDER=azure).');
    if (!config.azure.apiKey) warnings.push('AZURE_OPENAI_API_KEY is not set (required for PROVIDER=azure).');
    if (!config.azure.deployment) warnings.push('AZURE_OPENAI_DEPLOYMENT_NAME is not set (required for PROVIDER=azure).');
  } else {
    warnings.push(`Unknown PROVIDER "${config.provider}". Use "openai" or "azure".`);
  }

  if (!config.twilio.accountSid || !config.twilio.authToken) warnings.push('Twilio credentials are not fully set.');
  if (!config.sheets.webhookUrl && !config.sheets.spreadsheetId) warnings.push('Neither GOOGLE_SHEETS_WEBHOOK_URL nor GOOGLE_SHEETS_SPREADSHEET_ID is set (leads will not be saved to Sheets).');
  if (!config.sheets.webhookUrl && !config.sheets.serviceAccountJson) warnings.push('Neither GOOGLE_SHEETS_WEBHOOK_URL nor GOOGLE_SERVICE_ACCOUNT_JSON is set (leads will not be saved to Sheets).');
  if (!config.owner.phone && !config.owner.email) warnings.push('Neither OWNER_NOTIFICATION_PHONE nor OWNER_NOTIFICATION_EMAIL is set (owner will not be notified).');
  return warnings;
}

/** Build the wss:// URL Twilio should stream audio to. */
function mediaStreamUrl() {
  if (!config.publicBaseUrl) return '';
  return config.publicBaseUrl.replace(/^http/i, 'ws') + '/twilio/media-stream';
}

module.exports = { config, validate, mediaStreamUrl };
