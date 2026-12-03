// api/rezolvari-admin.js — CRUD pentru rezolvări (doar admin)
const { admin, handledMethod, authUser, requireAdmin, parseStoragePath } = require('./_lib/http');

// Audit SB-11 (API-02): fișierul unei rezolvări stă în bucketul de conținut potrivit —
// content-files-free dacă e gratuită, content-files (privat) dacă e Premium; cele
// Premium se deschid doar prin /api/rezolvare-url (URL semnat). Panoul urcă întâi în
// `discussions/rezolvari/` (dosar permis doar adminului); la salvare, serverul îl mută.
const BUCKET_GRATUIT = 'content-files-free';
const BUCKET_PREMIUM = 'content-files';

async function mutaInBucketulPotrivit(supabase, rand) {
  if (!rand.file_url || !['image', 'pdf'].includes(rand.type)) return null;
  let p;
  try { p = parseStoragePath(rand.file_url); } catch { return null; } // nu e un fișier din Storage
  const tinta = rand.is_free ? BUCKET_GRATUIT : BUCKET_PREMIUM;
  if (p.bucket === tinta) return null;
  const { error } = await supabase.storage.from(p.bucket).copy(p.filePath, p.filePath, { destinationBucket: tinta });
  if (error && !/exists|duplicate/i.test(String(error.message || ''))) {
    const e = new Error(`Fișierul nu s-a putut muta în „${tinta}": ${error.message}`);
    e.status = 502; throw e;
  }
  const { data: u } = supabase.storage.from(tinta).getPublicUrl(p.filePath);
  return { newUrl: (u && u.publicUrl) || rand.file_url, from: p.bucket, path: p.filePath };
}

module.exports = async function handler(req, res) {
  if (handledMethod(req, res)) return;
  const supabase = admin();
  try {
    const userId = await authUser(req, supabase);
    await requireAdmin(supabase, userId);

    const { action, data, id } = req.body || {};

    if (action === 'create') {
      const rand = { ...(data || {}) };
      const mutare = await mutaInBucketulPotrivit(supabase, rand);
      if (mutare) rand.file_url = mutare.newUrl;
      const { data: row, error } = await supabase.from('rezolvari').insert(rand).select().single();
      if (error) return res.status(500).json({ error: error.message });
      // copia de lucru din bucketul public se șterge doar după ce rândul e salvat
      if (mutare && mutare.from === 'discussions') await supabase.storage.from('discussions').remove([mutare.path]).catch(() => {});
      return res.status(200).json({ row });
    }
    if (action === 'delete') {
      const { error } = await supabase.from('rezolvari').delete().eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }
    if (action === 'list') {
      const { data: rows, error } = await supabase.from('rezolvari')
        .select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ rows });
    }
    return res.status(400).json({ error: 'Acțiune necunoscută' });
  } catch (err) {
    console.error('rezolvari-admin error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Eroare server' });
  }
};

module.exports.mutaInBucketulPotrivit = mutaInBucketulPotrivit;
