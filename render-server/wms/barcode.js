// Barcode parsing and validation: GS1-128 (application identifiers), EAN-13/UPC-A/EAN-8 check digits, plain codes.
export function gs1Check(digits) {                       // digits without the check digit
  let s = 0; for (let i = digits.length - 1, w = 3; i >= 0; i--, w = 4 - w) s += (+digits[i]) * w;
  return (10 - (s % 10)) % 10;
}
export function validEan(code) {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  return gs1Check(code.slice(0, -1)) === +code.slice(-1);
}
const FIXED = { '00': 18, '01': 14, '02': 14, '11': 6, '13': 6, '15': 6, '17': 6, '20': 2 };
const VAR = { '10': 20, '21': 20, '37': 8, '240': 30, '400': 30 };
export function parseGs1(raw) {
  const GS = '\x1d'; let s = String(raw || '').replace(/^\]C1/, ''); const out = {}; let guard = 0;
  while (s.length && guard++ < 20) {
    let ai = null;
    for (const k of Object.keys(FIXED)) if (s.startsWith(k)) { ai = k; break; }
    if (ai) { const n = FIXED[ai]; if (s.length < ai.length + n) throw new Error('Barcode is cut short at AI ' + ai); out[ai] = s.slice(ai.length, ai.length + n); s = s.slice(ai.length + n); continue; }
    for (const k of Object.keys(VAR)) if (s.startsWith(k)) { ai = k; break; }
    if (!ai) throw new Error('Unknown application identifier near "' + s.slice(0, 4) + '"');
    s = s.slice(ai.length); const e = s.indexOf(GS); const v = e < 0 ? s : s.slice(0, e);
    if (!v.length || v.length > VAR[ai]) throw new Error('Bad length for AI ' + ai);
    out[ai] = v; s = e < 0 ? '' : s.slice(e + 1);
  }
  if (out['01'] && !validEan(out['01'])) throw new Error('GTIN check digit is wrong');
  if (out['00'] && gs1Check(out['00'].slice(0, -1)) !== +out['00'].slice(-1)) throw new Error('SSCC check digit is wrong');
  const date = (v) => v ? `20${v.slice(0, 2)}-${v.slice(2, 4)}-${v.slice(4, 6) === '00' ? '01' : v.slice(4, 6)}` : '';
  return { gtin: out['01'] || '', sscc: out['00'] || '', lot: out['10'] || '', serial: out['21'] || '', expiry: date(out['17']), best_before: date(out['15']), qty: out['37'] ? +out['37'] : null, raw: out };
}
// Resolve a scan to a kind. Products are matched by the app's own barcode/sku fields (done by the service).
export function classify(scan) {
  const t = String(scan || '').trim();
  if (!t) return { kind: 'empty' };
  if (/^\]C1|^\(?0[01]\)?\d/.test(t) && /\d{2}/.test(t) && (t.startsWith(']C1') || t.startsWith('01') || t.startsWith('00'))) {
    try { return { kind: 'gs1', ...parseGs1(t) }; } catch (e) { return { kind: 'invalid', error: e.message }; }
  }
  if (/^\d{8,14}$/.test(t)) return validEan(t) ? { kind: 'ean', code: t } : { kind: 'invalid', error: 'Check digit is wrong' };
  return { kind: 'text', code: t };
}
