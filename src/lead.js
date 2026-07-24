'use strict';

const { PURPOSE_CATEGORIES } = require('./receptionistPrompt');

const BLOCKED_CALLER_IDS = new Set([
  '',
  'anonymous',
  'blocked',
  'private',
  'restricted',
  'unavailable',
  'unknown',
]);

function clean(value) {
  return String(value || '').trim();
}

function isCallerIdAvailable(value) {
  const phone = clean(value);
  if (!phone) return false;
  return !BLOCKED_CALLER_IDS.has(phone.toLowerCase());
}

function categorizePurpose(input) {
  const text = clean(input).toLowerCase();
  if (!text) return 'other_inquiry';
  if (/\b(tenant screening|screen tenant|tenant placement|find tenant|place tenant|rental applicant|screening)\b/.test(text)) {
    return 'tenant_screening_or_placement';
  }
  if (/\b(property management|manage my property|management)\b/.test(text)) return 'property_management';
  if (/\b(buy|buyer|purchase|purchasing|looking to buy)\b/.test(text)) return 'buying_property';
  if (/\b(sell|seller|selling|list my house|listing my home)\b/.test(text)) return 'selling_property';
  if (/\b(rental|rent|lease|looking for a place|looking for an apartment|find a home)\b/.test(text)) return 'looking_for_rental';
  if (/\b(landing|newcomer|new to canada|arrive|arrival|settle|settlement|vietnam)\b/.test(text)) {
    return 'landing_arrangement_or_newcomer_support';
  }
  if (/\b(referral|partner|partnership|business|collaborat|agency)\b/.test(text)) {
    return 'referral_or_business_partnership';
  }
  if (/\b(existing client|current client|my case|my order|follow up|support)\b/.test(text)) {
    return 'existing_client_support';
  }
  return 'other_inquiry';
}

function normalizePurposeCategory(category, summary) {
  const value = clean(category);
  if (PURPOSE_CATEGORIES.includes(value)) return value;
  return categorizePurpose(summary);
}

function normalizeLead(input = {}, context = {}) {
  const originalCallerId = clean(input.original_caller_id || context.originalCallerId || input.twilio_from || input.from);
  const legacyPhone = clean(input.phone);
  const callbackPhone = clean(input.callback_phone || legacyPhone || (input.use_original_caller_id ? originalCallerId : ''));
  const purposeSummary = clean(input.purpose_summary || input.service_needed || input.notes || '');
  const purposeCategory = normalizePurposeCategory(input.purpose_category, purposeSummary);

  return {
    name: clean(input.name),
    callback_phone: callbackPhone,
    original_caller_id: originalCallerId,
    purpose_category: purposeCategory,
    purpose_summary: purposeSummary,
    notes: clean(input.notes),
    emergency: input.emergency === true || clean(input.emergency).toLowerCase() === 'true',
    call_sid: clean(input.call_sid || context.callSid),
    timestamp: clean(input.timestamp) || new Date().toISOString(),

    // Backward-compatible aliases for older webhook/sheet consumers.
    phone: callbackPhone,
    service_needed: purposeCategory,
  };
}

function validateLead(lead) {
  const missing = [];
  if (!clean(lead.name)) missing.push('name');
  if (!clean(lead.callback_phone)) missing.push('callback_phone');
  if (!clean(lead.purpose_category)) missing.push('purpose_category');
  if (!clean(lead.purpose_summary)) missing.push('purpose_summary');
  return missing;
}

function callerIdSystemNote(callerId) {
  if (!isCallerIdAvailable(callerId)) {
    return 'SYSTEM NOTE: Twilio caller ID is unavailable or blocked. Ask the caller for the best callback number.';
  }
  return `SYSTEM NOTE: Twilio caller ID is ${clean(callerId)}. Ask: "Can we call you back at the number you're calling from?" If the caller says yes, use this caller ID as callback_phone and original_caller_id.`;
}

module.exports = {
  PURPOSE_CATEGORIES,
  categorizePurpose,
  isCallerIdAvailable,
  normalizeLead,
  validateLead,
  callerIdSystemNote,
};
