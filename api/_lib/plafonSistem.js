// =====================================================================
// api/_lib/plafonSistem.js — plafonul pentru joburile AI automate (audit SB-18, COST-04)
//
// Bugetele din api/_lib/ai.js sunt pe utilizator. Apelurile fără utilizator (ai_usage.user_id
// gol: pre-generarea, indiciile testelor, scrierea și vocea lecțiilor live) nu aveau nicio
// limită — 92% din costul AI pe 30 de zile (auditul din 15 nov. 2026).
//
// Pragurile: app_settings['ai_plafon_sistem'] = { zi_lei, luna_lei } — decizia D17 (5 dec. 2026):
// 20 lei pe zi, 200 lei pe lună. Se schimbă direct în tabelă, fără publicare; 0 = nimic automat.
// Costul: funcția SQL ai_cost_automat() (azi și luna curentă, ora României; supabase/audit_SB18_*).
//
// Ce oprește plafonul: DOAR joburile automate — pre-generarea și indiciile din cronul ai-ingest,
// butonul „Pre-generează acum", pregătirile din cronul live pentru ședințele fără elevi intrați și
// fără bilete plătite, verificările automate ale lecțiilor (qaCron). Ce cere un elev chiar acum
// (sala de așteptare, indiciile deschise de el) merge mai departe; costul lui intră totuși în sumă.
// La depășire: o alertă pe zi în ai_cost_alerts (plafon_sistem_zi / plafon_sistem_luna) + e-mail.
// Joburile reiau singure a doua zi (pragul zilnic) sau luna următoare (pragul lunar).
//
// Dacă nu poate citi costul (funcția lipsește, o eroare de rețea), lasă jobul să meargă, ca
// înainte de plafon, și avertizează o singură dată în jurnal.
// =====================================================================
'use strict';

const mailer = require('./mailer');

const CHEIE = 'ai_plafon_sistem';
const PRAG_IMPLICIT = Object.freeze({ zi_lei: 20, luna_lei: 200 });   // D17
const TTL_MS = 60 * 1000;
let cache = null;                       // { la, stare }
const avertizate = new Set();

function avertizeaza(cheie, mesaj) {
  if (avertizate.has(cheie)) return;
  avertizate.add(cheie);
  console.warn(`plafonSistem: ${mesaj}`);
}

function ziuaBucuresti(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(now);
}

const lei = (micro) => Math.round(Number(micro || 0) / 1e4) / 100;            // micro-lei → lei (2 zecimale)
const fmt = (x) => `${Number(x || 0).toFixed(2).replace('.', ',')} lei`;

function pragDin(valoare) {
  const v = valoare && typeof valoare === 'object' ? valoare : {};
  const num = (x, implicit) => {
    if (x === null || x === undefined || x === '') return implicit;
    const n = Number(x);
    return Number.isFinite(n) && n >= 0 ? n : implicit;
  };
  return { zi_lei: num(v.zi_lei, PRAG_IMPLICIT.zi_lei), luna_lei: num(v.luna_lei, PRAG_IMPLICIT.luna_lei) };
}

async function citestePragul(supa) {
  try {
    const { data, error } = await supa.from('app_settings').select('value').eq('key', CHEIE).maybeSingle();
    if (error) throw new Error(error.message);
    return pragDin(data && data.value);
  } catch (e) {
    avertizeaza('prag', `pragul din app_settings nu s-a putut citi (${e.message}) — aplic ${PRAG_IMPLICIT.zi_lei}/${PRAG_IMPLICIT.luna_lei} lei`);
    return { ...PRAG_IMPLICIT };
  }
}

// → { ok, depasit: null | 'zi' | 'luna', ziLei, lunaLei, totalZiLei, totalLunaLei, prag, necunoscut? }
async function stare(supa, { proaspat = false } = {}) {
  if (!proaspat && cache && Date.now() - cache.la < TTL_MS) return cache.stare;
  const prag = await citestePragul(supa);
  let row = null;
  try {
    const { data, error } = await supa.rpc('ai_cost_automat');
    if (error) throw new Error(error.message);
    row = (Array.isArray(data) ? data[0] : data) || {};
  } catch (e) {
    avertizeaza('cost', `costul automat nu s-a putut citi (${e.message}) — joburile merg fără plafon până se repară`);
    return { ok: true, depasit: null, necunoscut: true, ziLei: 0, lunaLei: 0, totalZiLei: 0, totalLunaLei: 0, prag };
  }
  const s = {
    ziLei: lei(row.automat_zi), lunaLei: lei(row.automat_luna),
    totalZiLei: lei(row.total_zi), totalLunaLei: lei(row.total_luna), prag,
  };
  s.depasit = s.lunaLei >= prag.luna_lei ? 'luna' : (s.ziLei >= prag.zi_lei ? 'zi' : null);
  s.ok = !s.depasit;
  cache = { la: Date.now(), stare: s };
  return s;
}

function motiv(s) {
  if (!s || s.ok) return null;
  return s.depasit === 'luna'
    ? `Plafonul lunar pentru joburile AI automate e atins: ${fmt(s.lunaLei)} din ${fmt(s.prag.luna_lei)}. Joburile reiau luna viitoare (sau ridică pragul: app_settings „${CHEIE}").`
    : `Plafonul zilnic pentru joburile AI automate e atins: ${fmt(s.ziLei)} din ${fmt(s.prag.zi_lei)}. Joburile reiau mâine (sau ridică pragul: app_settings „${CHEIE}").`;
}

// O singură alertă pe zi și tip (cheia day+kind din ai_cost_alerts), apoi e-mail.
async function alerteaza(supa, s, endpoint) {
  const kind = s.depasit === 'luna' ? 'plafon_sistem_luna' : 'plafon_sistem_zi';
  const day = ziuaBucuresti();
  const total = Math.round((s.depasit === 'luna' ? s.lunaLei : s.ziLei) * 1e6);
  const { error } = await supa.from('ai_cost_alerts').insert({ day, kind, total_micro: total });
  if (error) return { alerted: false, already: true };
  if (!mailer.enabled()) return { alerted: false, recorded: true, mail: 'neconfigurat' };
  const esc = mailer.escapeHtml;
  const bodyHtml = `
    <p style="margin:6px 0">${esc(motiv(s))}</p>
    <p style="margin:6px 0">Costul automat (fără utilizator): azi ${fmt(s.ziLei)}, luna aceasta ${fmt(s.lunaLei)}. Total, cu elevii: azi ${fmt(s.totalZiLei)}, luna aceasta ${fmt(s.totalLunaLei)}.</p>
    <p style="margin:6px 0;font-size:13px">S-a oprit: ${esc(endpoint)}. Elevii nu sunt afectați (au bugetele lor); lecțiile cerute din sala de așteptare se generează în continuare.</p>`;
  const rep = await mailer.sendMail({
    to: mailer.ADMIN_EMAIL,
    subject: `⛔ Plafonul AI automat atins (${s.depasit === 'luna' ? 'luna' : 'azi'}: ${fmt(s.depasit === 'luna' ? s.lunaLei : s.ziLei)})`,
    html: mailer.template({ title: 'Plafonul joburilor AI automate', bodyHtml, footerNote: 'Alertă automată — cel mult una pe zi (audit SB-18).' }),
  });
  if (!rep || !rep.ok) {
    // ca la costwatch: fără e-mail trimis, marcajul se șterge, ca rularea următoare să reîncerce
    try { await supa.from('ai_cost_alerts').delete().eq('day', day).eq('kind', kind); } catch { /* rămâne marcat */ }
    return { alerted: false, error: (rep && (rep.error || rep.skipped)) || 'email eșuat' };
  }
  return { alerted: true };
}

// Înaintea unui job automat. → starea (s.ok = jobul poate rula)
async function verifica(supa, endpoint = 'job') {
  const s = await stare(supa);
  if (!s.ok) {
    try { await alerteaza(supa, s, endpoint); } catch (e) { avertizeaza('alerta', `alerta nu s-a putut scrie: ${e.message}`); }
  }
  return s;
}

// Rulează `fn` doar dacă plafonul permite. → rezultatul lui fn sau { oprit: true, plafon: motivul }
async function ruleaza(supa, endpoint, fn) {
  const s = await verifica(supa, endpoint);
  if (!s.ok) return { oprit: true, plafon: motiv(s) };
  return fn();
}

// Costuri calculate în afara lui ai.logUsage (vocea lecțiilor: costul vine din tts.js, în micro-lei).
async function noteazaCost(supa, endpoint, costMicro, { model = 'tts', tokensIn = 0 } = {}) {
  const c = Math.round(Number(costMicro) || 0);
  if (!(c > 0)) return false;
  try {
    const { error } = await supa.from('ai_usage').insert({ user_id: null, endpoint, tokens_in: tokensIn, tokens_out: 0, model, cost_micro: c });
    if (error) { avertizeaza(`cost:${endpoint}`, `costul „${endpoint}" nu s-a putut nota: ${error.message}`); return false; }
    cache = null;   // costul s-a schimbat: următoarea verificare recitește
    return true;
  } catch (e) {
    avertizeaza(`cost:${endpoint}`, `costul „${endpoint}" nu s-a putut nota: ${e.message}`);
    return false;
  }
}

// Secțiunea pentru raportul zilnic pe e-mail (api/_lib/costwatch.js): automat vs utilizatori.
async function rezumatHtml(supa) {
  const s = await stare(supa, { proaspat: true });
  if (s.necunoscut) return '';
  const utilZi = Math.max(0, s.totalZiLei - s.ziLei);
  const utilLuna = Math.max(0, s.totalLunaLei - s.lunaLei);
  const td = 'padding:4px 10px;text-align:right';
  return `<p style="margin:12px 0 4px"><strong>Automat și utilizatori</strong> (ora României)</p>
    <table style="border-collapse:collapse;font-size:13px">
      <tr><td style="padding:4px 10px 4px 0"></td><td style="${td}">azi</td><td style="${td}">luna aceasta</td></tr>
      <tr><td style="padding:4px 10px 4px 0">Automat (fără utilizator)</td><td style="${td}">${fmt(s.ziLei)}</td><td style="${td}">${fmt(s.lunaLei)}</td></tr>
      <tr><td style="padding:4px 10px 4px 0">Utilizatori</td><td style="${td}">${fmt(utilZi)}</td><td style="${td}">${fmt(utilLuna)}</td></tr>
    </table>
    <p style="margin:6px 0;font-size:12px;color:#667">Plafonul joburilor automate: ${fmt(s.prag.zi_lei)} pe zi, ${fmt(s.prag.luna_lei)} pe lună (app_settings „${CHEIE}")${s.ok ? '' : ` — <strong>atins</strong>: joburile automate stau până ${s.depasit === 'luna' ? 'luna viitoare' : 'mâine'}`}.</p>`;
}

module.exports = {
  CHEIE, PRAG_IMPLICIT, stare, verifica, ruleaza, motiv, noteazaCost, rezumatHtml, pragDin, ziuaBucuresti,
  _intern: { reset: () => { cache = null; avertizate.clear(); } },
};
