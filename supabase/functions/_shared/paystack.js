// Pure helpers for the Paystack functions. No network: tested with `node --test` (paystack.test.mjs).
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function hmacSha512Hex(secret, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export async function validSignature(secret, rawBody, header) {
  if (!secret || !header) return false;
  return safeEqual(await hmacSha512Hex(secret, rawBody), String(header).toLowerCase());
}
// Amount in kobo for an order total (naira with up to 2 decimals).
export const toKobo = (total) => Math.round(Number(total) * 100);
// Only these hosts may receive the customer after we start a payment.
export const payUrlOk = (u) => /^https:\/\/(checkout\.paystack\.com|paystack\.com)\//.test(String(u || ''));
// Decide what to do with a verified Paystack event. Returns {order_no, ref, kobo} or null.
export function successFrom(event) {
  if (!event || event.event !== 'charge.success' || !event.data) return null;
  const d = event.data;
  const order_no = d.metadata && typeof d.metadata.order_no === 'string' ? d.metadata.order_no : '';
  if (!/^WEB-\d{6,}$/.test(order_no) || typeof d.reference !== 'string' || !Number.isInteger(d.amount) || d.currency !== 'NGN' || d.status !== 'success') return null;
  return { order_no, ref: d.reference, kobo: d.amount };
}
