// =====================================================================
// api/account-cleanup.js — curățarea zilnică a conturilor inactive
//
// Fluxul (regulile pure sunt în api/_lib/inactivity.js):
//   0. REACTIVARE  → oricine s-a autentificat după avertizare (sau a devenit
//                    admin/premium) scapă de ștergere; câmpurile se golesc.
//   1. AVERTIZARE  → 12 luni fără autentificare → email „autentifică-te în
//                    30 de zile, altfel contul se șterge" + se programează
//                    ștergerea. Fără email trimis NU se programează nimic.
//   2. REAMINTIRE  → cu 7 zile înainte de termen, un ultim email.
//   3. ȘTERGERE    → termenul a expirat → rezultatele elevului se arhivează
//                    la mentorii lui, apoi contul auth este șters definitiv
//                    (CASCADE curăță profilul și restul datelor).
//   4. Rezumat pe email către admin, dacă s-a întâmplat ceva.
//
// Apelare:
//   • CRON (vercel.json): GET /api/account-cleanup?action=run
//     (autorizat prin headerul x-vercel-cron sau ?secret=AI_CRON_SECRET)
//   • Admin, manual:      POST { } cu token de admin
//   • Test fără efecte:   ...?action=run&secret=...&dry=1  → doar numără
//
// Niciodată nu se șterg: adminii și abonații premium activi.
// =====================================================================
const { applyCors, admin, authUser, requireAdmin, isCronRequest } = require('./_lib/http');
const mailer = require('./_lib/mailer');
const inact = require('./_lib/inactivity');
const stergeCont = require('./_lib/stergeCont');
// conturile neconfirmate (audit SB-19, decizia D21): se șterg după N zile; 0 = oprit
const NECONFIRMATE_ZILE = parseInt(process.env.AUTH_NECONFIRMATE_ZILE || '30', 10);
const NECONFIRMATE_MAX = 100;   // pe rulare
const ZI_MS = 86400 * 1000;

// Golește câmpurile de ștergere programată pentru o listă de conturi.
async function clearSchedule(supa, ids) {
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 100) {
    await supa.from('profiles')
      .update({ deletion_warned_at: null, deletion_reminded_at: null, deletion_scheduled_at: null })
      .in('id', ids.slice(i, i + 100));
  }
}

// Cont doar cu email și parolă: adresa niciodată confirmată, nicio autentificare, mai vechi de `zile`.
function eNeconfirmatVechi(u, now, zile) {
  if (!u || u.email_confirmed_at || u.confirmed_at || u.last_sign_in_at) return false;
  const din = Array.isArray(u.identities) && u.identities.length
    ? u.identities.map((i) => i && i.provider)
    : ((u.app_metadata && (u.app_metadata.providers || [u.app_metadata.provider])) || []);
  const prov = din.filter(Boolean);
  if (!prov.length || prov.some((x) => x !== 'email')) return false;
  const creat = Date.parse(u.created_at || '');
  return Number.isFinite(creat) && now.getTime() - creat > zile * ZI_MS;
}

async function conturiNeconfirmateVechi(supa, now, zile) {
  const ids = [];
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await supa.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(error.message);
    const users = (data && data.users) || [];
    for (const u of users) if (eNeconfirmatVechi(u, now, zile)) ids.push(u.id);
    if (users.length < 1000) break;
  }
  return ids;
}

// Audit R3.4: părinții care plătesc abonamentul activ al unui copil nu sunt „inactivi”:
// nu sunt avertizați și nu sunt șterși (ștergerea i-ar opri copilului abonamentul).
// Protejează orice părinte asociat cu un copil abonat — mai bine un cont păstrat în plus.
async function parintiCarePlatesc(supa) {
  const { data: abonati, error: e1 } = await supa.from('profiles').select('id').eq('subscription_status', 'active').limit(10000);
  if (e1) throw new Error('Nu am putut citi abonații: ' + e1.message);
  const ids = (abonati || []).map((r) => r.id).filter(Boolean);
  const parinti = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: leg, error: e2 } = await supa.from('mentor_students')
      .select('mentor_id').eq('mentor_role', 'parinte').in('student_id', ids.slice(i, i + 200));
    if (e2) throw new Error('Nu am putut citi asocierile părinte–copil: ' + e2.message);
    for (const l of leg || []) if (l.mentor_id) parinti.add(l.mentor_id);
  }
  return parinti;
}

async function runCleanup(supa, { dry = false } = {}) {
  const now = new Date();
  const stats = {
    dry, emailEnabled: mailer.enabled(),
    reactivated: 0, warned: 0, warnFailed: 0, reminded: 0,
    deleted: 0, archivedFor: 0, deleteFailed: 0, skippedProtected: 0,
    usagePruned: 0, viewsPruned: 0,
  };

  // Audit R3.4: părinții care plătesc pentru un copil abonat sunt protejați (isProtected)
  const parinti = await parintiCarePlatesc(supa);
  const marcheaza = (lista) => { for (const p of lista || []) p.platesteCopil = parinti.has(p.id); return lista || []; };

  // ── 0) REACTIVARE ──────────────────────────────────────────────────────────
  {
    const { data: sched, error } = await supa.from('profiles')
      .select('id, last_active_at, deletion_warned_at, deletion_scheduled_at, is_admin, subscription_status')
      .not('deletion_scheduled_at', 'is', null)
      .limit(2000);
    if (error) throw new Error('Nu am putut citi conturile programate: ' + error.message);
    const toClear = marcheaza(sched).filter((p) => inact.shouldReactivate(p) || inact.isProtected(p));
    if (!dry) await clearSchedule(supa, toClear.map((p) => p.id));
    stats.reactivated = toClear.length;
  }

  // ── 1) AVERTIZARE la 12 luni de inactivitate ───────────────────────────────
  // Fără email configurat nu avertizăm (și deci nu programăm ștergeri noi).
  if (mailer.enabled()) {
    const cutoff = inact.inactivityCutoff(now);
    const { data: cand } = await supa.from('profiles')
      .select('id, email, full_name, role, is_admin, subscription_status, last_active_at, deletion_scheduled_at')
      .is('deletion_scheduled_at', null)
      .lt('last_active_at', cutoff.toISOString())
      .order('last_active_at', { ascending: true })
      .limit(inact.WARN_BATCH);

    for (const p of marcheaza(cand)) {
      if (!inact.eligibleForWarning(p, now)) { stats.skippedProtected++; continue; }
      const scheduledAt = inact.deletionDate(now);
      if (dry) { stats.warned++; continue; }

      const email = inact.buildWarningEmail(p, scheduledAt);
      const r = await mailer.sendMail({ to: p.email, subject: email.subject, html: email.html });
      if (!r.ok) { stats.warnFailed++; await mailer.sleep(150); continue; } // reîncercăm mâine

      const { error: upErr } = await supa.from('profiles').update({
        deletion_warned_at: now.toISOString(),
        deletion_reminded_at: null,
        deletion_scheduled_at: scheduledAt.toISOString(),
      }).eq('id', p.id);
      if (upErr) console.error('account-cleanup: nu am putut marca avertizarea pentru', p.id, upErr.message);
      else stats.warned++;
      await mailer.sleep(150); // menajăm limita SMTP Gmail
    }
  }

  // ── 2) REAMINTIRE cu 7 zile înainte de termen ──────────────────────────────
  if (mailer.enabled()) {
    const soon = new Date(now.getTime() + inact.REMIND_BEFORE_DAYS * inact.DAY_MS);
    const { data: cand } = await supa.from('profiles')
      .select('id, email, full_name, role, is_admin, subscription_status, last_active_at, deletion_warned_at, deletion_reminded_at, deletion_scheduled_at')
      .not('deletion_scheduled_at', 'is', null)
      .is('deletion_reminded_at', null)
      .lte('deletion_scheduled_at', soon.toISOString())
      .limit(inact.REMIND_BATCH);

    for (const p of marcheaza(cand)) {
      if (!inact.dueForReminder(p, now)) continue;
      if (dry) { stats.reminded++; continue; }

      const email = inact.buildReminderEmail(p, new Date(p.deletion_scheduled_at), now);
      const r = await mailer.sendMail({ to: p.email, subject: email.subject, html: email.html });
      if (r.ok) {
        await supa.from('profiles').update({ deletion_reminded_at: now.toISOString() }).eq('id', p.id);
        stats.reminded++;
      }
      await mailer.sleep(150);
    }
  }

  // ── 3) ȘTERGERE după expirarea termenului de 30 de zile ────────────────────
  {
    const { data: cand } = await supa.from('profiles')
      .select('id, email, full_name, role, is_admin, subscription_status, last_active_at, deletion_warned_at, deletion_scheduled_at')
      .not('deletion_scheduled_at', 'is', null)
      .lte('deletion_scheduled_at', now.toISOString())
      .limit(inact.DELETE_BATCH);

    for (const p of marcheaza(cand)) {
      // dublă verificare pe rândul curent: protejat sau reactivat între timp?
      if (inact.isProtected(p) || inact.shouldReactivate(p)) {
        if (!dry) await clearSchedule(supa, [p.id]);
        stats.reactivated++;
        continue;
      }
      if (!inact.dueForDeletion(p, now)) continue;
      if (dry) { stats.deleted++; continue; }

      try {
        // întâi arhivăm rezultatele pentru mentorii elevului…
        stats.archivedFor += await inact.archiveStudentData(supa, p, 'inactivity');
        // …apoi ștergerea completă (audit SB-14): abonament, fișiere, nume, cont
        await stergeCont.stergeContComplet(supa, p.id);
        stats.deleted++;
      } catch (e) {
        // arhiva rămâne; reîncercăm ștergerea la următoarea rulare
        console.error('account-cleanup: ștergerea a eșuat pentru', p.id, e.message);
        stats.deleteFailed++;
      }
    }
  }

  // ── 3¼) CONTURILE NECONFIRMATE (audit SB-19, decizia D21) ─────────────────
  // Doar email și parolă, adresa neconfirmată, nicio autentificare, mai vechi de
  // NECONFIRMATE_ZILE zile. Nu au date (fără confirmare nu se pot autentifica); elevul se
  // poate înregistra din nou oricând. Adminii și abonații activi nu se ating (isProtected).
  if (NECONFIRMATE_ZILE > 0) {
    try {
      const ids = await conturiNeconfirmateVechi(supa, now, NECONFIRMATE_ZILE);
      if (ids.length) {
        stats.unconfirmed = { found: ids.length, deleted: 0, failed: 0 };
        const lot = ids.slice(0, NECONFIRMATE_MAX);
        const { data: profs } = await supa.from('profiles').select('id, is_admin, subscription_status').in('id', lot);
        const protejate = new Set((profs || []).filter((x) => inact.isProtected(x)).map((x) => x.id));
        for (const id of lot) {
          if (protejate.has(id)) { stats.skippedProtected++; continue; }
          if (dry) { stats.unconfirmed.deleted++; continue; }
          try { await stergeCont.stergeContComplet(supa, id); stats.unconfirmed.deleted++; }
          catch (e) { console.error('account-cleanup: contul neconfirmat nu s-a putut șterge:', id, e.message); stats.unconfirmed.failed++; }
        }
      }
    } catch (e) { console.warn('account-cleanup: conturile neconfirmate au sărit peste (neblocant):', e.message); }
  }

  // ── 3½) IGIENĂ DB: ai_usage mai vechi de 90 de zile (best-effort) ──────────
  // Jurnalul de consum AI crește cu fiecare acțiune și NU mai e citit de nimeni
  // după un ciclu de credite (bugetele: ai_spent/ai_spent2 pe ciclul curent, cel
  // mult 31 de zile; rapoartele: 24h). Îl tundem la 90 de zile ca baza de date
  // să nu crească nelimitat — exact genul de „grăsime" care împinge inutil
  // spre un plan Supabase mai mare.
  // Loturi de 1000 (max 20/rulare): fiecare comandă rămâne mică și rapidă;
  // ce nu se termină azi se termină la rulările următoare. Erorile nu blochează.
  if (!dry) {
    try {
      const cutoff = new Date(now.getTime() - 90 * inact.DAY_MS).toISOString();
      for (let lot = 0; lot < 20; lot++) {
        const { data: old, error: selErr } = await supa.from('ai_usage')
          .select('id').lt('created_at', cutoff).limit(1000);
        if (selErr || !old || !old.length) break;
        const { error: delErr } = await supa.from('ai_usage')
          .delete().in('id', old.map((r) => r.id));
        if (delErr) { console.warn('account-cleanup: curățarea ai_usage a eșuat (neblocant):', delErr.message); break; }
        stats.usagePruned += old.length;
        if (old.length < 1000) break;
      }
    } catch (e) { console.warn('account-cleanup: curățarea ai_usage a sărit peste (neblocant):', e.message); }
  }

  // ── 3¾) IGIENĂ DB: vizitele (page_views) mai vechi de 180 de zile ─────────
  // „📊 Statistici de utilizare" arată cel mult 90 de zile (+ perioada dinainte,
  // pentru retenție); vizitele mai vechi nu mai servesc la nimic și nu le
  // păstrăm (Politica de confidențialitate: 6 luni). Același tipar ca mai sus.
  if (!dry) {
    try {
      const cutoff = new Date(now.getTime() - 180 * inact.DAY_MS).toISOString();
      for (let lot = 0; lot < 20; lot++) {
        const { data: old, error: selErr } = await supa.from('page_views')
          .select('id').lt('created_at', cutoff).limit(1000);
        if (selErr || !old || !old.length) break;
        const { error: delErr } = await supa.from('page_views')
          .delete().in('id', old.map((r) => r.id));
        if (delErr) { console.warn('account-cleanup: curățarea page_views a eșuat (neblocant):', delErr.message); break; }
        stats.viewsPruned += old.length;
        if (old.length < 1000) break;
      }
    } catch (e) { console.warn('account-cleanup: curățarea page_views a sărit peste (neblocant):', e.message); }
  }

  // ── 4) Rezumat către admin (best-effort) ───────────────────────────────────
  if (!dry && mailer.enabled() &&
      (stats.warned || stats.reminded || stats.deleted || stats.deleteFailed || stats.warnFailed)) {
    try {
      const email = inact.buildAdminSummaryEmail(stats);
      const r = await mailer.sendMail({ to: mailer.ADMIN_EMAIL, subject: email.subject, html: email.html });
      stats.adminEmail = !!r.ok;
    } catch (e) { console.error('account-cleanup: rezumatul admin a eșuat:', e.message); }
  }

  return stats;
}

module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const supa = admin();
  try {
    const dry = String((req.query && req.query.dry) || (req.body && req.body.dry) || '') === '1';

    if (req.method === 'GET') {
      // CRON Vercel sau apel manual cu secretul
      const cronOk = isCronRequest(req); // x-vercel-cron(-schedule) / vercel-cron UA / Bearer CRON_SECRET / ?secret=
      if (req.query.action !== 'run') return res.status(400).json({ error: 'Folosește ?action=run' });
      if (!cronOk) return res.status(403).json({ error: 'Neautorizat' });
      return res.status(200).json(await runCleanup(supa, { dry }));
    }

    if (req.method === 'POST') {
      // rulare manuală din panoul de admin (token real, drept de admin)
      const userId = await authUser(req, supa);
      await requireAdmin(supa, userId);
      return res.status(200).json(await runCleanup(supa, { dry }));
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err) {
    console.error('account-cleanup error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Eroare server' });
  }
};
Object.assign(module.exports, { eNeconfirmatVechi, conturiNeconfirmateVechi, parintiCarePlatesc }); // pentru teste (audit SB-19)
