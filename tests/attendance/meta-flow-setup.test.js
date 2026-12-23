/**
 * The native WhatsApp Flow (Meta Cloud API) for class setup.
 *
 * Its endpoint writes the class and every student while the form is open, so the
 * completion message carries only {list_id, class_display, ...}. The edit-class
 * Flow completes with the same shape. The text version of the Flow (linked
 * devices) still submits everything at once, and must keep working.
 */

const fs = require('fs');
const path = require('path');
const { createAttendanceDb } = require('./_helpers/attendance-db');

let mockDb;
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t) => mockDb.client.from(t) }) }));
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const AttendanceFlowHandler = require('../../bot/shared/handlers/attendance-flow.handler');
const SetupEndpoint = require('../../bot/shared/routes/attendance-setup-endpoint');
const { detectFlowType } = require('../../bot/shared/utils/flow-type-detector');

const FLOW_JSON = JSON.parse(fs.readFileSync(
  path.join(__dirname, '../../docs/flows/attendance-setup-flow.json'), 'utf8',
));

const reply = (json) => ({ interactive: { nfm_reply: { response_json: JSON.stringify(json) } } });
const submit = (json, userId = 'u1') => AttendanceFlowHandler.handleSetupFlowSubmission(reply(json), '15550100', userId);

beforeEach(() => {
  mockDb = createAttendanceDb({
    student_lists: [{ id: 'L1', user_id: 'u1', class_name: '5', section: 'A', is_active: true }],
    students: [
      { id: 'k1', list_id: 'L1', roll_number: 1, student_name: 'Dana Lee', is_active: true },
      { id: 'k2', list_id: 'L1', roll_number: 2, student_name: 'Sam Roe', is_active: true },
      { id: 'k3', list_id: 'L1', roll_number: 3, student_name: 'Left School', is_active: false },
    ],
  });
});

describe('completing the form', () => {
  it('accepts exactly what the endpoint sends on Finish', async () => {
    const done = await SetupEndpoint.handleSetupDataExchange('u1', 'ADD_STUDENT', {
      _action: 'done', _list_id: 'L1', _class_display: '5 - A',
    });
    const { params } = done.data.extension_message_response;

    expect(detectFlowType(params)).toBe('attendance_setup');
    expect(await submit(params)).toEqual({
      success: true, listId: 'L1', className: '5', section: 'A', studentCount: 2,
    });
  });

  it('refuses a class that belongs to someone else', async () => {
    const result = await submit({ list_id: 'L1', class_display: '5 - A' }, 'u2');
    expect(result.success).toBe(false);
  });

  it('refuses a class that does not exist', async () => {
    const result = await submit({ list_id: 'nope', class_display: '5 - A' });
    expect(result.success).toBe(false);
  });

  it('still rejects a submission with neither a saved class nor the fields to make one', async () => {
    expect(await submit({ class_name: '5' })).toEqual({ success: false, error: 'Invalid flow response' });
  });
});

describe('the Flow JSON', () => {
  const texts = [];
  (function walk(node) {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      if (typeof node.text === 'string') texts.push(node.text);
      Object.values(node).forEach(walk);
    }
  }(FLOW_JSON.screens));

  it('never mixes words and ${data.*} in one text, which WhatsApp shows literally', () => {
    const mixed = texts.filter((t) => t.includes('${') && !/^\$\{data\.\w+\}$/.test(t));
    expect(mixed).toEqual([]);
  });

  it('declares every ${data.*} it uses, and the endpoint sends it', async () => {
    const screen = (id) => FLOW_JSON.screens.find((s) => s.id === id);
    const exchange = (_action) => SetupEndpoint.handleSetupDataExchange('u1', 'ADD_STUDENT', {
      _action, _list_id: 'L1', _class_display: '5 - A', first_name: '', last_name: '',
    });
    expect(screen('ADD_STUDENT').data.class_info.type).toBe('string');
    expect(screen('SUCCESS').data.success_message.type).toBe('string');
    expect((await exchange('add')).data.class_info).toContain('5 - A');
    expect((await exchange('done')).data.success_message).toContain('2 students');
  });
});
