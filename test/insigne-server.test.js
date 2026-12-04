// Audit SB-17 (DB-10): insignele se acordă pe server, nu din browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { acordaInsigne, REGULI } = require('../api/_lib/insigne');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function supaFals({ progres = [], avute = [] } = {}) {
  const log = [];
  return {
    log,
    from: (t) => ({
      select: () => ({ eq: async () => ({ data: t === 'progress' ? progres : avute.map((id) => ({ badge_id: id })), error: null }) }),
      upsert: async (rows, opts) => { log.push(['upsert', t, rows, opts]); return { error: null }; },
    }),
  };
}

test('prima rezolvare cu punctaj maxim → „Primul pas" și „Punctaj maxim"; cele avute nu se reacordă', async () => {
  const s1 = supaFals({ progres: [{ score: 10, max_score: 10, content: { category: 'bacalaureat' } }] });
  const noi = await acordaInsigne(s1, 'u1', { score: 10, maxScore: 10, attempts: 1, category: 'bacalaureat' });
  assert.deepStrictEqual(noi.map((b) => b.id), ['primul-exercitiu', 'punctaj-maxim']);
  const up = s1.log.find((l) => l[0] === 'upsert');
  assert.deepStrictEqual(up[3], { onConflict: 'user_id,badge_id', ignoreDuplicates: true });
  assert.ok(up[2].every((r) => r.user_id === 'u1'));
  const s2 = supaFals({ progres: [{ score: 10, max_score: 10, content: null }], avute: ['primul-exercitiu', 'punctaj-maxim'] });
  assert.deepStrictEqual(await acordaInsigne(s2, 'u1', { score: 10, maxScore: 10 }), []);
  assert.ok(!s2.log.length, 'nimic de scris');
});

test('aceleași insigne ca descrierile din src/lib/badges.js; browserul nu mai scrie în user_badges', () => {
  const b = read('src/lib/badges.js');
  const idsClient = [...b.matchAll(/\{ id: '([^']+)'[^\n]*\n?[^\n]*/g)].filter((m) => !/server: true/.test(m[0])).map((m) => m[1]);
  assert.deepStrictEqual(REGULI.map((r) => r.id).sort(), idsClient.sort());
  assert.doesNotMatch(b, /from\('user_badges'\)\.insert/);
  for (const f of ['src/pages/InteractiveViewer.jsx', 'src/components/AITutor.jsx']) assert.doesNotMatch(read(f), /awardBadges/, f);
  assert.match(read('api/ai-score.js'), /insigneLib\.acordaInsigne\(supa, userId,/);
  assert.match(read('api/ai-correct.js'), /insigneLib\.acordaInsigne\(supa, userId,/);
});
