'use strict';

/**
 * First Action Date is never later than the Test Drive Date (MG weekly meeting,
 * 15 Dec 2026): a test drive means the dealer had already contacted the customer.
 * Example: MGENQ81997, test drive 18 Nov, first CRM update 25 Nov -> First Action 18 Nov.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { firstActionFromTestDrive, leadActivityDateFields } = require('../services/integrations/oemLeadWriteBack');

const TODAY = '2026-12-15';
const NOV_25 = new Date('2026-11-25T01:50:32Z'); // 12:50 pm AEDT

function crm(record) {
  return { fetchOemLeadsByIds: async () => [record] };
}

test('the test drive is earlier than the first action: First Action takes the test drive day', () => {
  const out = firstActionFromTestDrive({ First_Action_Date: '2026-11-25', Test_Drive_Date: '2026-11-18' }, {}, TODAY);
  assert.equal(out.First_Action_Date, '2026-11-18');
  assert.deepEqual(
    { field: out.change.field, from: out.change.from, to: out.change.to, source: out.change.source },
    { field: 'first_action_date', from: '2026-11-25', to: '2026-11-18', source: 'TEST_DRIVE_DATE' },
  );
});

test('no change when the first action is on or before the test drive, or there is no test drive', () => {
  assert.equal(firstActionFromTestDrive({ First_Action_Date: '2026-11-18', Test_Drive_Date: '2026-11-18' }, {}, TODAY), null);
  assert.equal(firstActionFromTestDrive({ First_Action_Date: '2026-11-10', Test_Drive_Date: '2026-11-18' }, {}, TODAY), null);
  assert.equal(firstActionFromTestDrive({ First_Action_Date: '2026-11-25' }, {}, TODAY), null);
});

test('a test drive booked for the future never moves the First Action Date', () => {
  assert.equal(firstActionFromTestDrive({ First_Action_Date: '2026-12-10' }, { Test_Drive_Date: '2026-12-20' }, TODAY), null);
});

test('MGENQ81997: both dates arrive in one dealer update -> First Action is the test drive day', async () => {
  const timeline = [];
  const fields = await leadActivityDateFields(
    crm({ First_Action_Date: null, Test_Drive_Date: null, Sold_Date: null }),
    '44707000061664004',
    { enquiry_outcome: 'Test Drive' },
    NOV_25,
    { testDriveAt: new Date('2026-11-18T00:00:00+11:00'), timeline },
  );
  assert.equal(fields.Test_Drive_Date, '2026-11-18');
  assert.equal(fields.First_Action_Date, '2026-11-18', 'not 25 Nov, the day the dealer recorded it');
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].field, 'first_action_date');
});

test('First Action already recorded later, then the test drive date arrives: it moves back', async () => {
  const timeline = [];
  const fields = await leadActivityDateFields(
    crm({ First_Action_Date: '2026-11-25', Test_Drive_Date: null, Sold_Date: null }),
    'L1',
    { enquiry_outcome: 'Test Drive' },
    new Date('2026-11-26T01:00:00Z'),
    { testDriveAt: new Date('2026-11-18T00:00:00+11:00'), timeline },
  );
  assert.deepEqual(fields, { Test_Drive_Date: '2026-11-18', First_Action_Date: '2026-11-18' });
  assert.equal(timeline[0].from, '2026-11-25');
});

test('a test drive on or after the first action leaves First Action alone', async () => {
  const fields = await leadActivityDateFields(
    crm({ First_Action_Date: '2026-11-10', Test_Drive_Date: null, Sold_Date: null }),
    'L2',
    { enquiry_outcome: 'Test Drive' },
    new Date('2026-11-20T01:00:00Z'),
    { testDriveAt: new Date('2026-11-18T00:00:00+11:00') },
  );
  assert.deepEqual(fields, { Test_Drive_Date: '2026-11-18' });
});

test('an update that writes no date changes nothing, even on an older lead with the dates out of order', async () => {
  const fields = await leadActivityDateFields(
    crm({ First_Action_Date: '2026-11-25', Test_Drive_Date: '2026-11-18', Sold_Date: null }),
    'L3',
    { customer_name: 'New Name' },
    new Date('2026-12-01T01:00:00Z'),
  );
  assert.deepEqual(fields, {});
});
