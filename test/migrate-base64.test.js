// Audit SB-07 (DB-14): mutarea PDF-urilor base64 din ai_personal_items în Storage.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ownPdfRef } = require('../api/_lib/pdfRef');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('scriptul de mutare: calea respectă SB-04, payload-ul pierde base64-ul', async () => {
  const M = await import('../scripts/migrate-base64-pdfs.mjs');
  const row = { id: 'i1', user_id: '1ead88d6-a22a-409a-9502-8962b8507416' };
  const cale = M.caleMutata(row);
  assert.strictEqual(cale, '1ead88d6-a22a-409a-9502-8962b8507416/migrat-i1.pdf');
  assert.deepStrictEqual(ownPdfRef({ pdfPath: cale, bucket: M.BUCKET }, row.user_id), { bucket: 'personal-pdfs', path: cale });
  assert.deepStrictEqual(M.payloadMutat({ pdfBase64: 'xx', sources: [1], text: 't' }, cale), { sources: [1], text: 't', pdfPath: cale, bucket: 'personal-pdfs' });
  const pdf = Buffer.from('%PDF-1.4 test');
  assert.strictEqual(M.octetiPdf(pdf.toString('base64')).toString('latin1'), '%PDF-1.4 test');
  assert.strictEqual(M.octetiPdf('data:application/pdf;base64,' + pdf.toString('base64')).length, pdf.length);
  assert.throws(() => M.octetiPdf(Buffer.from('nu e pdf').toString('base64')), /nu e un PDF/);
  assert.throws(() => M.octetiPdf(''), /nu e un PDF/);
});

test('scriptul afișează doar, dacă nu primește --aplica; clientul nu mai scrie PDF-uri base64', () => {
  const s = read('scripts/migrate-base64-pdfs.mjs');
  assert.match(s, /const aplica = process\.argv\.includes\('--aplica'\);/);
  assert.match(s, /if \(!aplica\) continue;/);
  const c = read('src/lib/aiClient.js');
  assert.doesNotMatch(c, /pdfBase64: b64/, 'fără base64 nou în ai_personal_items');
});
