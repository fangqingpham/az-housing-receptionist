'use strict';

const nodemailer = require('nodemailer');
const { config } = require('./config');
const { sendSms } = require('./twilio');
const { normalizeLead } = require('./lead');

let _transporter = null;
function transporter() {
  if (_transporter) return _transporter;
  if (!config.smtp.enabled) return null;
  if (!config.smtp.host || !config.smtp.user || !config.smtp.pass) return null;
  _transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
  });
  return _transporter;
}

function formatLines(lead) {
  lead = normalizeLead(lead);
  return [
    `Name: ${lead.name || '-'}`,
    `Name verified: ${lead.name_verified ? 'yes' : 'no'}`,
    `Original name transcription: ${lead.name_original_transcript || '-'}`,
    `Name spelling: ${lead.name_spelling || '-'}`,
    `Callback phone: ${lead.callback_phone || '-'}`,
    `Original caller ID: ${lead.original_caller_id || '-'}`,
    `Purpose: ${lead.purpose_category || '-'}`,
    `Caller's original purpose words: ${lead.purpose_original_words || '-'}`,
    `Summary: ${lead.purpose_summary || '-'}`,
    `Notes / voluntary details: ${lead.notes || '-'}`,
    `Emergency mentioned: ${lead.emergency ? 'yes' : 'no'}`,
    `Call SID: ${lead.call_sid || '-'}`,
  ];
}

function buildLeadSmsBody(lead) {
  lead = normalizeLead(lead);
  return (
    `New A-Z Housing callback\n` +
    `Name: ${lead.name || 'Unknown'}\n` +
    `Verified: ${lead.name_verified ? 'yes' : 'no'}\n` +
    `Callback: ${lead.callback_phone || 'no phone'}\n` +
    `Purpose: ${lead.purpose_category || 'other_inquiry'}\n` +
    `Original words: ${lead.purpose_original_words || '-'}\n` +
    `Summary: ${lead.purpose_summary || '-'}`
  );
}

function buildLeadEmailText(lead) {
  const lines = formatLines(lead);
  return `A new lead came in through the phone receptionist:\n\n${lines.join('\n')}\n`;
}

async function sendLeadSms(lead, bodyOverride) {
  lead = normalizeLead(lead);
  if (!config.owner.phone) return { status: 'skipped', reason: 'SMS_TO / OWNER_NOTIFICATION_PHONE not configured' };
  const smsBody = bodyOverride || buildLeadSmsBody(lead);
  await sendSms(config.owner.phone, smsBody);
  return { status: 'sent' };
}

async function sendLeadEmail(lead, subjectOverride, bodyOverride) {
  lead = normalizeLead(lead);
  const tx = transporter();
  if (config.owner.email && tx) {
    await tx.sendMail({
      from: config.smtp.from || config.smtp.user,
      to: config.owner.email,
      subject: subjectOverride || `New callback: ${lead.name || 'Unknown'} - ${lead.purpose_category || 'inquiry'}`,
      text: bodyOverride || buildLeadEmailText(lead),
    });
    return { status: 'sent' };
  }
  if (!config.smtp.enabled) return { status: 'skipped', reason: 'EMAIL_ENABLED is false' };
  if (config.owner.email && !tx) return { status: 'skipped', reason: 'SMTP not configured' };
  return { status: 'skipped', reason: 'EMAIL_TO / OWNER_NOTIFICATION_EMAIL not configured' };
}

/**
 * Backward-compatible helper. Sends SMS and email independently and never
 * throws, so notification failures cannot stop lead persistence.
 */
async function notifyOwner(lead) {
  const result = { sms: 'skipped', email: 'skipped' };

  try {
    const sms = await sendLeadSms(lead);
    result.sms = sms.status === 'sent' ? 'sent' : `skipped: ${sms.reason}`;
  } catch (err) {
    result.sms = `failed: ${err && err.message ? err.message : err}`;
  }

  try {
    const email = await sendLeadEmail(lead);
    result.email = email.status === 'sent' ? 'sent' : `skipped: ${email.reason}`;
  } catch (err) {
    result.email = `failed: ${err && err.message ? err.message : err}`;
  }

  return result;
}

module.exports = { notifyOwner, sendLeadSms, sendLeadEmail, formatLines, buildLeadSmsBody, buildLeadEmailText };
