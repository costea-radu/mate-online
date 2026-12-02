// =====================================================================
// test/profiles-citire.test.js — 2 decembrie 2026, auditul tehnic (SB-03):
//   tabela profiles nu mai e citibilă de alți utilizatori sau de vizitatori.
//   Forumul primește numele și poza autorilor prin funcția forum_authors
//   (supabase/audit_SB03a_forum_authors.sql), fără e-mail; bara de căutare
//   folosește numele salvat în postare (author_name). Testul împiedică
//   readucerea citirilor directe din profiles în aceste componente.
// =====================================================================
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('forumul nu citește profiles și nici e-mailurile autorilor (SB-03)', () => {
  const d = read('src/components/Discussions.jsx');
  assert.ok(!/from\('profiles'\)/.test(d), 'forumul nu mai citește tabela profiles');
  assert.ok(!/profile:profiles/.test(d), 'fără join pe profiles (relația nu există și dădea 400)');
  assert.ok(!/p\?\.email/.test(d), 'numele autorului nu mai vine din e-mail');
  assert.match(d, /supabase\.rpc\('forum_authors', \{ ids \}\)/);
  assert.match(d, /\.slice\(0, 200\)/, 'funcția acceptă cel mult 200 de id-uri');
  assert.match(d, /setReplies\(await autoriForum\(data \|\| \[\]\)\)/);
  assert.match(d, /const posts = await autoriForum\(data \|\| \[\]\);/);
  assert.match(d, /: \(post\.author_name \|\| post\._authorName \|\| 'Utilizator'\);/);
});

test('funcția forum_authors întoarce doar numele și poza, doar pentru autori (SB-03)', () => {
  const sql = read('supabase/audit_SB03a_forum_authors.sql');
  assert.match(sql, /returns table \(id uuid, full_name text, avatar_url text\)/);
  assert.match(sql, /exists \(select 1 from public\.discussions d where d\.user_id = p\.id\)/);
  assert.match(sql, /cardinality\(ids\) <= 200/);
  assert.ok(!/email/i.test(sql.replace(/^--.*$/gm, '')), 'funcția nu întoarce e-mailul');
});
