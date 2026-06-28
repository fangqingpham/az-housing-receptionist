'use strict';

const { google } = require('googleapis');
const { config } = require('./config');

const HEADERS = [
  'Timestamp',
  'Caller Type',
  'Name',
  'Phone',
  'Email',
  'Property City',
  'Property Type',
  'Service Needed',
  'Unit Vacant',
  'Move-in Date',
  'Callback Time',
  'Notes',
  'Call SID',
];

let _sheetsApi = null;

function log(...args) {
  // eslint-disable-next-line no-console
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function leadRow(lead) {
  return [
    new Date().toISOString(),
    lead.caller_type || '',
    lead.name || '',
    lead.phone || '',
    lead.email || '',
    lead.property_city || '',
    lead.property_type || '',
    lead.service_needed || '',
    lead.unit_vacant || '',
    lead.move_in_date || '',
    lead.callback_time || '',
    lead.notes || '',
    lead.call_sid || '',
  ];
}

function parseServiceAccount(raw) {
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set.');
  let text = raw.trim();
  // Accept base64-encoded JSON (convenient for Railway/CI single-line vars).
  if (!text.startsWith('{')) {
    try {
      text = Buffer.from(text, 'base64').toString('utf8');
    } catch (_e) {
      /* fall through */
    }
  }
  if (!text) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is empty after decoding.');
  let creds;
  try {
    creds = JSON.parse(text);
  } catch (err) {
    throw new Error(`GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON: ${err && err.message ? err.message : err}`);
  }
  // Some env stores escape the private key's newlines.
  if (creds.private_key && creds.private_key.includes('\\n')) {
    creds.private_key = creds.private_key.replace(/\\n/g, '\n');
  }
  return creds;
}

function looksLikeJson(text) {
  const trimmed = (text || '').trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

async function appendLeadViaWebhook(lead) {
  const url = config.sheets.webhookUrl;
  if (!url) throw new Error('GOOGLE_SHEETS_WEBHOOK_URL is not set.');

  log('SHEET_APPEND_STARTED', { mode: 'webhook', webhookConfigured: true });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ lead, row: leadRow(lead), headers: HEADERS }),
  });

  log('SHEET_WEBHOOK_RESPONSE_STATUS', { status: res.status, ok: res.ok });
  const text = await res.text();
  let body = null;
  if (text.trim() && looksLikeJson(text)) {
    try {
      body = JSON.parse(text);
    } catch (err) {
      log('SHEET_WEBHOOK_JSON_PARSE_SKIPPED', { error: err && err.message ? err.message : String(err) });
    }
  }

  if (!res.ok) {
    throw new Error(`Google Sheets webhook failed with HTTP ${res.status}: ${text.slice(0, 250)}`);
  }

  log('SHEET_APPEND_SUCCESS', { mode: 'webhook', status: res.status, emptyBody: !text.trim() });
  return { ok: true, mode: 'webhook', status: res.status, body };
}

async function sheetsApi() {
  if (_sheetsApi) return _sheetsApi;
  const creds = parseServiceAccount(config.sheets.serviceAccountJson);
  const auth = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const authClient = await auth.getClient();
  _sheetsApi = google.sheets({ version: 'v4', auth: authClient });
  return _sheetsApi;
}

/** Ensure the target tab has a header row (best-effort; ignored on failure). */
async function ensureHeaders(api) {
  try {
    const range = `${config.sheets.sheetName}!A1:M1`;
    const res = await api.spreadsheets.values.get({
      spreadsheetId: config.sheets.spreadsheetId,
      range,
    });
    const hasHeader = res.data.values && res.data.values.length > 0;
    if (!hasHeader) {
      await api.spreadsheets.values.update({
        spreadsheetId: config.sheets.spreadsheetId,
        range,
        valueInputOption: 'RAW',
        requestBody: { values: [HEADERS] },
      });
    }
  } catch (_e) {
    /* tab may not exist yet; append will surface a clearer error */
  }
}

/**
 * Append a single lead as a row. Returns { ok, updatedRange } or throws.
 */
async function appendLead(lead) {
  if (config.sheets.webhookUrl) {
    try {
      return await appendLeadViaWebhook(lead);
    } catch (err) {
      log('SHEET_APPEND_FAILED', { mode: 'webhook', error: err && err.message ? err.message : String(err) });
      throw err;
    }
  }

  log('SHEET_APPEND_STARTED', {
    mode: 'googleapis',
    spreadsheetConfigured: !!config.sheets.spreadsheetId,
    serviceAccountConfigured: !!config.sheets.serviceAccountJson,
  });

  if (!config.sheets.spreadsheetId || !config.sheets.serviceAccountJson) {
    throw new Error('Google Sheets is not configured.');
  }
  const api = await sheetsApi();
  await ensureHeaders(api);

  const row = leadRow(lead);

  const res = await api.spreadsheets.values.append({
    spreadsheetId: config.sheets.spreadsheetId,
    range: `${config.sheets.sheetName}!A1`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [row] },
  });

  const updatedRange = res.data.updates && res.data.updates.updatedRange;
  log('SHEET_APPEND_SUCCESS', { mode: 'googleapis', status: res.status, updatedRange });
  return { ok: true, mode: 'googleapis', status: res.status, updatedRange };
}

module.exports = { appendLead, HEADERS };
