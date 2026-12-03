#!/usr/bin/env node
// scripts/migrate-base64-pdfs.mjs — audit SB-07 (DB-14): mută în Storage PDF-urile
// ținute ca base64 în ai_personal_items.payload.pdfBase64 (~32 MB în bază).
//
// Pentru fiecare rând cu payload.pdfBase64: păstrează o copie locală a rândului,
// urcă PDF-ul în bucketul privat personal-pdfs, la <user_id>/migrat-<id>.pdf,
// verifică fișierul urcat, apoi pune în payload pdfPath + bucket și scoate pdfBase64.
// Calea respectă constrângerea ai_personal_items_pdf_ref_own (audit SB-04).
//
// Folosește aceeași cheie ca backupul: fișierul `.env.backup` din dosarul proiectului
// (SUPABASE_URL și SUPABASE_SERVICE_ROLE_KEY). Nu trimite cheia nimănui.
//
// Rulare, din dosarul proiectului:
//   node scripts/migrate-base64-pdfs.mjs           → doar afișează ce ar face (nu schimbă nimic)
//   node scripts/migrate-base64-pdfs.mjs --aplica  → face mutarea
// Copia locală a rândurilor: ../mate-online-backup-base64-<AAAA-LL-ZZ>/<id>.json
// Se poate relua: rândurile deja mutate nu mai au pdfBase64.

import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BUCKET = 'personal-pdfs';

// Citește un fișier KEY=VALOARE fără să suprascrie variabilele deja setate.
export function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

// calea din Storage pentru rând (începe cu id-ul proprietarului — SB-04)
export const caleMutata = (row) => `${row.user_id}/migrat-${row.id}.pdf`;

// payload-ul de după mutare: fără pdfBase64, cu pdfPath + bucket
export function payloadMutat(payload, cale) {
  const { pdfBase64, ...rest } = payload || {};
  return { ...rest, pdfPath: cale, bucket: BUCKET };
}

// octeții PDF-ului (acceptă și prefixul data:…;base64,); refuză ce nu e PDF
export function octetiPdf(b64) {
  const curat = String(b64 || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  const buf = Buffer.from(curat, 'base64');
  if (buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('conținutul nu e un PDF');
  return buf;
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

async function main() {
  const aplica = process.argv.includes('--aplica');
  for (const f of ['.env.backup', '.env.local', '.env']) loadEnvFile(path.join(ROOT, f));
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Lipsesc SUPABASE_URL sau SUPABASE_SERVICE_ROLE_KEY (în fișierul .env.backup).');
    process.exit(1);
  }
  const supa = createClient(url, key, { auth: { persistSession: false } });

  // întâi doar id-urile (payload-urile sunt mari)
  const { data: lista, error } = await supa.from('ai_personal_items').select('id').not('payload->>pdfBase64', 'is', null);
  if (error) { console.error('Nu am putut citi lista:', error.message); process.exit(1); }
  console.log(`${lista.length} materiale cu PDF ținut în bază (base64).`);
  if (!lista.length) return;

  const zi = new Date().toISOString().slice(0, 10);
  const dirCopie = path.resolve(ROOT, '..', `mate-online-backup-base64-${zi}`);
  let mutate = 0;
  let erori = 0;
  for (const { id } of lista) {
    const { data: row, error: e1 } = await supa.from('ai_personal_items').select('id, user_id, title, payload').eq('id', id).single();
    if (e1 || !row) { console.error(`✗ ${id}: rândul nu s-a putut citi (${e1 ? e1.message : 'lipsă'})`); erori++; continue; }
    const cale = caleMutata(row);
    let buf;
    try { buf = octetiPdf(row.payload && row.payload.pdfBase64); } catch (e) { console.error(`✗ „${row.title || id}": ${e.message}`); erori++; continue; }
    console.log(`• „${row.title || 'fără titlu'}" — ${mb(buf.length)} → ${BUCKET}/${cale}`);
    if (!aplica) continue;

    await mkdir(dirCopie, { recursive: true });
    await writeFile(path.join(dirCopie, `${row.id}.json`), JSON.stringify(row));
    const { error: eUp } = await supa.storage.from(BUCKET).upload(cale, buf, { contentType: 'application/pdf', upsert: true });
    if (eUp) { console.error(`  ✗ încărcarea a eșuat: ${eUp.message}`); erori++; continue; }
    const folder = cale.slice(0, cale.lastIndexOf('/'));
    const nume = cale.slice(cale.lastIndexOf('/') + 1);
    const { data: obiecte, error: eLs } = await supa.storage.from(BUCKET).list(folder, { search: nume });
    const urcat = (obiecte || []).find((o) => o.name === nume);
    const marime = urcat && urcat.metadata ? Number(urcat.metadata.size) : null;
    if (eLs || !urcat || (marime != null && marime !== buf.length)) {
      console.error(`  ✗ fișierul urcat nu se confirmă (${eLs ? eLs.message : 'mărime diferită'}); rândul rămâne neschimbat`);
      erori++; continue;
    }
    const { error: eUpd } = await supa.from('ai_personal_items').update({ payload: payloadMutat(row.payload, cale) }).eq('id', row.id);
    if (eUpd) { console.error(`  ✗ rândul nu s-a putut actualiza: ${eUpd.message} (fișierul a rămas în Storage)`); erori++; continue; }
    console.log('  ✓ mutat');
    mutate++;
  }
  if (!aplica) console.log('\nNimic nu s-a schimbat. Pentru mutare: node scripts/migrate-base64-pdfs.mjs --aplica');
  else console.log(`\nGata: ${mutate} mutate, ${erori} erori. Copia rândurilor: ${dirCopie}`);
  if (erori) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
