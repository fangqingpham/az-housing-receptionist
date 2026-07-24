'use strict';

const { google } = require('googleapis');
const { config } = require('./config');
const { normalizeLead } = require('./lead');

const HEADERS = [
  'Timestamp',
  'Name',
  'Callback Phone',
  'Original Caller ID',
  'Purpose Category',
  'Purpose Summary',
  'Notes / Voluntary Details',
  'Emergency',
  'Call SID',
];

let _sheetsApi = null;

function log(...args) {
  // eslint-disable-next-line no-console
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function leadRow(lead) {
  lead = normalizeLead(lead);
  return [
    lead.timestamp || new Date().toISOString(),
    lead.name || '',
    lead.callback_phone || '',
    lead.original_caller_id || '',
    lead.purpose_category || '',
    lead.purpose_summary || '',
    lead.notes || '',
    lead.emergency ? 'yes' : '',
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

function oneLine(text, max = 500) {
  return String(text || '').replace(/\s+/g, ' ').slice(0, max);
}

async function appendLeadViaWebhook(lead) {
  const url = config.sheets.webhookUrl;
  if (!url) throw new Error('GOOGLE_SHEETS_WEBHOOK_URL is not set.');

  log('SHEET_APPEND_STARTED mode=webhook');
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ lead, row: leadRow(lead), headers: HEADERS }),
  });

  log(`SHEET_APPEND_HTTP_STATUS status=${res.status}`);
  const text = await res.text();
  log(`SHEET_APPEND_RESPONSE_TEXT text=${oneLine(text)}`);
  let body = null;
  if (text.trim() && looksLikeJson(text)) {
    try {
      body = JSON.parse(text);
    } catch (err) {
      throw new Error(`Google Sheets webhook returned invalid JSON: ${err && err.message ? err.message : String(err)}`);
    }
  }

  if (!res.ok) {
    throw new Error(`Google Sheets webhook failed with HTTP ${res.status}: ${text.slice(0, 250)}`);
  }

  if (!text.trim() && !config.sheets.webhookEmptyOk) {
    throw new Error('Google Sheets webhook returned an empty body and GOOGLE_SHEETS_WEBHOOK_EMPTY_OK is false.');
  }

  log('SHEET_APPEND_SUCCESS');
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
    const range = `${config.sheets.sheetName}!A1:H1`;
    const res = await api.spreadsheets.values.get({
      spreadsheetId: config.sheets.spreadsheetId,
      range,
    });
    const currentHeader = res.data.values && res.data.values[0];
    const headerMatches = Array.isArray(currentHeader) &&
      HEADERS.every((header, index) => currentHeader[index] === header) &&
      currentHeader.length === HEADERS.length;
    if (!headerMatches) {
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
  if (config.sheets.spreadsheetId && config.sheets.serviceAccountJson) {
    try {
      return await appendLeadViaGoogleApi(lead);
    } catch (err) {
      if (!config.sheets.webhookUrl) throw err;
      log(`SHEET_APPEND_FAILED reason=googleapis failed; trying webhook: ${err && err.message ? err.message : String(err)}`);
      return appendLeadViaWebhook(lead);
    }
  }

  if (config.sheets.webhookUrl) {
    return appendLeadViaWebhook(lead);
  }

  throw new Error('Google Sheets is not configured.');
}

async function appendLeadViaGoogleApi(lead) {
  log('SHEET_APPEND_STARTED mode=googleapis');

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
  log(`SHEET_APPEND_HTTP_STATUS status=${res.status || 200}`);
  log('SHEET_APPEND_RESPONSE_TEXT text=');
  log('SHEET_APPEND_SUCCESS');
  return { ok: true, mode: 'googleapis', status: res.status, updatedRange };
}

module.exports = { appendLead, HEADERS, leadRow };
