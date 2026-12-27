import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { validSignature, toKobo, payUrlOk, successFrom } from './paystack.js';

test('signature matches Node HMAC-SHA512', async () => {
  const body = '{"event":"charge.success"}', secret = 'sk_test_x';
  const sig = crypto.createHmac('sha512', secret).update(body).digest('hex');
  assert.equal(await validSignature(secret, body, sig), true);
  assert.equal(await validSignature(secret, body, sig.toUpperCase()), true);
  assert.equal(await validSignature(secret, body + ' ', sig), false);
  assert.equal(await validSignature('other', body, sig), false);
  assert.equal(await validSignature(secret, body, ''), false);
  assert.equal(await validSignature('', body, sig), false);
});
test('kobo rounding', () => { assert.equal(toKobo(18500), 1850000); assert.equal(toKobo(19.99), 1999); assert.equal(toKobo('0.1'), 10); });
test('payment url must be on paystack', () => {
  assert.equal(payUrlOk('https://checkout.paystack.com/abc'), true);
  assert.equal(payUrlOk('https://evil.example/https://checkout.paystack.com/'), false);
  assert.equal(payUrlOk('http://checkout.paystack.com/x'), false);
  assert.equal(payUrlOk(undefined), false);
});
test('only a good charge.success becomes a payment', () => {
  const ok = { event: 'charge.success', data: { reference: 'WEB-000001-1', amount: 1850000, currency: 'NGN', status: 'success', metadata: { order_no: 'WEB-000001' } } };
  assert.deepEqual(successFrom(ok), { order_no: 'WEB-000001', ref: 'WEB-000001-1', kobo: 1850000 });
  assert.equal(successFrom({ ...ok, event: 'charge.failed' }), null);
  assert.equal(successFrom({ ...ok, data: { ...ok.data, status: 'failed' } }), null);
  assert.equal(successFrom({ ...ok, data: { ...ok.data, currency: 'USD' } }), null);
  assert.equal(successFrom({ ...ok, data: { ...ok.data, amount: '1850000' } }), null);
  assert.equal(successFrom({ ...ok, data: { ...ok.data, metadata: { order_no: "x'; drop" } } }), null);
  assert.equal(successFrom({ ...ok, data: { ...ok.data, metadata: null } }), null);
  assert.equal(successFrom(null), null);
});
