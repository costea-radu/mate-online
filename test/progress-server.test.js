// Audit SB-06 (DB-04): scorul testelor interactive se scrie doar prin server.
// D13 (3 dec. 2026): la testele Premium, scorul se acceptă de la abonați, admin și
// elevii care au primit testul ca temă cu „premium gratuit" (tokenul `grant`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ai = require('../api/_lib/ai');
const { grantValid } = require('../api/ai-score.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('grantValid: doar tokenul de temă pentru ACEST test și ACEST elev', () => {
  const orig = ai.verifyToken;
  ai.verifyToken = (t) => ({ bun: { t: 'gt', c: 'c1', u: 'u1' }, altTest: { t: 'gt', c: 'c2', u: 'u1' }, altTip: { t: 'x', c: 'c1', u: 'u1' } }[t] || null);
  try {
    assert.strictEqual(grantValid('bun', 'c1', 'u1'), true);
    assert.strictEqual(grantValid('bun', 'c1', 'u2'), false, 'alt elev');
    assert.strictEqual(grantValid('altTest', 'c1', 'u1'), false, 'alt test');
    assert.strictEqual(grantValid('altTip', 'c1', 'u1'), false, 'alt tip de token');
    assert.strictEqual(grantValid('stricat', 'c1', 'u1'), false, 'token nevalid');
    assert.strictEqual(grantValid(null, 'c1', 'u1'), false);
    assert.strictEqual(grantValid({ t: 'gt' }, 'c1', 'u1'), false, 'doar text');
  } finally { ai.verifyToken = orig; }
});

test('ai-score: regula de acces include tema cu „premium gratuit"', () => {
  const s = read('api/ai-score.js');
  assert.match(s, /!content\.is_free && !ai\.isPremium\(profile\) && !profile\.is_admin && !grantValid\(grant, content\.id, userId\)/);
});

test('InteractiveViewer nu mai scrie direct în progress; reîncearcă, apoi păstrează scorul în browser', () => {
  const v = read('src/pages/InteractiveViewer.jsx');
  assert.doesNotMatch(v, /from\('progress'\)\s*\.(upsert|insert|update|delete)\(/, 'fără scriere directă');
  assert.match(v, /for \(let incercare = 0; incercare < 3; incercare \+= 1\)/);
  assert.match(v, /if \(eroareDefinitiva\(e\?\.message\)\) \{ setSaveError\(e\.message\); return; \}/);
  assert.match(v, /pastreazaScor\(\{ contentId: item\.id, title: item\.title, score, maxScore, answers: ans, durationSec: sessionSeconds, grant \}\)/);
  assert.match(v, /durationSec: 0, duelId, partial: true, grant,/, 'și salvarea parțială trimite grantul');
  assert.match(read('src/lib/aiClient.js'), /\.\.\.\(grant \? \{ grant \} : \{\}\)/);
});

test('scorul păstrat în browser ține minte și grantul', async () => {
  const S = await import('../src/lib/scorInAsteptare.js');
  const mem = {};
  const st = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  assert.strictEqual(S.pastreazaScor({ contentId: 'c1', score: 3, maxScore: 10, grant: 'tok' }, { storage: st, now: 1_800_000_000_000 }), true);
  assert.strictEqual(S.scorPastrat({ storage: st, now: 1_800_000_000_000 }).grant, 'tok');
});
