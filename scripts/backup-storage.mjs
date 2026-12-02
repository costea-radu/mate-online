#!/usr/bin/env node
// scripts/backup-storage.mjs — copia locală a tuturor fișierelor din Supabase Storage
// (SB-00 din auditul tehnic). Doar CITEȘTE din Supabase: listează și descarcă.
// Backupul zilnic al planului Pro acoperă baza de date, nu și fișierele din Storage.
//
// Pregătire (o singură dată): în dosarul proiectului, creează fișierul `.env.backup`
// (e ignorat de git prin regula `.env.*`) cu două rânduri:
//   SUPABASE_URL=https://<ref>.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY=<cheia service_role — aceeași ca în Vercel>
// Fișierul conține o cheie secretă: nu-l trimite nimănui; îl poți șterge după copie.
//
// Rulare, din dosarul proiectului:
//   node scripts/backup-storage.mjs                   → toate bucketurile
//   node scripts/backup-storage.mjs live-media        → doar bucketurile date
//   node scripts/backup-storage.mjs --out D:\copii    → alt dosar de destinație
// Implicit scrie în ../mate-online-backup-storage-<AAAA-LL-ZZ>/<bucket>/<cale>,
// în afara repo-ului, plus manifest.json (bucket, cale, mărime, sha256).
// Se poate relua: fișierele deja descărcate, cu aceeași mărime, sunt sărite.

import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = 1000;
const CONCURRENCY = 6;
const RETRIES = 3;

// Citește un fișier KEY=VALOARE fără să suprascrie variabilele deja setate.
export function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

// Numele din Storage pot conține caractere interzise pe Windows; calea originală
// rămâne în manifest.
export function localPath(base, bucket, objectPath) {
  const parts = objectPath
    .split('/')
    .filter(Boolean)
    .map((p) => p.replace(/[<>:"\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '_'));
  return path.join(base, bucket, ...parts);
}

// Toate obiectele dintr-un bucket, recursiv (dosarele au id null), cu paginare.
export async function listAll(storage, bucket, prefix = '') {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await storage
      .from(bucket)
      .list(prefix, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw new Error(`list ${bucket}/${prefix}: ${error.message}`);
    for (const e of data || []) {
      const full = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null || e.id === undefined) out.push(...(await listAll(storage, bucket, full)));
      else out.push({ path: full, size: Number(e.metadata?.size ?? -1) });
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

async function download(storage, bucket, objectPath) {
  let last = null;
  for (let i = 1; i <= RETRIES; i += 1) {
    const { data, error } = await storage.from(bucket).download(objectPath);
    if (!error && data) return Buffer.from(await data.arrayBuffer());
    last = error;
    await new Promise((r) => setTimeout(r, 1000 * i));
  }
  throw new Error(last?.message || 'descărcarea a eșuat');
}

async function pool(items, n, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

async function main() {
  loadEnvFile(path.join(ROOT, '.env.backup'));
  loadEnvFile(path.join(ROOT, '.env.local'));
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Lipsesc SUPABASE_URL și/sau SUPABASE_SERVICE_ROLE_KEY — vezi comentariul de la începutul scriptului (.env.backup).');
    process.exit(2);
  }

  const args = process.argv.slice(2);
  const oi = args.indexOf('--out');
  const skip = new Set(oi >= 0 ? [oi, oi + 1] : []);
  const wanted = args.filter((_, i) => !skip.has(i));
  const day = new Date().toISOString().slice(0, 10);
  const out = oi >= 0 && args[oi + 1]
    ? path.resolve(args[oi + 1])
    : path.resolve(ROOT, '..', `mate-online-backup-storage-${day}`);

  const supa = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: buckets, error } = await supa.storage.listBuckets();
  if (error) throw new Error(`listBuckets: ${error.message}`);
  const ids = buckets.map((b) => b.id).filter((id) => !wanted.length || wanted.includes(id));
  const unknown = wanted.filter((w) => !buckets.some((b) => b.id === w));
  if (unknown.length) console.warn(`Bucketuri inexistente, ignorate: ${unknown.join(', ')}`);

  console.log(`Destinație: ${out}`);
  const files = [];
  const errors = [];
  const perBucket = {};
  let total = 0;
  let done = 0;
  let skipped = 0;

  for (const bucket of ids) {
    const items = await listAll(supa.storage, bucket);
    perBucket[bucket] = { fisiere: 0, octeti: 0, listate: items.length };
    total += items.length;
    console.log(`${bucket}: ${items.length} fișiere de copiat`);
    await pool(items, CONCURRENCY, async (item) => {
      const dest = localPath(out, bucket, item.path);
      try {
        let buf;
        const st = existsSync(dest) ? await stat(dest) : null;
        if (st && item.size >= 0 && st.size === item.size) {
          buf = await readFile(dest);
          skipped += 1;
        } else {
          buf = await download(supa.storage, bucket, item.path);
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, buf);
        }
        files.push({
          bucket,
          path: item.path,
          local: path.relative(out, dest).split(path.sep).join('/'),
          size: buf.length,
          sha256: sha256(buf),
          ...(item.size >= 0 && item.size !== buf.length ? { marime_listata: item.size } : {}),
        });
        perBucket[bucket].fisiere += 1;
        perBucket[bucket].octeti += buf.length;
      } catch (e) {
        errors.push({ bucket, path: item.path, eroare: e.message });
      }
      done += 1;
      if (done % 200 === 0) console.log(`  ${done}/${total}`);
    });
  }

  await mkdir(out, { recursive: true });
  files.sort((a, b) => (a.bucket + a.path).localeCompare(b.bucket + b.path));
  const manifest = {
    creat: new Date().toISOString(),
    sursa: new URL(url).host,
    buckets: perBucket,
    total: { fisiere: files.length, octeti: files.reduce((s, f) => s + f.size, 0), sarite_existente: skipped },
    erori: errors,
    fisiere: files,
  };
  await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));

  console.log('\nGata:');
  for (const [b, v] of Object.entries(perBucket)) console.log(`  ${b}: ${v.fisiere}/${v.listate} fișiere, ${mb(v.octeti)}`);
  console.log(`  total: ${files.length} fișiere, ${mb(manifest.total.octeti)} (sărite, deja copiate: ${skipped})`);
  console.log(`  manifest: ${path.join(out, 'manifest.json')}`);
  if (errors.length) {
    console.error(`  ${errors.length} erori — rulează din nou comanda (reia doar ce lipsește).`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}
