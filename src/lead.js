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

const LEGACY_PURPOSE_ALIASES = {
  tenant_screening_or_placement: 'tenant_placement',
};

const SERVICE_QUESTION_PATTERNS = [
  /\b(what services|what do you offer|what can you help|services do you have|what are your services)\b/i,
  /\b(do you help with|can you help with|do you offer|do you provide)\b/i,
  /\b(what is|what does|what do you mean by|can you explain|tell me about)\b.*\b(tenant placement|tenant screening|property management|rental assistance|landing|newcomer|buying|selling)\b/i,
  /\b(how much|price|pricing|cost|fee|fees|charge|charges)\b/i,
  /\b(dich vu|dịch vụ|cung cap dich vu|cung cấp dịch vụ|phi bao nhieu|phí bao nhiêu|gia bao nhieu|giá bao nhiêu)\b/i,
  /(?:你们|你們).*(?:服务|服務|做什么|做什麼)|(?:什么|什麼).*(?:服务|服務)|(?:多少钱|多少錢|费用|費用|价格|價格)/i,
];

const DELIBERATE_OTHER_PATTERNS = [
  /\b(i do not know|i don't know|not sure|unsure|not certain|no idea|just need someone to call|please call me|call me back)\b/i,
  /\b(decline|declined|refuse|refused|rather not say|do not want to say|don't want to say)\b/i,
  /\b(khong biet|không biết|khong ro|không rõ|goi lai|gọi lại)\b/i,
  /(?:不知道|不清楚|不确定|不確定|回电话|回電話)/i,
];

function clean(value) {
  return String(value || '').trim();
}

function boolOrUndefined(value) {
  if (value === true || value === false) return value;
  const text = clean(value).toLowerCase();
  if (!text) return undefined;
  if (['true', 'yes', 'y', '1', 'confirmed', 'correct'].includes(text)) return true;
  if (['false', 'no', 'n', '0', 'unverified', 'incorrect'].includes(text)) return false;
  return undefined;
}

function isCallerIdAvailable(value) {
  const phone = clean(value);
  if (!phone) return false;
  return !BLOCKED_CALLER_IDS.has(phone.toLowerCase());
}

function normalizePurposeCategoryValue(category) {
  const value = clean(category);
  return LEGACY_PURPOSE_ALIASES[value] || value;
}

function isServiceOrPricingQuestion(input) {
  const text = clean(input);
  if (!text) return false;
  return SERVICE_QUESTION_PATTERNS.some((pattern) => pattern.test(text));
}

function isDeliberateOtherPurpose(input) {
  const text = clean(input);
  if (!text) return false;
  return DELIBERATE_OTHER_PATTERNS.some((pattern) => pattern.test(text));
}

function categorizePurpose(input) {
  const text = clean(input).toLowerCase();
  if (!text) return 'other_inquiry';
  if (isServiceOrPricingQuestion(text) && !isDeliberateOtherPurpose(text)) return 'other_inquiry';
  if (/\b(tenant screening|screen tenant|tenant placement|find tenant|place tenant|rental applicant|screening)\b/.test(text)) {
    return 'tenant_placement';
  }
  if (/\b(property management|manage my property|manage our property|management for my rental)\b/.test(text)) {
    return 'property_management';
  }
  if (/\b(buy|buyer|purchase|purchasing|looking to buy|buying a home|buying property)\b/.test(text)) {
    return 'buying_property';
  }
  if (/\b(sell|seller|selling|list my house|listing my home|sell my home)\b/.test(text)) {
    return 'selling_property';
  }
  if (/\b(rental|rent|lease|looking for a place|looking for an apartment|find a home|rental assistance)\b/.test(text)) {
    return 'looking_for_rental';
  }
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

function normalizePurposeCategory(category, originalWords, summary) {
  const original = clean(originalWords || summary);
  const inferred = categorizePurpose(original);
  if (isDeliberateOtherPurpose(original)) return 'other_inquiry';
  if (original) return inferred;

  const value = normalizePurposeCategoryValue(category);
  if (PURPOSE_CATEGORIES.includes(value)) return value;
  return inferred;
}

function isGenuinePurposeAnswer(input = {}) {
  const originalWords = clean(input.purpose_original_words || input.purpose_summary || input.service_needed || input.notes);
  const purposeConfirmed = boolOrUndefined(input.purpose_confirmed);

  if (!originalWords) {
    return { ok: false, reason: 'missing_purpose_words' };
  }
  if (isServiceOrPricingQuestion(originalWords) && !isDeliberateOtherPurpose(originalWords)) {
    return { ok: false, reason: 'purpose_is_question' };
  }
  if (purposeConfirmed !== true) {
    return { ok: false, reason: 'purpose_not_confirmed' };
  }
  return { ok: true, reason: 'genuine_purpose' };
}

function normalizeLead(input = {}, context = {}) {
  const originalCallerId = clean(input.original_caller_id || context.originalCallerId || input.twilio_from || input.from);
  const legacyPhone = clean(input.phone);
  const callbackPhone = clean(input.callback_phone || legacyPhone || (input.use_original_caller_id ? originalCallerId : ''));
  const purposeOriginalWords = clean(input.purpose_original_words || input.purpose_summary || input.service_needed || input.notes || '');
  const purposeSummary = clean(input.purpose_summary || purposeOriginalWords);
  const purposeConfirmed = boolOrUndefined(input.purpose_confirmed);
  const nameVerified = boolOrUndefined(input.name_verified);
  const purposeCategory = normalizePurposeCategory(input.purpose_category, purposeOriginalWords, purposeSummary);

  return {
    name: clean(input.name),
    name_verified: nameVerified === undefined ? false : nameVerified,
    name_original_transcript: clean(input.name_original_transcript || input.name),
    name_spelling: clean(input.name_spelling),
    callback_phone: callbackPhone,
    original_caller_id: originalCallerId,
    purpose_category: purposeCategory,
    purpose_original_words: purposeOriginalWords,
    purpose_summary: purposeSummary,
    purpose_confirmed: purposeConfirmed === undefined ? false : purposeConfirmed,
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
  if (!clean(lead.purpose_original_words)) missing.push('purpose_original_words');
  if (!clean(lead.purpose_summary)) missing.push('purpose_summary');
  if (lead.name_verified !== true && lead.name_verified !== false) missing.push('name_verified');
  const purposeGate = isGenuinePurposeAnswer(lead);
  if (!purposeGate.ok) missing.push(purposeGate.reason);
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
  isDeliberateOtherPurpose,
  isGenuinePurposeAnswer,
  isServiceOrPricingQuestion,
  normalizeLead,
  normalizePurposeCategory,
  validateLead,
  callerIdSystemNote,
};
