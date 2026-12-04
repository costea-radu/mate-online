// =====================================================================
// api/ai-score.js — salvarea scorului unui test interactiv, VERIFICAT pe server
// (Etapa 3 din AUDIT_AGENTI_AI.md — restanța 2.1)
// Body: { contentId, answers?: [...], score, maxScore, durationSec? }
//   answers[i] = indexul ales (grilă) sau textul scris (răspuns liber), în
//   ordinea itemilor — trimis de HTML-urile generate (exgen / quizRender).
//       pdfId?, itemi?: [{ lbl, p, m }] — testul deschis din PDF-ul lui („🧩 Interactiv",
//       19 nov. 2026): exercițiile rezolvate aici intră și în punctajul CUMULAT al PDF-ului
//       (api/_lib/punctajCumulat.js), doar dacă testul e chiar al PDF-ului (principalul lui
//       sau unul făcut după el — content.pdf_sursa_id).
// Răspuns: { ok, score, maxScore, verified, attempts, timeSpent, insigne, correct?, total?, pdf? }
//   verified=true  → scorul a fost RECALCULAT din cheile materialului;
//   verified=false → materialul nu are chei citibile (test încărcat manual) —
//                    se salvează scorul trimis, plafonat (ca înainte).
// Scrierea în `progress` se face cu rolul de serviciu (snapshot + time_spent,
// cu reluare progresivă dacă migrările nu sunt rulate — ca în InteractiveViewer).
// =====================================================================
const ai = require('./_lib/ai');
const score = require('./_lib/score');
const xp = require('./_lib/xp');
const duel = require('./_lib/duel');
const turneu = require('./_lib/turneu');
const misiune = require('./_lib/misiune');
const pregatire = require('./_lib/pregatireZilnica'); // „🎯 Pregătește-mă de examen" — și o parte de test contează
const PC = require('./_lib/punctajCumulat');        // punctajul cumulat al PDF-ului (19 nov. 2026)
const med = require('./_lib/meditatii');            // notaTest
const insigneLib = require('./_lib/insigne');       // insignele, acordate pe server (audit SB-17)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// „Grant" — temă trimisă cu „premium gratuit": tokenul semnat pe server
// (api/_lib/catalog.js → resolveTarget) deschide testul Premium pentru acest elev
// (aceeași verificare ca în api/get-file-url.js).
function grantValid(grant, contentId, userId) {
  if (!grant || typeof grant !== 'string') return false;
  const g = ai.verifyToken(grant);
  return !!(g && g.t === 'gt' && g.c === contentId && g.u === userId);
}

// 🧩 Testul interactiv deschis din PDF-ul lui: exercițiile rezolvate aici (puntea
// src/lib/tutorBridge.js → MATE_ITEMS) intră în punctajul cumulat al PDF-ului. Doar la
// testele întregi de examen (aceeași structură, Subiectele I–III); la fișe, punctajul
// PDF-ului rămâne cum era (îl întoarcem, ca vizualizatorul să-l arate).
async function cumuleazaInPdf(supa, userId, { pdfId, interactiv, itemi }) {
  if (!pdfId || !UUID_RE.test(String(pdfId))) return null;
  const { data: pdf } = await supa.from('content').select('id, title, category, subcategory, content_type, interactiv_id').eq('id', pdfId).maybeSingle();
  // testul principal al PDF-ului sau unul dintre testele făcute după el (content.pdf_sursa_id)
  const legat = !!pdf && (pdf.interactiv_id === interactiv.id || interactiv.pdf_sursa_id === pdf.id);
  if (!pdf || pdf.content_type !== 'pdf' || !legat) return null;
  const cit = await PC.citeste(supa, userId, pdf.id);
  const noi = PC.testIntreg(pdf) ? PC.dinInteractiv(itemi) : [];
  if (!cit.coloana || !noi.length) {
    const r = cit.row;
    return r && r.max_score > 0
      ? { pdfId: pdf.id, title: pdf.title, adaugat: false, score: Number(r.score), max: Number(r.max_score), nota: med.notaTest(r.score, r.max_score) }
      : { pdfId: pdf.id, title: pdf.title, adaugat: false, score: null, max: null, nota: null };
  }
  const vechiMax = PC.valabil(cit.itemi) ? Number(cit.itemi.max) || 0 : 0;
  const cum = PC.combina(cit.itemi, noi, { metoda: 'interactiv', max: vechiMax || 90 });
  await PC.salveaza(supa, userId, {
    contentId: pdf.id, title: pdf.title, category: pdf.category, contentType: 'pdf',
    score: cum.score, max: cum.max, itemi: cum.itemi, existent: cit.row,
  });
  return {
    pdfId: pdf.id, title: pdf.title, adaugat: true, score: cum.score, max: cum.max, nota: med.notaTest(cum.score, cum.max),
    acum: cum.acum, dinAlte: cum.dinAlte, nAlte: cum.nAlte, metode: cum.metode,
  };
}

module.exports = async function handler(req, res) {
  ai.applyCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  const supa = ai.admin();
  try {
    const userId = await ai.authUser(req, supa);
    const profile = await ai.requireUser(supa, userId);
    const { contentId, answers = null, score: sc0 = 0, maxScore: mx0 = 100, durationSec = 0, duelId = null, partial = false, pdfId = null, itemi = null } = req.body || {};
    const grant = (req.body && req.body.grant) || null; // audit SB-06: tema trimisă cu „premium gratuit"
    if (!contentId) return res.status(400).json({ error: 'contentId obligatoriu' });

    const { data: content } = await supa.from('content').select('*').eq('id', contentId).maybeSingle();
    if (!content) return res.status(404).json({ error: 'Material negăsit' });
    // D13 (audit SB-06, 3 dec. 2026): scorul se acceptă ori de câte ori elevul avea dreptul
    // să deschidă testul — abonat, admin sau temă trimisă cu „premium gratuit" (`grant`)
    if (!content.is_free && !ai.isPremium(profile) && !profile.is_admin && !grantValid(grant, content.id, userId)) {
      return res.status(403).json({ error: 'Acces interzis. Necesită abonament.' });
    }

    const v = await score.verifiedScore(supa, content, {
      answers: Array.isArray(answers) ? answers.slice(0, 60) : null, score: sc0, maxScore: mx0,
      loadHtml: (c) => score.loadContentHtml(supa, c),
    });
    // Materialul ARE chei, dar nu am primit răspunsuri → nu salvăm un scor „pe
    // încredere" (asta era gaura din 2.1). Se întâmplă doar cu o pagină veche
    // rămasă în cache: elevul reîncarcă și rezolvă din nou.
    if (v.hasKeys && !v.verified) {
      return res.status(400).json({
        error: 'Nu am putut verifica răspunsurile. Reîncarcă pagina exercițiului (Ctrl+R) și rezolvă-l din nou — scorul se salvează după verificare.',
        code: 'ANSWERS_REQUIRED',
      });
    }

    // progress: încercări + timp cumulate, best-of NU (ultima încercare contează, ca până acum)
    const sessionSeconds = Math.max(0, Math.min(6 * 3600, Math.round(Number(durationSec) || 0)));
    let existing = null;
    try {
      const { data } = await supa.from('progress').select('attempts, time_spent, score, max_score').eq('user_id', userId).eq('content_id', content.id).maybeSingle();
      existing = data || null;
    } catch { /* prima încercare */ }

    // ── SALVARE PARȚIALĂ (elevul e la jumătatea exercițiului) ────────────────
    // Trimisă automat de InteractiveViewer, nu de un buton. Reguli stricte, ca
    // să nu strice nimic din ce s-a câștigat deja:
    //   · fără chei verificabile → o ignorăm (n-avem cum să o credem);
    //   · NU coboară un scor mai bun deja salvat;
    //   · NU numără o încercare și NU dă XP (altfel s-ar putea „fermenta" XP
    //     lăsând pagina deschisă);
    //   · duelul o reține ca rezultat provizoriu, turneul păstrează maximul.
    if (partial) {
      if (!v.verified) return res.status(200).json({ ok: false, partial: true, ignorat: 'neverificat' });
      const vechi = existing && existing.max_score > 0 ? existing.score / existing.max_score : -1;
      const nou = v.maxScore > 0 ? v.score / v.maxScore : 0;
      let salvat = false;
      if (nou > vechi) {
        const bazaP = {
          user_id: userId, content_id: content.id, score: v.score, max_score: v.maxScore,
          completed_at: new Date().toISOString(), attempts: existing?.attempts || 0,
        };
        const snapP = { test_title: content.title || null, content_type: content.content_type || null, category: content.category || null };
        let { error: eP } = await supa.from('progress').upsert({ ...bazaP, ...snapP }, { onConflict: 'user_id,content_id' });
        if (eP) ({ error: eP } = await supa.from('progress').upsert(bazaP, { onConflict: 'user_id,content_id' }));
        salvat = !eP;
      }
      const puncte = xp.computeXp({
        score: v.score, maxScore: v.maxScore, correct: v.correct ?? null, total: v.total ?? null,
        attempts: 1, difficulty: xp.difficultyOf(content), verified: true,
      }).xp;
      const dP = duelId
        ? await duel.recordScore(supa, userId, duelId, { contentId: content.id, score: v.score, maxScore: v.maxScore, verified: true, partial: true })
        : await duel.recordByContent(supa, userId, content.id, { score: v.score, maxScore: v.maxScore, partial: true });
      const tP = puncte > 0
        ? await turneu.recordScore(supa, userId, content.id, { points: puncte, pct: v.maxScore > 0 ? Math.round((v.score / v.maxScore) * 100) : 0 })
        : null;
      // „🎯 Pregătește-mă de examen": elevul lucrează la un test de examen → ziua
      // se bifează de la câteva exerciții, fără să apese „Verifică" (fără XP din
      // salvarea parțială — doar răsplata zilei, o singură dată)
      const pP = await pregatire.inregistreaza(supa, userId, {
        content, itemi: pregatire.raspunsuriDate(answers), pct: v.pct,
        subiecte: pregatire.subiecteDinRaspunsuri(answers, v.total),
        complet: !!v.total && pregatire.raspunsuriDate(answers) >= v.total, verificat: true,
      });
      return res.status(200).json({
        ok: true, partial: true, salvat, score: v.score, maxScore: v.maxScore,
        duel: dP, turneu: tP, pregatire: pP,
      });
    }
    const attempts = (existing?.attempts || 0) + 1;
    const timeSpent = (existing?.time_spent || 0) + sessionSeconds;
    const base = { user_id: userId, content_id: content.id, score: v.score, max_score: v.maxScore, completed_at: new Date().toISOString(), attempts };
    const snapshot = { test_title: content.title || null, content_type: content.content_type || null, category: content.category || null };
    let { error } = await supa.from('progress').upsert({ ...base, ...snapshot, time_spent: timeSpent }, { onConflict: 'user_id,content_id' });
    if (error) ({ error } = await supa.from('progress').upsert({ ...base, time_spent: timeSpent }, { onConflict: 'user_id,content_id' }));
    if (error) ({ error } = await supa.from('progress').upsert(base, { onConflict: 'user_id,content_id' }));
    if (error) return res.status(500).json({ error: `Scorul nu s-a putut salva (${error.message}).` });

    // GAMIFICARE (supabase/gamificare_v2.sql): XP ponderat, streak, misiunea
    // zilei și punctele de ligă. Nu aruncă niciodată — dacă tabelele nu sunt
    // create încă, `award` întoarce null și salvarea scorului rămâne intactă.
    const prevPct = existing && existing.max_score > 0
      ? Math.round((existing.score / existing.max_score) * 100)
      : null;
    const gami = await xp.award(supa, userId, {
      source: 'interactive', refId: content.id, content,
      score: v.score, maxScore: v.maxScore,
      correct: v.correct ?? null, total: v.total ?? null,
      attempts, prevPct, verified: !!v.verified,
      meta: { titlu: content.title || null },
    });

    // TURNEU DE GRUPĂ (pasul 4): dacă materialul e într-un turneu activ al unei
    // grupe din care face parte elevul, punctajul intră automat — fără înscriere.
    let turneuRez = null;
    if (gami && gami.xpExercitiu > 0) {
      turneuRez = await turneu.recordScore(supa, userId, content.id, {
        points: gami.xpExercitiu,
        pct: v.maxScore > 0 ? Math.round((v.score / v.maxScore) * 100) : 0,
      });
    }

    // DUEL (pasul 3): rezultatul intră în duel DOAR pe drumul ăsta, cu scorul
    // recalculat pe server — browserul nu poate scrie direct un rezultat.
    let duelRez = null;
    if (duelId) {
      duelRez = await duel.recordScore(supa, userId, duelId, {
        contentId: content.id, score: v.score, maxScore: v.maxScore, verified: !!v.verified,
      });
    }

    // MISIUNEA ZILNICĂ (Arena): dacă e exercițiul zilei, încercarea se numără,
    // iar de la 50% misiunea e îndeplinită (o dată pe zi). Nu aruncă niciodată.
    const misiuneRez = await misiune.inregistreaza(supa, userId, {
      contentId: content.id, score: v.score, maxScore: v.maxScore, verified: !!v.verified,
    });

    // „🎯 PREGĂTEȘTE-MĂ DE EXAMEN": testul de examen la care a lucrat se numără
    // (și dacă l-a rezolvat doar în parte) — ziua se bifează de la câteva exerciții
    const pregatireRez = v.verified ? await pregatire.inregistreaza(supa, userId, {
      content, itemi: pregatire.raspunsuriDate(answers), pct: v.pct,
      nota: v.maxScore === 100 ? Math.max(1, Math.min(10, Math.round(v.score) / 10)) : null,
      subiecte: pregatire.subiecteDinRaspunsuri(answers, v.total),
      complet: !!v.total && pregatire.raspunsuriDate(answers) >= v.total, verificat: true,
    }) : null;

    // 🧩 deschis din PDF → exercițiile intră și în punctajul cumulat al PDF-ului
    let pdfRez = null;
    if (pdfId) {
      try { pdfRez = await cumuleazaInPdf(supa, userId, { pdfId, interactiv: content, itemi }); }
      catch (e) { console.warn('ai-score: punctajul cumulat al PDF-ului:', e.message); }
    }

    // insignele se acordă pe server (audit SB-17, DB-10); browserul doar le arată
    const insigne = await insigneLib.acordaInsigne(supa, userId, { score: v.score, maxScore: v.maxScore, attempts, category: content.category || null });

    return res.status(200).json({ ok: true, score: v.score, maxScore: v.maxScore, verified: v.verified, attempts, timeSpent, insigne, correct: v.correct ?? null, total: v.total ?? null, xp: gami, duel: duelRez, turneu: turneuRez, misiune: misiuneRez, pregatire: pregatireRez, pdf: pdfRez });
  } catch (err) {
    console.error('ai-score error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Eroare server', code: err.code || null });
  }
};

module.exports.cumuleazaInPdf = cumuleazaInPdf;
module.exports.grantValid = grantValid;
