// Code 128 (subsets B and C, GS1-128 with FNC1) encoder, and ZPL / SVG label builders. Pure functions, no dependencies.
// The pattern table was generated from a reference library and is checked against it in test/wms_gaps.test.mjs.
export const PATTERNS = ['11011001100','11001101100','11001100110','10010011000','10010001100','10001001100','10011001000','10011000100','10001100100','11001001000','11001000100','11000100100','10110011100','10011011100','10011001110','10111001100','10011101100','10011100110','11001110010','11001011100','11001001110','11011100100','11001110100','11101101110','11101001100','11100101100','11100100110','11101100100','11100110100','11100110010','11011011000','11011000110','11000110110','10100011000','10001011000','10001000110','10110001000','10001101000','10001100010','11010001000','11000101000','11000100010','10110111000','10110001110','10001101110','10111011000','10111000110','10001110110','11101110110','11010001110','11000101110','11011101000','11011100010','11011101110','11101011000','11101000110','11100010110','11101101000','11101100010','11100011010','11101111010','11001000010','11110001010','10100110000','10100001100','10010110000','10010000110','10000101100','10000100110','10110010000','10110000100','10011010000','10011000010','10000110100','10000110010','11000010010','11001010000','11110111010','11000010100','10001111010','10100111100','10010111100','10010011110','10111100100','10011110100','10011110010','11110100100','11110010100','11110010010','11011011110','11011110110','11110110110','10101111000','10100011110','10001011110','10111101000','10111100010','11110101000','11110100010','10111011110','10111101110','11101011110','11110101110','11010000100','11010010000','11010011100'];
export const STOP = '1100011101011';
const START_B = 104, START_C = 105, CODE_C = 99, CODE_B = 100, FNC1 = 102;
// values: array of code values (without start and checksum). Returns the module string (1 = bar).
export function modules(values, start) {
  let sum = start; values.forEach((v, i) => { sum += v * (i + 1); });
  return [start, ...values, sum % 103].map((v) => PATTERNS[v]).join('') + STOP;
}
// Plain text. Digits-only strings of even length (4 or more) use the compact subset C.
export function code128(text) {
  const s = String(text);
  if (!s.length || s.length > 48) throw new Error('A barcode needs 1 to 48 characters');
  if (!/^[\x20-\x7e]+$/.test(s)) throw new Error('Barcodes can only hold plain printable characters');
  if (/^\d+$/.test(s) && s.length % 2 === 0 && s.length >= 4) { const v = []; for (let i = 0; i < s.length; i += 2) v.push(+s.slice(i, i + 2)); return modules(v, START_C); }
  return modules([...s].map((c) => c.charCodeAt(0) - 32), START_B);
}
// GS1-128 for fixed-length numeric data such as an SSCC: (00) + 18 digits.
export function gs1Numeric(digits) {
  if (!/^\d+$/.test(digits) || digits.length % 2) throw new Error('GS1 numeric data needs an even number of digits');
  const v = [FNC1]; for (let i = 0; i < digits.length; i += 2) v.push(+digits.slice(i, i + 2)); return modules(v, START_C);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// SVG with a quiet zone of 10 modules each side.
export function svg(mods, { module = 2, height = 70, text = '', title = '' } = {}) {
  const w = (mods.length + 20) * module; let x = 10 * module, bars = '';
  for (let i = 0; i < mods.length;) { if (mods[i] === '1') { let j = i; while (mods[j] === '1') j++; bars += `<rect x="${x + i * module}" y="0" width="${(j - i) * module}" height="${height}"/>`; i = j; } else i++; }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${height + 22}" width="${w}" height="${height + 22}" role="img" aria-label="${esc(title || text)}"><rect width="${w}" height="${height + 22}" fill="#fff"/><g fill="#000">${bars}</g><text x="${w / 2}" y="${height + 17}" text-anchor="middle" font-family="monospace" font-size="14">${esc(text)}</text></svg>`;
}
// ZPL for a Zebra-type printer, 10 x 6 cm label at 203 dpi. Text is stripped of characters that ZPL treats as commands.
const z = (s) => String(s).replace(/[\^~\\]/g, ' ').slice(0, 60);
export function zpl({ title = '', lines = [], code = '', gs1 = '', human = '' }) {
  const out = ['^XA', '^CI28', '^PW800', '^LL480', '^FO30,25^A0N,42,42^FD' + z(title) + '^FS'];
  lines.slice(0, 4).forEach((l, i) => out.push('^FO30,' + (85 + i * 38) + '^A0N,30,30^FD' + z(l) + '^FS'));
  if (gs1) out.push('^FO60,260^BY3^BCN,120,N,N,N,N^FD>;>8' + gs1 + '^FS');       // >; starts subset C, >8 is FNC1
  else if (code) out.push('^FO60,260^BY3^BCN,120,N,N,N,N^FD' + z(code) + '^FS');
  out.push('^FO60,395^A0N,34,34^FD' + z(human || gs1 || code) + '^FS', '^XZ');
  return out.join('\n');
}
