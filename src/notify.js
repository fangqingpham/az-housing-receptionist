'use strict';

const nodemailer = require('nodemailer');
const { config } = require('./config');
const { sendSms } = require('./twilio');

let _transporter = null;
function transporter() {
  if (_transporter) return _transporter;
  if (!config.smtp.host || !config.smtp.user || !config.smtp.pass) return null;
  _transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
  });
  return _transporter;
}

function formatLines(lead) {
  return [
    `Caller type: ${lead.caller_type || '—'}`,
    `Name: ${lead.name || '—'}`,
    `Phone: ${lead.phone || '—'}`,
    `Email: ${lead.email || '—'}`,
    `Property city: ${lead.property_city || '—'}`,
    `Property type: ${lead.property_type || '—'}`,
    `Service needed: ${lead.service_needed || '—'}`,
    `Unit vacant: ${lead.unit_vacant || '—'}`,
    `Move-in date: ${lead.move_in_date || '—'}`,
    `Best callback time: ${lead.callback_time || '—'}`,
    `Notes: ${lead.notes || '—'}`,
  ];
}

/**
 * Notify the owner about a new lead. Sends SMS (if a phone is configured) and
 * e-mail (if SMTP is configured). Never throws — returns a result summary so a
 * notification failure can't drop the lead.
 */
async function notifyOwner(lead) {
  const result = { sms: 'skipped', email: 'skipped' };
  const lines = formatLines(lead);

  // --- SMS (kept short for a text message) ---
  if (config.owner.phone) {
    const smsBody =
      `New A-Z Housing lead\n` +
      `${lead.name || 'Unknown'} (${lead.phone || 'no phone'})\n` +
      `${lead.service_needed || 'service ?'} • ${lead.property_city || 'city ?'}\n` +
      `Callback: ${lead.callback_time || '—'}`;
    try {
      await sendSms(config.owner.phone, smsBody);
      result.sms = 'sent';
    } catch (err) {
      result.sms = `failed: ${err && err.message ? err.message : err}`;
    }
  }

  // --- Email ---
  const tx = transporter();
  if (config.owner.email && tx) {
    try {
      await tx.sendMail({
        from: config.smtp.from || config.smtp.user,
        to: config.owner.email,
        subject: `New lead: ${lead.name || 'Unknown'} — ${lead.service_needed || 'inquiry'}`,
        text: `A new lead came in through the phone receptionist:\n\n${lines.join('\n')}\n`,
      });
      result.email = 'sent';
    } catch (err) {
      result.email = `failed: ${err && err.message ? err.message : err}`;
    }
  } else if (config.owner.email && !tx) {
    result.email = 'skipped: SMTP not configured';
  }

  return result;
}

module.exports = { notifyOwner };
