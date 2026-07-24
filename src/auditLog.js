'use strict';

const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/g;

function maskPhone(value) {
  const text = String(value || '');
  return text.replace(PHONE_RE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 7) return match;
    return `***${digits.slice(-4)}`;
  });
}

function maskValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskPhone(value);
  if (Array.isArray(value)) return value.map(maskValue);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (/token|secret|authorization|api[_-]?key|password|auth/i.test(key)) {
        out[key] = '[redacted]';
      } else {
        out[key] = maskValue(val);
      }
    }
    return out;
  }
  return value;
}

function auditLog(baseLog, callSid, event, details = {}) {
  try {
    baseLog('AUDIT', maskValue({ callSid: callSid || '', event, ...details }));
  } catch (_err) {
    // Audit logging must never interrupt a live call.
  }
}

module.exports = { auditLog, maskPhone, maskValue };
