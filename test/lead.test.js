'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  callerIdSystemNote,
  categorizePurpose,
  isCallerIdAvailable,
  normalizeLead,
  validateLead,
} = require('../src/lead');
const { HEADERS, leadRow } = require('../src/googleSheets');
const { buildLeadSmsBody, buildLeadEmailText } = require('../src/notify');
const { SYSTEM_INSTRUCTIONS, TOOLS } = require('../src/receptionistPrompt');

test('caller accepts the number they are calling from', () => {
  const lead = normalizeLead(
    {
      name: 'Maria Chen',
      use_original_caller_id: true,
      purpose_summary: 'I need tenant screening.',
    },
    { originalCallerId: '+14165550123', callSid: 'CA123' }
  );

  assert.equal(isCallerIdAvailable('+14165550123'), true);
  assert.match(callerIdSystemNote('+14165550123'), /Can we call you back/);
  assert.equal(lead.callback_phone, '+14165550123');
  assert.equal(lead.original_caller_id, '+14165550123');
  assert.equal(lead.call_sid, 'CA123');
  assert.deepEqual(validateLead(lead), []);
});

test('caller provides a different callback number', () => {
  const lead = normalizeLead(
    {
      name: 'David Wong',
      callback_phone: '+16475550999',
      purpose_summary: 'Property management question.',
    },
    { originalCallerId: '+14165550123' }
  );

  assert.equal(lead.callback_phone, '+16475550999');
  assert.equal(lead.original_caller_id, '+14165550123');
  assert.equal(lead.purpose_category, 'property_management');
});

test('caller ID is unavailable or blocked', () => {
  assert.equal(isCallerIdAvailable('blocked'), false);
  assert.match(callerIdSystemNote('blocked'), /unavailable or blocked/);

  const lead = normalizeLead({
    name: 'Blocked Caller',
    original_caller_id: 'blocked',
    callback_phone: '+14165550000',
    purpose_summary: 'Existing client support.',
  });

  assert.equal(lead.callback_phone, '+14165550000');
  assert.equal(lead.original_caller_id, 'blocked');
  assert.equal(lead.purpose_category, 'existing_client_support');
});

test('caller says only tenant screening', () => {
  assert.equal(categorizePurpose('I need tenant screening.'), 'tenant_screening_or_placement');
  const lead = normalizeLead({
    name: 'Sam Tenant',
    callback_phone: '+14165550123',
    purpose_summary: 'I need tenant screening.',
  });
  assert.deepEqual(validateLead(lead), []);
});

test('caller wants to buy or sell a house', () => {
  assert.equal(categorizePurpose('I want to buy a house.'), 'buying_property');
  assert.equal(categorizePurpose('I want to sell my house.'), 'selling_property');
});

test('caller gives extra property details voluntarily', () => {
  const lead = normalizeLead({
    name: 'Extra Details',
    callback_phone: '+14165550123',
    purpose_summary: 'Looking for a rental.',
    notes: 'Caller volunteered: two bedrooms in North York around September.',
  });

  assert.equal(lead.purpose_category, 'looking_for_rental');
  assert.match(lead.notes, /two bedrooms/);
  assert.deepEqual(validateLead(lead), []);
});

test('caller asks about pricing', () => {
  const lead = normalizeLead({
    name: 'Price Caller',
    callback_phone: '+14165550123',
    purpose_summary: 'Asked about tenant placement pricing.',
    notes: 'Caller asked about pricing; team should discuss during callback.',
  });

  assert.equal(lead.purpose_category, 'tenant_screening_or_placement');
  assert.match(lead.notes, /pricing/);
});

test('caller reports a true emergency', () => {
  const lead = normalizeLead({
    name: 'Emergency Caller',
    callback_phone: '+14165550123',
    purpose_category: 'other_inquiry',
    purpose_summary: 'Caller reported a fire in progress and was told to call 911.',
    emergency: true,
  });

  assert.equal(lead.emergency, true);
  assert.match(SYSTEM_INSTRUCTIONS, /call 911/);
});

test('lead is saved row without property location, property type, or moving date', () => {
  const forbiddenHeaders = ['Property City', 'Property Type', 'Move-in Date'];
  for (const header of forbiddenHeaders) assert.equal(HEADERS.includes(header), false);

  const row = leadRow({
    name: 'No Property Fields',
    callback_phone: '+14165550123',
    original_caller_id: '+14165550123',
    purpose_summary: 'Tenant placement.',
    call_sid: 'CA999',
  });

  assert.equal(row.length, HEADERS.length);
  assert.equal(row[HEADERS.indexOf('Name')], 'No Property Fields');
  assert.equal(row[HEADERS.indexOf('Callback Phone')], '+14165550123');
  assert.equal(row[HEADERS.indexOf('Call SID')], 'CA999');
});

test('SMS and email notification contain correct callback information', () => {
  const lead = {
    name: 'Notify Caller',
    callback_phone: '+14165550123',
    original_caller_id: '+14165550000',
    purpose_category: 'selling_property',
    purpose_summary: 'Caller wants to sell a house.',
    call_sid: 'CA555',
  };

  const sms = buildLeadSmsBody(lead);
  const email = buildLeadEmailText(lead);

  assert.match(sms, /Notify Caller/);
  assert.match(sms, /\+14165550123/);
  assert.match(sms, /selling_property/);
  assert.match(email, /Callback phone: \+14165550123/);
  assert.match(email, /Original caller ID: \+14165550000/);
  assert.match(email, /Purpose: selling_property/);
  assert.match(email, /Call SID: CA555/);
});

test('tool schema only requires short callback intake fields', () => {
  const saveLead = TOOLS.find((tool) => tool.name === 'save_lead');
  assert.deepEqual(saveLead.parameters.required, [
    'name',
    'callback_phone',
    'purpose_category',
    'purpose_summary',
  ]);
  assert.equal(Object.hasOwn(saveLead.parameters.properties, 'property_city'), false);
  assert.equal(Object.hasOwn(saveLead.parameters.properties, 'property_type'), false);
  assert.equal(Object.hasOwn(saveLead.parameters.properties, 'move_in_date'), false);
});
