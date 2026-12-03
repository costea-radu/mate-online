// Audit SB-11 (DB-07, API-02): bucketul `discussions` și fișierele rezolvărilor.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const URL_PUB = (b, p) => `https://x.supabase.co/storage/v1/object/public/${b}/${p}`;

function supaFals() {
  const log = [];
  return {
    log,
    from: (t) => ({ insert: (rand) => ({ select: () => ({ single: async () => { log.push(['insert', t, rand]); return { data: { id: 'r1', ...rand }, error: null }; } }) }) }),
    storage: {
      from: (b) => ({
        copy: async (src, dst, opts) => { log.push(['copy', b, src, opts && opts.destinationBucket]); return { data: {}, error: null }; },
        getPublicUrl: (p) => ({ data: { publicUrl: URL_PUB(b, p) } }),
        remove: async (ps) => { log.push(['remove', b, ps]); return { data: null, error: null }; },
      }),
    },
  };
}

test('rezolvarea Premium ajunge în bucketul privat, cea gratuită în content-files-free; copia din discussions se șterge', async () => {
  const supa = supaFals();
  const http = require('../api/_lib/http');
  http.authUser = async () => 'admin1';
  http.requireAdmin = async () => true;
  http.admin = () => supa;
  const handler = require('../api/rezolvari-admin.js');
  const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {}, end() {} };
  await handler({ method: 'POST', headers: { authorization: 'Bearer x' }, body: { action: 'create', data: { title: 'R', type: 'pdf', is_free: false, file_url: URL_PUB('discussions', 'rezolvari/1_r.pdf') } } }, res);
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(supa.log.find((l) => l[0] === 'copy'), ['copy', 'discussions', 'rezolvari/1_r.pdf', 'content-files']);
  assert.strictEqual(supa.log.find((l) => l[0] === 'insert')[2].file_url, URL_PUB('content-files', 'rezolvari/1_r.pdf'));
  assert.deepStrictEqual(supa.log.find((l) => l[0] === 'remove'), ['remove', 'discussions', ['rezolvari/1_r.pdf']]);

  const { mutaInBucketulPotrivit } = handler;
  const s2 = supaFals();
  const m = await mutaInBucketulPotrivit(s2, { type: 'image', is_free: true, file_url: URL_PUB('discussions', 'rezolvari/2.jpg') });
  assert.strictEqual(m.newUrl, URL_PUB('content-files-free', 'rezolvari/2.jpg'));
  assert.strictEqual(await mutaInBucketulPotrivit(s2, { type: 'pdf', is_free: true, file_url: URL_PUB('content-files-free', 'rezolvari/3.pdf') }), null, 'e deja unde trebuie');
  assert.strictEqual(await mutaInBucketulPotrivit(s2, { type: 'video', is_free: false, file_url: 'https://youtu.be/x' }), null, 'videoclipurile nu au fișier');
});

test('forumul acceptă doar imagini JPG/PNG/WebP sau PDF de cel mult 10 MB, ca bucketul', () => {
  const d = read('src/components/Discussions.jsx');
  assert.match(d, /const TIPURI_ATASAMENT = \['image\/jpeg', 'image\/png', 'image\/webp', 'application\/pdf'\];/);
  assert.match(d, /const MAX_ATASAMENT = 10 \* 1024 \* 1024;/);
  assert.match(d, /accept="image\/jpeg,image\/png,image\/webp,\.pdf"/);
  assert.match(d, /const path = `\$\{userId\}\/\$\{Date\.now\(\)\}_\$\{file\.name\}`;/, 'urcarea rămâne în dosarul propriu');
});
