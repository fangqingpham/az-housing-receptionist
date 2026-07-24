'use strict';

const { isGenuinePurposeAnswer, normalizeLead, validateLead } = require('./lead');

const PURPOSE_REPROMPT =
  'A genuine call purpose has not yet been obtained. If the caller asked a service or pricing question, answer it briefly, then ask which service they are calling about. Do not end the call and do not call save_lead again until purpose_confirmed is true.';

function buildSaveLeadValidation(args = {}, context = {}) {
  const lead = normalizeLead(args, context);
  const missing = validateLead(lead);
  const purposeGate = isGenuinePurposeAnswer(lead);

  if (missing.length) {
    return {
      ok: false,
      lead,
      missing,
      purposeGate,
      result: {
        status: 'reprompt_required',
        missing,
        purpose_gate: purposeGate,
        instruction: PURPOSE_REPROMPT,
      },
    };
  }

  return {
    ok: true,
    lead,
    missing: [],
    purposeGate,
    result: { status: 'valid' },
  };
}

function canEndCallBeforeLeadSaved(reason = '') {
  return /\b(emergency|911|abusive|harass|technical|fallback|caller hangup|caller hung up|caller refused to continue|safety)\b/i
    .test(String(reason || ''));
}

module.exports = {
  PURPOSE_REPROMPT,
  buildSaveLeadValidation,
  canEndCallBeforeLeadSaved,
};
