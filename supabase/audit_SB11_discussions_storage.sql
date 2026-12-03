-- =====================================================================
-- Audit SB-11 — bucketul `discussions` (DB-07)
-- Urcare doar în dosarul propriu (<id utilizator>/…); adminul poate urca și în
-- `rezolvari/` (copia de lucru a panoului — api/rezolvari-admin.js mută fișierul
-- în content-files-free sau content-files la salvare, API-02). Listarea: doar
-- dosarul propriu. Fișierele din postări rămân vizibile prin adresa publică.
-- Limite: 10 MB; JPEG, PNG, WebP, PDF (azi existau doar JPEG și PDF).
-- Aplicat pe 3 dec. 2026, ca migrația audit_sb11_discussions_storage.
-- Se poate rula de mai multe ori.
-- =====================================================================

drop policy if exists discussions_insert on storage.objects;
drop policy if exists discussions_insert_own on storage.objects;
create policy discussions_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'discussions'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or ((storage.foldername(name))[1] = 'rezolvari'
          and exists (select 1 from public.profiles p
                      where p.id = (select auth.uid()) and p.is_admin))
    )
  );

drop policy if exists discussions_select on storage.objects;
drop policy if exists discussions_select_own on storage.objects;
create policy discussions_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'discussions'
         and (storage.foldername(name))[1] = (select auth.uid())::text);

update storage.buckets
   set file_size_limit = 10485760,
       allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf']
 where id = 'discussions';

-- ---------------------------------------------------------------------
-- ANULARE (politicile și setările de dinainte, citite pe 3 dec.):
-- drop policy if exists discussions_insert_own on storage.objects;
-- drop policy if exists discussions_select_own on storage.objects;
-- create policy discussions_insert on storage.objects for insert with check ((bucket_id = 'discussions') and (auth.role() = 'authenticated'));
-- create policy discussions_select on storage.objects for select using ((bucket_id = 'discussions') and ((auth.role() = 'authenticated') or (name is not null)));
-- update storage.buckets set file_size_limit = null, allowed_mime_types = null where id = 'discussions';
-- ---------------------------------------------------------------------
