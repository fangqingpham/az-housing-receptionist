'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  callerIdSystemNote,
  categorizePurpose,
  isCallerIdAvailable,
  isGenuinePurposeAnswer,
  isServiceOrPricingQuestion,
  normalizeLead,
  validateLead,
} = require('../src/lead');
const { HEADERS, leadRow } = require('../src/googleSheets');
const { buildLeadSmsBody, buildLeadEmailText } = require('../src/notify');
const { maskPhone, maskValue } = require('../src/auditLog');
const { buildSaveLeadValidation, canEndCallBeforeLeadSaved } = require('../src/toolGuards');
const {
  PRICING_RESPONSE,
  SERVICE_LIST,
  SERVICE_LIST_FOLLOWUP,
  SYSTEM_INSTRUCTIONS,
  TENANT_PLACEMENT_EXPLANATION,
  TOOLS,
} = require('../src/receptionistPrompt');

function validLead(overrides = {}) {
  return normalizeLead({
    name: 'Maria Chen',
    name_verified: true,
    name_original_transcript: 'Maria Chen',
    callback_phone: '+14165550123',
    original_caller_id: '+14165550123',
    purpose_category: 'tenant_placement',
    purpose_original_words: 'I need tenant placement.',
    purpose_summary: 'Caller needs tenant placement.',
    purpose_confirmed: true,
    call_sid: 'CA123',
    ...overrides,
  });
}

test('what services question is answered and followed by another purpose request', () => {
  assert.match(SERVICE_LIST, /tenant screening and tenant placement/);
  assert.match(SERVICE_LIST_FOLLOWUP, /Which of these are you calling about\?/);
  assert.match(SYSTEM_INSTRUCTIONS, /Do not call save_lead for that question/);
});

test('a service-list question cannot pass save_lead', () => {
  const lead = validLead({
    purpose_original_words: 'What services do you have?',
    purpose_summary: 'What services do you have?',
    purpose_confirmed: true,
  });
  assert.equal(isServiceOrPricingQuestion(lead.purpose_original_words), true);
  assert.deepEqual(isGenuinePurposeAnswer(lead), { ok: false, reason: 'purpose_is_question' });
  assert.match(validateLead(lead).join(','), /purpose_is_question/);
});

test('model-submitted property_management for service-list question is rejected', () => {
  const validation = buildSaveLeadValidation({
    name: 'Caller',
    name_verified: true,
    callback_phone: '+14165550123',
    purpose_category: 'property_management',
    purpose_original_words: 'What services do you have?',
    purpose_summary: 'What services do you have?',
    purpose_confirmed: true,
  });
  assert.equal(validation.ok, false);
  assert.equal(validation.result.status, 'reprompt_required');
  assert.equal(validation.purposeGate.reason, 'purpose_is_question');
});

test('tenant placement clarification question is handled as a clarification', () => {
  assert.equal(isServiceOrPricingQuestion('What does tenant placement mean?'), true);
  assert.match(TENANT_PLACEMENT_EXPLANATION, /Are you calling about tenant placement\?/);
});

test('pricing question does not finalize purpose without confirmation', () => {
  const validation = buildSaveLeadValidation({
    name: 'Price Caller',
    name_verified: true,
    callback_phone: '+14165550123',
    purpose_category: 'property_management',
    purpose_original_words: 'How much does property management cost?',
    purpose_summary: 'Caller asked about property management pricing.',
    purpose_confirmed: true,
  });
  assert.equal(validation.ok, false);
  assert.equal(validation.purposeGate.reason, 'purpose_is_question');
  assert.match(PRICING_RESPONSE, /Which service are you interested in\?/);
});

test('tenant placement purpose saves correct category', () => {
  const lead = validLead({ purpose_original_words: 'I need tenant placement.' });
  assert.equal(categorizePurpose(lead.purpose_original_words), 'tenant_placement');
  assert.equal(lead.purpose_category, 'tenant_placement');
  assert.deepEqual(validateLead(lead), []);
});

test('property management purpose saves correct category', () => {
  const lead = validLead({
    purpose_category: 'property_management',
    purpose_original_words: 'I need property management for my rental.',
    purpose_summary: 'Caller needs property management for a rental.',
  });
  assert.equal(lead.purpose_category, 'property_management');
  assert.deepEqual(validateLead(lead), []);
});

test('unsure caller saves other_inquiry', () => {
  const lead = validLead({
    purpose_category: 'property_management',
    purpose_original_words: "I'm not sure what service I need.",
    purpose_summary: 'Caller is not sure which service is needed.',
  });
  assert.equal(lead.purpose_category, 'other_inquiry');
  assert.deepEqual(validateLead(lead), []);
});

test('caller refusal saves other_inquiry deliberately', () => {
  const lead = validLead({
    purpose_category: 'property_management',
    purpose_original_words: 'I would rather not say. Please just ask someone to call me.',
    purpose_summary: 'Caller declined to provide a purpose.',
  });
  assert.equal(lead.purpose_category, 'other_inquiry');
  assert.deepEqual(validateLead(lead), []);
});

test('unrecognized purpose never silently defaults to property management', () => {
  const lead = validLead({
    purpose_category: 'property_management',
    purpose_original_words: 'I have a general question.',
    purpose_summary: 'Caller has a general question.',
  });
  assert.equal(lead.purpose_category, 'other_inquiry');
});

test('premature save_lead returns reprompt and sends no notification in mocked flow', () => {
  let notified = false;
  const validation = buildSaveLeadValidation({
    name: 'Caller',
    name_verified: true,
    callback_phone: '+14165550123',
    purpose_category: 'property_management',
    purpose_original_words: 'What services do you have?',
    purpose_summary: 'What services do you have?',
    purpose_confirmed: true,
  });
  if (validation.ok) notified = true;
  assert.equal(validation.ok, false);
  assert.equal(notified, false);
  assert.match(validation.result.instruction, /Do not end the call/);
});

test('end_call is blocked before valid lead completion', () => {
  assert.equal(canEndCallBeforeLeadSaved('lead captured'), false);
  assert.equal(canEndCallBeforeLeadSaved('emergency 911'), true);
});

test('Vietnamese name is confirmed correctly', () => {
  const lead = validLead({
    name: 'Nguyen Thi Anh',
    name_verified: true,
    name_original_transcript: 'Nguyen Thi Anh',
  });
  assert.equal(lead.name, 'Nguyen Thi Anh');
  assert.equal(lead.name_verified, true);
});

test('Vietnamese name correction triggers spelling fields', () => {
  const lead = validLead({
    name: 'Nguyen Thi Anh',
    name_verified: true,
    name_original_transcript: 'Win Tee Ann',
    name_spelling: 'N G U Y E N, T H I, A N H',
  });
  assert.equal(lead.name_original_transcript, 'Win Tee Ann');
  assert.match(lead.name_spelling, /N G U Y E N/);
});

test('Chinese name correction triggers spelling fields', () => {
  const lead = validLead({
    name: 'Zhang Wei',
    name_verified: true,
    name_original_transcript: 'John Way',
    name_spelling: 'Z H A N G, W E I',
  });
  assert.equal(lead.name, 'Zhang Wei');
  assert.match(lead.name_spelling, /Z H A N G/);
});

test('name clarification stops after two attempts', () => {
  assert.match(SYSTEM_INSTRUCTIONS, /Limit name clarification to two attempts/);
});

test('unresolved name saves with name_verified false', () => {
  const lead = validLead({
    name: 'Phonetic name',
    name_verified: false,
    name_original_transcript: 'Phonetic name',
    name_spelling: '',
  });
  assert.equal(lead.name_verified, false);
  assert.deepEqual(validateLead(lead), []);
});

test('confirmed name saves with name_verified true', () => {
  const lead = validLead({ name_verified: true });
  assert.equal(lead.name_verified, true);
  assert.deepEqual(validateLead(lead), []);
});

test('Google Sheets output includes original words and verification status', () => {
  const row = leadRow(validLead({
    purpose_original_words: 'I need tenant placement.',
    name_spelling: 'M A R I A',
  }));
  assert.equal(row.length, HEADERS.length);
  assert.equal(row[HEADERS.indexOf('Name Verified')], 'yes');
  assert.equal(row[HEADERS.indexOf('Original Name Transcript')], 'Maria Chen');
  assert.equal(row[HEADERS.indexOf('Name Spelling')], 'M A R I A');
  assert.equal(row[HEADERS.indexOf('Purpose Original Words')], 'I need tenant placement.');
});

test('owner notification includes correct fields', () => {
  const lead = validLead({
    name_spelling: 'M A R I A',
    purpose_category: 'selling_property',
    purpose_original_words: 'I want to sell my house.',
    purpose_summary: 'Caller wants to sell a house.',
  });
  const sms = buildLeadSmsBody(lead);
  const email = buildLeadEmailText(lead);
  assert.match(sms, /Verified: yes/);
  assert.match(sms, /Original words: I want to sell my house/);
  assert.match(email, /Name spelling: M A R I A/);
  assert.match(email, /Caller's original purpose words: I want to sell my house/);
});

test('masked audit logs do not expose complete telephone numbers', () => {
  assert.equal(maskPhone('+14165550123'), '***0123');
  const masked = maskValue({ callback_phone: '+14165550123', authorization: 'Bearer secret' });
  assert.equal(masked.callback_phone, '***0123');
  assert.equal(masked.authorization, '[redacted]');
});

test('existing short successful intake still works', () => {
  const lead = validLead({ use_original_caller_id: true });
  assert.equal(isCallerIdAvailable('+14165550123'), true);
  assert.match(callerIdSystemNote('+14165550123'), /Can we call you back/);
  assert.equal(lead.callback_phone, '+14165550123');
  assert.deepEqual(validateLead(lead), []);
});

test('property-detail questions do not return', () => {
  const saveLead = TOOLS.find((tool) => tool.name === 'save_lead');
  for (const field of ['property_city', 'property_type', 'move_in_date', 'bedrooms', 'budget', 'employment', 'income']) {
    assert.equal(Object.hasOwn(saveLead.parameters.properties, field), false);
  }
  assert.match(SYSTEM_INSTRUCTIONS, /Do not ask about property address, city, property type/);
});
