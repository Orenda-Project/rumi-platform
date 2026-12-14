/**
 * WhatsApp webhook signature must be checked over the exact bytes Meta sent.
 *
 * Meta signs its raw request body, and that body escapes "/" (e.g. a voice
 * note's "audio\/ogg") and non-ASCII text ("ا"). Re-serialising the parsed
 * body with JSON.stringify drops those escapes, so the HMAC no longer matches
 * and every voice note, image, document and Urdu/emoji message is rejected
 * with 401 once APP_SECRET is set. Plain ASCII text happens to survive, which
 * is why the bug hides behind a "Hi" smoke test.
 *
 * The production app parses JSON globally (bot/whatsapp-bot.js) BEFORE the
 * WhatsApp router runs, so both parsers must keep the raw bytes.
 */

const http = require('http');
const crypto = require('crypto');
const express = require('express');

jest.mock('../../bot/shared/services/whatsapp.service', () => ({
  sendReaction: jest.fn().mockResolvedValue({ success: true }),
  showTypingIndicator: jest.fn().mockResolvedValue({ success: true }),
  sendMessage: jest.fn().mockResolvedValue({ success: true }),
}));
// Keep Redis out of this test: the session service connects on require.
jest.mock('../../bot/shared/services/session.service', () => ({
  isProcessed: jest.fn().mockResolvedValue(false),
  markAsProcessed: jest.fn().mockResolvedValue(undefined),
  getReactionEmoji: jest.fn().mockReturnValue('❤️'),
}));
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const { createWhatsAppRouter, captureRawBody } = require('../../bot/gateway/adapters/whatsapp');

const APP_SECRET = 'test-app-secret';

// Exactly how Meta serialises a voice note: escaped slash in mime_type,
// \u-escaped non-ASCII in the contact name.
const VOICE_NOTE_RAW =
  '{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[{"field":"messages",' +
  '"value":{"messaging_product":"whatsapp","metadata":{"display_phone_number":"1","phone_number_id":"PNID"},' +
  '"contacts":[{"profile":{"name":"\\u0627\\u0645\\u0646\\u06c1"},"wa_id":"923001234567"}],' +
  '"messages":[{"from":"923001234567","id":"wamid.VOICE1","timestamp":"1796981748","type":"audio",' +
  '"audio":{"mime_type":"audio\\/ogg; codecs=opus","sha256":"abc","id":"MEDIA1","voice":true}}]}}]}]}';

function sign(raw, secret = APP_SECRET) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(Buffer.from(raw, 'utf8')).digest('hex');
}

function post(port, raw, signature) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/webhook',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(raw),
          'x-hub-signature-256': signature,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on('error', reject);
    req.end(raw);
  });
}

// Accept every well-formed message so the test isolates the signature check
// from phone-number, test-number and 24-hour-window filtering.
const acceptAllValidators = {
  validateWebhookStatus: () => null,
  validateWebhookMessage: (req) => {
    const value = req.body.entry[0].changes[0].value;
    const message = value.messages[0];
    return {
      entry: req.body.entry[0],
      message,
      from: message.from,
      messageType: message.type,
      messageTimestamp: message.timestamp,
      phoneNumberId: value.metadata.phone_number_id,
    };
  },
  isOurPhoneNumber: () => true,
  isTestWebhook: () => false,
  isTestPhoneNumber: () => false,
  isWithin24Hours: () => true,
};

function startApp({ globalParser }) {
  const dispatch = jest.fn((req, res) => res.status(200).send('EVENT_RECEIVED'));
  const app = express();
  if (globalParser) globalParser(app);
  app.use('/webhook', createWhatsAppRouter({
    dispatch,
    appSecret: APP_SECRET,
    encapsulateIngress: false,
    validatorsUtil: acceptAllValidators,
  }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, dispatch }));
  });
}

describe('WhatsApp webhook signature uses the raw request bytes', () => {
  let ctx;

  afterEach(async () => {
    if (ctx) await new Promise((r) => ctx.server.close(r));
    ctx = null;
  });

  test('the payload really differs from its re-serialised form (guards the fixture)', () => {
    expect(JSON.stringify(JSON.parse(VOICE_NOTE_RAW))).not.toBe(VOICE_NOTE_RAW);
  });

  test('accepts a correctly signed voice note behind the app-wide JSON parser (production setup)', async () => {
    ctx = await startApp({ globalParser: (app) => app.use(express.json({ verify: captureRawBody })) });

    const res = await post(ctx.port, VOICE_NOTE_RAW, sign(VOICE_NOTE_RAW));

    expect(res.status).toBe(200);
    expect(ctx.dispatch).toHaveBeenCalledTimes(1);
  });

  test('accepts a correctly signed voice note when the router parses the body itself', async () => {
    ctx = await startApp({ globalParser: null });

    const res = await post(ctx.port, VOICE_NOTE_RAW, sign(VOICE_NOTE_RAW));

    expect(res.status).toBe(200);
    expect(ctx.dispatch).toHaveBeenCalledTimes(1);
  });

  test('still rejects a voice note signed with the wrong secret', async () => {
    ctx = await startApp({ globalParser: (app) => app.use(express.json({ verify: captureRawBody })) });

    const res = await post(ctx.port, VOICE_NOTE_RAW, sign(VOICE_NOTE_RAW, 'wrong-secret'));

    expect(res.status).toBe(401);
    expect(ctx.dispatch).not.toHaveBeenCalled();
  });

  test('still rejects a body tampered with after signing', async () => {
    ctx = await startApp({ globalParser: (app) => app.use(express.json({ verify: captureRawBody })) });
    const tampered = VOICE_NOTE_RAW.replace('MEDIA1', 'MEDIA2');

    const res = await post(ctx.port, tampered, sign(VOICE_NOTE_RAW));

    expect(res.status).toBe(401);
    expect(ctx.dispatch).not.toHaveBeenCalled();
  });
});
