'use strict';

const nodemailer = require('nodemailer');
const { config } = require('./config');
const { sendSms } = require('./twilio');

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
  return [
    `Caller type: ${lead.caller_type || '-'}`,
    `Name: ${lead.name || '-'}`,
    `Phone: ${lead.phone || '-'}`,
    `Email: ${lead.email || '-'}`,
    `Property city: ${lead.property_city || '-'}`,
    `Property type: ${lead.property_type || '-'}`,
    `Service needed: ${lead.service_needed || '-'}`,
    `Unit vacant: ${lead.unit_vacant || '-'}`,
    `Move-in date: ${lead.move_in_date || '-'}`,
    `Best callback time: ${lead.callback_time || '-'}`,
    `Notes: ${lead.notes || '-'}`,
  ];
}

async function sendLeadSms(lead, bodyOverride) {
  if (!config.owner.phone) return { status: 'skipped', reason: 'SMS_TO / OWNER_NOTIFICATION_PHONE not configured' };
  const smsBody = bodyOverride || (
    `New A-Z Housing lead\n` +
    `${lead.name || 'Unknown'} (${lead.phone || 'no phone'})\n` +
    `${lead.service_needed || 'service ?'} - ${lead.property_city || 'city ?'}\n` +
    `Callback: ${lead.callback_time || '-'}`
  );
  await sendSms(config.owner.phone, smsBody);
  return { status: 'sent' };
}

async function sendLeadEmail(lead, subjectOverride, bodyOverride) {
  const tx = transporter();
  if (config.owner.email && tx) {
    const lines = formatLines(lead);
    await tx.sendMail({
      from: config.smtp.from || config.smtp.user,
      to: config.owner.email,
      subject: subjectOverride || `New lead: ${lead.name || 'Unknown'} - ${lead.service_needed || 'inquiry'}`,
      text: bodyOverride || `A new lead came in through the phone receptionist:\n\n${lines.join('\n')}\n`,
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

module.exports = { notifyOwner, sendLeadSms, sendLeadEmail };
