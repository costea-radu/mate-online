// Audit SB-18 (COST-04): plafonul pentru joburile AI automate (decizia D17: 20 lei pe zi, 200 pe lună).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../api/_lib/plafonSistem');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const M = (lei) => Math.round(lei * 1e6);

// supabase fals: app_settings (pragul), rpc ai_cost_automat (costul), ai_cost_alerts (cheia day+kind), ai_usage
function supaFals({ prag = { zi_lei: 20, luna_lei: 200 }, cost = {}, rpcEroare = null } = {}) {
  const log = { rpc: 0, alerte: [], usage: [] };
  const chei = new Set();
  const c = { automat_zi: 0, automat_luna: 0, total_zi: 0, total_luna: 0, ...cost };
  return {
    log,
    rpc: async () => { log.rpc++; return rpcEroare ? { data: null, error: { message: rpcEroare } } : { data: [c], error: null }; },
    from: (t) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: prag === null ? null : { value: prag }, error: null }) }) }),
      insert: async (row) => {
        if (t === 'ai_cost_alerts') {
          const k = `${row.day}|${row.kind}`;
          if (chei.has(k)) return { error: { message: 'duplicate key value violates unique constraint "ai_cost_alerts_pkey"' } };
          chei.add(k); log.alerte.push(row); return { error: null };
        }
        if (t === 'ai_usage') log.usage.push(row);
        return { error: null };
      },
      delete: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
    }),
  };
}

test('sub prag: jobul rulează (T-18.2); costul se citește cel mult o dată pe minut', async () => {
  P._intern.reset();
  const s = supaFals({ cost: { automat_zi: M(3), automat_luna: M(40), total_zi: M(4), total_luna: M(60) } });
  let apeluri = 0;
  const r = await P.ruleaza(s, 'ai-pregen', async () => { apeluri++; return { pregenerated: 2 }; });
  assert.deepStrictEqual(r, { pregenerated: 2 });
  assert.strictEqual(apeluri, 1);
  await P.stare(s);
  assert.strictEqual(s.log.rpc, 1, 'a doua citire vine din cache');
  assert.strictEqual(s.log.alerte.length, 0);
});

test('pragul 0: niciun apel la model și o singură alertă pe zi (T-18.1)', async () => {
  P._intern.reset();
  const s = supaFals({ prag: { zi_lei: 0, luna_lei: 0 } });
  let apeluri = 0;
  const r1 = await P.ruleaza(s, 'ai-pregen', async () => { apeluri++; });
  const r2 = await P.ruleaza(s, 'live-lectie', async () => { apeluri++; });
  assert.strictEqual(apeluri, 0);
  assert.strictEqual(r1.oprit, true);
  assert.strictEqual(r2.oprit, true);
  assert.match(r1.plafon, /Plafonul (lunar|zilnic) pentru joburile AI automate e atins/);
  assert.strictEqual(s.log.alerte.length, 1, 'alerta zilei se scrie o singură dată');
  assert.match(s.log.alerte[0].kind, /^plafon_sistem_(zi|luna)$/);
  assert.match(s.log.alerte[0].day, /^\d{4}-\d{2}-\d{2}$/);
});

test('pragul zilnic și cel lunar (D17); pragul lipsă sau greșit → 20 / 200 lei', async () => {
  P._intern.reset();
  let st = await P.stare(supaFals({ cost: { automat_zi: M(20.01), automat_luna: M(150) } }));
  assert.strictEqual(st.depasit, 'zi');
  P._intern.reset();
  st = await P.stare(supaFals({ cost: { automat_zi: M(1), automat_luna: M(200) } }));
  assert.strictEqual(st.depasit, 'luna');
  P._intern.reset();
  st = await P.stare(supaFals({ prag: null, cost: { automat_zi: M(19.99), automat_luna: M(199) } }));
  assert.deepStrictEqual(st.prag, { zi_lei: 20, luna_lei: 200 });
  assert.strictEqual(st.ok, true);
  assert.deepStrictEqual(P.pragDin({ zi_lei: '35', luna_lei: -1 }), { zi_lei: 35, luna_lei: 200 });
});

test('costul nu se poate citi → joburile merg ca înainte, fără alertă', async () => {
  P._intern.reset();
  const s = supaFals({ rpcEroare: 'function ai_cost_automat() does not exist' });
  let apeluri = 0;
  await P.ruleaza(s, 'ai-pregen', async () => { apeluri++; });
  assert.strictEqual(apeluri, 1);
  assert.strictEqual(s.log.alerte.length, 0);
});

test('vocea lecțiilor intră în evidența costurilor (T-18.4)', async () => {
  P._intern.reset();
  const s = supaFals();
  assert.strictEqual(await P.noteazaCost(s, 'live-voce', 123456), true);
  assert.strictEqual(await P.noteazaCost(s, 'live-voce', 0), false);
  assert.strictEqual(await P.noteazaCost(s, 'live-voce', undefined), false);
  assert.deepStrictEqual(s.log.usage, [{ user_id: null, endpoint: 'live-voce', tokens_in: 0, tokens_out: 0, model: 'tts', cost_micro: 123456 }]);
  const live = read('api/live.js');
  assert.strictEqual((live.match(/plafonSistem\.noteazaCost\(supa, 'live-voce', r\.cost\)/g) || []).length, 2, 'ambele treceri de voce din prepareLesson');
});

test('raportul zilnic arată separat „automat" și „utilizatori" (T-18.3)', async () => {
  P._intern.reset();
  const html = await P.rezumatHtml(supaFals({ cost: { automat_zi: M(2.5), automat_luna: M(30), total_zi: M(3), total_luna: M(41) } }));
  assert.match(html, /Automat \(fără utilizator\)/);
  assert.match(html, /Utilizatori/);
  assert.match(html, /2,50 lei/);
  assert.match(html, /11,00 lei/);
  assert.match(read('api/_lib/costwatch.js'), /plafonSistem\.rezumatHtml\(supa\)/);
});

test('joburile automate trec prin plafon; ce cere un elev acum, nu', () => {
  const ingest = read('api/ai-ingest.js');
  const v = ingest.indexOf("plafonSistem.verifica(supa, 'ai-pregen')");
  assert.ok(v > 0 && v < ingest.indexOf('pregen.processBatch(supa);'), 'cronul: plafonul înaintea pre-generării');
  assert.match(ingest, /if \(!plafon\.ok\) \{ note = plafonSistem\.motiv\(plafon\); break; \}/);
  const live = read('api/live.js');
  const cron = live.slice(live.indexOf('async function cron('));
  assert.match(cron, /const plafon = await plafonSistem\.verifica\(supa, 'live-lectie'\);/);
  assert.match(cron, /if \(plafon\.ok && Date\.now\(\) - t0 < budget - 30000\) report\.qa = await qaCron\(/);
  const i = live.indexOf('async function prepare(req, res, supa)');
  assert.ok(i > 0);
  assert.doesNotMatch(live.slice(i, live.indexOf('\n}', i)), /plafonSistem/, 'sala de așteptare nu e oprită de plafon');
});
