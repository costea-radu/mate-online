// Audit SB-04 (API-01): serverul folosește PDF-uri din Storage doar prin api/_lib/pdfRef.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ownPdfRef, libraryPdfRef, PDF_BUCKET } = require('../api/_lib/pdfRef');

const U = '11111111-2222-3333-4444-555555555555';
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const refuza = (fn, msg) => assert.throws(fn, (e) => e.status === 400 && e.code === 'PDF_REF_INVALID', msg);

test('ownPdfRef: acceptă doar căi din dosarul proprietarului, în personal-pdfs', () => {
  assert.deepStrictEqual(ownPdfRef({ pdfPath: `${U}/123_ab.pdf`, bucket: 'personal-pdfs' }, U), { bucket: PDF_BUCKET, path: `${U}/123_ab.pdf` });
  assert.deepStrictEqual(ownPdfRef({ pdfPath: `${U}/fisiere-model/a.pdf` }, U), { bucket: PDF_BUCKET, path: `${U}/fisiere-model/a.pdf` });
  refuza(() => ownPdfRef({ pdfPath: 'alt/123.pdf' }, U), 'alt utilizator');
  refuza(() => ownPdfRef({ pdfPath: `${U}x/123.pdf` }, U), 'prefix asemănător');
  refuza(() => ownPdfRef({ pdfPath: `${U}/123.pdf`, bucket: 'content-files' }, U), 'alt bucket');
  refuza(() => ownPdfRef({ pdfPath: `${U}/123.pdf`, bucket: '' }, U), 'bucket gol');
  refuza(() => ownPdfRef({ pdfPath: `${U}/../alt/1.pdf` }, U), '..');
  refuza(() => ownPdfRef({ pdfPath: `/${U}/1.pdf` }, U), '/ la început');
  refuza(() => ownPdfRef({ pdfPath: `${U}\\1.pdf` }, U), 'backslash');
  refuza(() => ownPdfRef({ pdfPath: `${U}/` }, U), 'doar dosarul');
  refuza(() => ownPdfRef({}, U), 'cale lipsă');
  refuza(() => ownPdfRef({ pdfPath: 42 }, U), 'cale care nu e text');
  refuza(() => ownPdfRef({ pdfPath: `${U}/${'a'.repeat(300)}.pdf` }, U), 'cale prea lungă');
  refuza(() => ownPdfRef({ pdfPath: `${U}/1.pdf` }, null), 'fără proprietar');
  refuza(() => ownPdfRef(null, U), 'fără payload');
});

test('libraryPdfRef: acceptă doar copiile din public-library/', () => {
  assert.deepStrictEqual(libraryPdfRef({ pdfPath: 'public-library/1_ab.pdf', bucket: 'personal-pdfs' }), { bucket: PDF_BUCKET, path: 'public-library/1_ab.pdf' });
  assert.deepStrictEqual(libraryPdfRef({ pdfPath: 'public-library/1_ab.pdf' }), { bucket: PDF_BUCKET, path: 'public-library/1_ab.pdf' });
  refuza(() => libraryPdfRef({ pdfPath: `${U}/1.pdf` }), 'fișier privat');
  refuza(() => libraryPdfRef({ pdfPath: 'public-library/1.pdf', bucket: 'content-files' }), 'alt bucket');
  refuza(() => libraryPdfRef({ pdfPath: 'public-library/../x/1.pdf' }), '..');
  refuza(() => libraryPdfRef({ pdfPath: 'public-library/' }), 'doar prefixul');
  refuza(() => libraryPdfRef({ pdfPath: '/public-library/1.pdf' }), '/ la început');
});

test('API-ul nu mai ia bucketul sau calea PDF-ului direct din payload (audit SB-04)', () => {
  for (const f of ['api/_lib/catalog.js', 'api/ai-pdf-context.js', 'api/ai-public.js']) {
    const s = read(f);
    assert.match(s, /require\('\.\/(_lib\/)?pdfRef'\)/, `${f} folosește pdfRef`);
    assert.doesNotMatch(s, /\.bucket \|\| 'personal-pdfs'/, `${f}: fără bucket din payload`);
    assert.doesNotMatch(s, /\.(download|createSignedUrl|remove)\(\[?\s*(p|payload|data\.payload|row\.payload)\??\.pdfPath/, `${f}: fără cale din payload`);
  }
});

test('downloadLibraryPdf: doar materialele PDF și doar copiile din public-library/ (audit SB-04)', async () => {
  const { downloadLibraryPdf } = require('../api/ai-pdf-context.js');
  const calls = [];
  const supa = { storage: { from: (b) => ({ download: async (p) => { calls.push([b, p]); return { data: { arrayBuffer: async () => new ArrayBuffer(4) }, error: null }; } }) } };
  await assert.rejects(downloadLibraryPdf(supa, { kind: 'interactive', payload: { pdfPath: 'public-library/a.pdf' } }), /nu conține un PDF/);
  await assert.rejects(downloadLibraryPdf(supa, { kind: 'pdf', payload: { pdfPath: 'u1/a.pdf' } }), (e) => e.status === 400);
  await assert.rejects(downloadLibraryPdf(supa, { kind: 'pdf', payload: { pdfPath: 'public-library/a.pdf', bucket: 'content-files' } }), (e) => e.status === 400);
  assert.deepStrictEqual(calls, [], 'nicio descărcare pentru referințele refuzate');
  const buf = await downloadLibraryPdf(supa, { kind: 'pdf', payload: { pdfPath: 'public-library/a.pdf', bucket: 'personal-pdfs' } });
  assert.strictEqual(buf.length, 4);
  assert.deepStrictEqual(calls, [['personal-pdfs', 'public-library/a.pdf']]);
});
