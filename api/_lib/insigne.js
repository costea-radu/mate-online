// =====================================================================
// api/_lib/insigne.js — insignele elevilor, acordate pe server (audit SB-17, DB-10)
// Înainte le acorda browserul (src/lib/badges.js → insert în user_badges), deci
// oricine își putea scrie singur orice insignă. Acum le acordă serverul, după un
// scor salvat (api/ai-score.js — testele interactive; api/ai-correct.js — corectarea
// lucrării), cu aceleași reguli ca înainte. Descrierile pentru afișare rămân în
// src/lib/badges.js (BADGES); id-urile de aici trebuie să existe și acolo.
// Insignele „Pregătește-mă de examen" le acordă api/_lib/pregatireZilnica.js.
// =====================================================================
'use strict';

const REGULI = [
  { id: 'primul-exercitiu', icon: '🎯', name: 'Primul pas', desc: 'Ai finalizat primul exercițiu interactiv.', check: (c) => c.totals.completed >= 1 },
  { id: 'punctaj-maxim', icon: '🏆', name: 'Punctaj maxim', desc: 'Ai obținut punctajul maxim la un exercițiu.', check: (c) => c.pct >= 100 },
  { id: 'perseverent', icon: '💪', name: 'Perseverent', desc: 'Ai reluat un exercițiu până l-ai stăpânit (3+ încercări, peste 80%).', check: (c) => c.attempts >= 3 && c.pct >= 80 },
  { id: 'maraton-5', icon: '🔥', name: 'În formă', desc: 'Ai finalizat 5 exerciții interactive.', check: (c) => c.totals.completed >= 5 },
  { id: 'maraton-10', icon: '🚀', name: 'De neoprit', desc: 'Ai finalizat 10 exerciții interactive.', check: (c) => c.totals.completed >= 10 },
  { id: 'maraton-25', icon: '👑', name: 'Campion', desc: 'Ai finalizat 25 de exerciții interactive.', check: (c) => c.totals.completed >= 25 },
  { id: 'perfectionist', icon: '⭐', name: 'Perfecționist', desc: 'Punctaj maxim la 5 exerciții diferite.', check: (c) => c.totals.perfect >= 5 },
  { id: 'pregatit-bac', icon: '🎓', name: 'Pregătit de Bac', desc: '5 exerciții finalizate din secțiunea Bacalaureat.', check: (c) => (c.totals.byCategory.bacalaureat || 0) >= 5 },
  { id: 'pregatit-en', icon: '📘', name: 'Pregătit de Evaluare', desc: '5 exerciții finalizate din secțiunea Evaluare Națională.', check: (c) => (c.totals.byCategory['evaluare-nationala'] || 0) >= 5 },
];

// Verifică și acordă insignele noi după un scor salvat. Nu aruncă niciodată:
// o insignă ratată nu are voie să strice salvarea scorului.
// → lista insignelor proaspăt câștigate: [{ id, icon, name, desc }] (posibil goală)
async function acordaInsigne(supa, userId, { score = 0, maxScore = 0, attempts = 1, category = null } = {}) {
  if (!userId) return [];
  try {
    const { data: prog, error } = await supa.from('progress')
      .select('score, max_score, content:content_id ( category )').eq('user_id', userId);
    if (error) return [];
    const rows = prog || [];
    const byCategory = {};
    let perfect = 0;
    for (const r of rows) {
      const cat = r.content && r.content.category;
      if (cat) byCategory[cat] = (byCategory[cat] || 0) + 1;
      if (r.max_score > 0 && r.score >= r.max_score) perfect++;
    }
    const ctx = {
      pct: maxScore > 0 ? Math.round((score / maxScore) * 100) : 0,
      attempts: attempts || 1,
      category,
      totals: { completed: rows.length, perfect, byCategory },
    };
    const candidate = REGULI.filter((b) => { try { return b.check(ctx); } catch { return false; } });
    if (!candidate.length) return [];
    const { data: have, error: haveErr } = await supa.from('user_badges').select('badge_id').eq('user_id', userId);
    if (haveErr) return [];
    const avute = new Set((have || []).map((b) => b.badge_id));
    const noi = candidate.filter((b) => !avute.has(b.id));
    if (!noi.length) return [];
    const { error: insErr } = await supa.from('user_badges')
      .upsert(noi.map((b) => ({ user_id: userId, badge_id: b.id, name: b.name, icon: b.icon })), { onConflict: 'user_id,badge_id', ignoreDuplicates: true });
    if (insErr) return [];
    return noi.map(({ id, icon, name, desc }) => ({ id, icon, name, desc }));
  } catch {
    return [];
  }
}

module.exports = { REGULI, acordaInsigne };
