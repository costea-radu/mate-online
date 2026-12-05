# Starea fișierelor SQL din `supabase/`

*Generat pe 3 dec. 2026 (audit SB-10, problema DB-05), actualizat pe 5 dec. 2026 (SB-18), din fișierele din repo și din catalogul bazei de producție (tabele, funcții, politici).*

## Cum se aplică SQL-ul de acum înainte

- Orice schimbare de schemă se aplică prin conectorul Supabase (`apply_migration`). Conectorul o înscrie în jurnalul `supabase_migrations.schema_migrations`, unde se vede ce s-a aplicat și când.
- Fișierul SQL corespunzător se păstrează în `supabase/` (pentru remedierile din audit: `audit_SB<nr>_<subiect>.sql`). E idempotent, are un bloc de anulare și respectă regula din `CLAUDE.md` (RLS + GRANT pentru orice tabelă nouă).
- Ce s-a aplicat: `select version, name from supabase_migrations.schema_migrations order by version;`
- Fișierele marcate ⛔ încep cu o instrucțiune care oprește intenționat rularea lor. Conțin acordări sau politici vechi care ar redeschide probleme închise. Nu se șterg: rămân pentru istoric.
- O bază nouă se reface din backup (planul Pro: backup zilnic), nu rulând scripturile vechi în ordine.

## Rezumat

129 fișiere: 87 aplicate, 4 aplicate și apoi înlocuite parțial (politici, funcții sau tabele schimbate ulterior), 7 blocate (⛔), 31 de alt tip (reparații, date, diagnostic sau cazuri speciale).

Politicile create direct în panou, care nu apar în niciun fișier (constatarea DB-05 din audit): 3 pe Storage și 3 pe `discussion_likes`.

## Fișierele

| Fișier | Stare | Ce creează | Observații |
|---|---|---|---|
| `admin_delete_policy.sql` | aplicat (toate obiectele există) | 1 politici |  |
| `agent_media.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `agent_tasks.sql` | aplicat (toate obiectele există) | 2 tabele, 2 politici |  |
| `agenti_verificare_debug.sql` | aplicat (toate obiectele există) | 3 tabele, 2 funcții |  |
| `ai_alerte.sql` | aplicat (toate obiectele există) | 1 tabele, 2 funcții, 1 politici |  |
| `ai_correct_forms.sql` | aplicat (toate obiectele există) | 1 tabele, 2 funcții, 1 politici |  |
| `ai_limite_cost.sql` | aplicat (toate obiectele există) | 1 tabele, 1 funcții |  |
| `ai_pdf_cache.sql` | aplicat (toate obiectele există) | 1 tabele, 2 funcții, 1 politici |  |
| `ai_pdf_cache_v2.sql` | aplicat (toate obiectele există) | 2 funcții |  |
| `ai_personal_pdf.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `ai_pregen.sql` | aplicat (toate obiectele există) | 1 tabele, 1 funcții, 1 politici |  |
| `ai_public_results.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `ai_rag_v2.sql` | aplicat (toate obiectele există) | 5 funcții |  |
| `ai_topup.sql` | aplicat (toate obiectele există) | 1 tabele, 1 funcții, 1 politici |  |
| `ai_tutor_schema.sql` | aplicat, apoi înlocuit parțial | 6 tabele, 7 funcții, 7 politici | politici care nu (mai) există: conv_own (ai_conversations), msg_own (ai_messages) |
| `ai_tutor_v2.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `ai_tutor_v3.sql` | aplicat (toate obiectele există) | 1 tabele, 3 politici |  |
| `ai_tutor_v4.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `ai_tutor_v5.sql` | aplicat, apoi înlocuit parțial | 4 tabele, 5 funcții, 6 politici | politici care nu (mai) există: dislike_own_write (discussion_likes), dislike_read (discussion_likes) |
| `ai_tutor_v6-delete-notifications.sql` | aplicat (toate obiectele există) | 1 funcții |  |
| `ai_tutor_v6.sql` | aplicat (toate obiectele există) | 2 tabele, 4 politici |  |
| `ai_tutor_v7.sql` | aplicat (toate obiectele există) | 1 tabele, 3 politici |  |
| `ai_tutor_v8.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `ai_tutor_v9.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `articole.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `audit_SB01_profiles_scriere.sql` | aplicat — în jurnalul Supabase (2 dec.) | 1 funcții, 1 politici |  |
| `audit_SB03a_forum_authors.sql` | aplicat — în jurnalul Supabase (2 dec.) | 1 funcții |  |
| `audit_SB03c_profiles_citire.sql` | aplicat — în jurnalul Supabase (2 dec.) | 1 politici |  |
| `audit_SB04_pdf_ref.sql` | aplicat — în jurnalul Supabase (2 dec.) | — |  |
| `audit_SB06_progress_server.sql` | aplicat — în jurnalul Supabase (3 dec.) | — |  |
| `audit_SB07a_ai_scriere.sql` | aplicat — în jurnalul Supabase (3 dec.) | 1 funcții, 2 politici |  |
| `audit_SB07b_ai_limite.sql` | aplicat — în jurnalul Supabase (3 dec.) | — |  |
| `audit_SB11_discussions_storage.sql` | aplicat — în jurnalul Supabase (3 dec.) | 2 politici |  |
| `audit_SB12_handle_new_user.sql` | aplicat — în jurnalul Supabase (3 dec.) | 1 funcții |  |
| `audit_SB13_privilegii.sql` | aplicat — în jurnalul Supabase (3 dec.) | — |  |
| `audit_SB15_urme.sql` | aplicat — în jurnalul Supabase (3 dec.) | 2 tabele, 2 funcții, 2 politici |  |
| `audit_SB16_index_vectorial.sql` | aplicat — în jurnalul Supabase (4 dec.) | — |  |
| `audit_SB17a_curatenie.sql` | aplicat — în jurnalul Supabase (4 dec.) | — |  |
| `audit_SB17b_insigne.sql` | aplicat — în jurnalul Supabase (5 dec.) | — |  |
| `audit_SB18_plafon_sistem.sql` | aplicat — în jurnalul Supabase (5 dec.) | 1 funcții |  |
| `bot_examene.sql` | aplicat (toate obiectele există) | 4 tabele |  |
| `catalog_profesor.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `content_reorder_trigger.sql` | aplicat (toate obiectele există) | 1 funcții |  |
| `continut_generat.sql` | aplicat — în jurnalul Supabase (21 nov.) | 1 tabele, 1 politici |  |
| `continut_generat_proceduri.sql` | aplicat manual (lipsește din jurnal); constrângerea e folosită de fluxul de conținut — nu se modifică | — |  |
| `corectare_pdf.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `curata_descrieri_agent.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `delete_account_function.sql` | aplicat (toate obiectele există) | 1 funcții |  |
| `diagnostic_rezultate_disparute.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `discussions_schema.sql` | aplicat, apoi înlocuit parțial | 1 tabele, 7 politici | politici care nu (mai) există: toți pot citi discuțiile (discussions), utilizatorii autentificați pot posta (discussions), utilizatorii pot edita propriile postări (discussions), utilizatorii pot șterge propriile postări (discussions), discuții publice citire (storage.objects), discuții upload autentificat (storage.objects), discuții ștergere proprie (storage.objects) |
| `discussions_update.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `email_system.sql` | aplicat (toate obiectele există) | 3 tabele |  |
| `explicatii_grila.sql` | aplicat — în jurnalul Supabase (19 nov.) | 1 tabele, 1 politici |  |
| `fise_banca.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `fisiere_model.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `fix_admin_stats_rls.sql` | aplicat (toate obiectele există) | 1 politici |  |
| `fix_content_bucket_private.sql` | aplicat (toate obiectele există) | 1 politici |  |
| `fix_content_rls.sql` | ⛔ NU RULA — blocat (SB-10); înlocuit de fix_content_write_admin_only.sql (doar adminul scrie în content) | 4 politici | politici care nu (mai) există: authenticated users can delete content (content), authenticated users can insert content (content) |
| `fix_content_write_admin_only.sql` | aplicat (toate obiectele există) | 3 politici |  |
| `fix_discussion_likes_unique.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_discussions_profiles_rls.sql` | ⛔ NU RULA — blocat (SB-10); înlocuit de audit_SB03c | 1 politici | politici care nu (mai) există: public profiles readable (profiles) |
| `fix_discussions_storage.sql` | ⛔ NU RULA — blocat; politicile bucketului discussions, înlocuite de audit_SB11 | 3 politici | politici care nu (mai) există: discussions_insert (storage.objects), discussions_select (storage.objects) |
| `fix_google_trigger.sql` | aplicat (toate obiectele există) | 1 funcții |  |
| `fix_grants_v3.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_lints_14aug2026.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_lints_21aug2026.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_lints_6sep2026.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_meditatii_payload_privileges.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_mentor_rls_policies.sql` | aplicat (toate obiectele există) | 2 politici |  |
| `fix_profiles_google.sql` | aplicat (toate obiectele există) | 1 funcții |  |
| `fix_profiles_names.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_public_library_payload_leak.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_rls_info_lints.sql` | aplicat (toate obiectele există) | 7 politici |  |
| `fix_schema_drift_columns.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_security_definer_revoke.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_security_lints_aug2026.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `fix_security_warnings.sql` | ⛔ NU RULA — blocat; politica discussions_select, înlocuită de audit_SB11 | 1 politici | politici care nu (mai) există: discussions_select (storage.objects) |
| `gamificare_lints.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `gamificare_v2.sql` | aplicat (toate obiectele există) | 5 tabele, 3 funcții, 3 politici |  |
| `gamificare_v3_dueluri.sql` | aplicat (toate obiectele există) | 1 tabele |  |
| `gamificare_v4_turnee.sql` | aplicat (toate obiectele există) | 4 tabele |  |
| `gamificare_v5_harta.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `gamificare_v6_public.sql` | aplicat (toate obiectele există) | 1 tabele, 1 politici |  |
| `gamificare_v7_partial.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `gamificare_v8_misiune_zilnica.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `gamification_schema.sql` | aplicat, apoi înlocuit parțial | 1 tabele, 2 politici | politici care nu (mai) există: users can insert own badges (user_badges) |
| `groups_parents_schema.sql` | aplicat (toate obiectele există) | 2 tabele |  |
| `inactive_accounts.sql` | aplicat (toate obiectele există) | 1 tabele |  |
| `make_content_bucket_private.sql` | aplicat (toate obiectele există) | 1 politici |  |
| `medii_si_timp.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `meditatii_focus.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `meditatii_live.sql` | aplicat (toate obiectele există) | 6 tabele, 2 funcții |  |
| `meditatii_schema.sql` | aplicat (toate obiectele există) | 5 tabele, 1 funcții, 10 politici |  |
| `meditatii_teme_finalizare.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `meditatii_v3.sql` | aplicat (toate obiectele există) | 1 tabele, 2 funcții, 2 politici |  |
| `mesagerie.sql` | aplicat (toate obiectele există) | 4 tabele, 5 politici |  |
| `misiune_notificari.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `notificari_fara_bareme.sql` | aplicat — în jurnalul Supabase (21 nov.) | 1 funcții |  |
| `notificari_lectii.sql` | aplicat (toate obiectele există) | 2 tabele, 3 politici |  |
| `pastreaza_date_publice.sql` | aplicat (toate obiectele există) | 3 funcții |  |
| `pastreaza_rezultate.sql` | aplicat (toate obiectele există) | 1 politici |  |
| `pdf_interactiv.sql` | aplicat — în jurnalul Supabase (19 nov.) | — |  |
| `pdf_sursa.sql` | aplicat — în jurnalul Supabase (19 nov.) | — |  |
| `perf_indexes.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `personal_pdfs_bucket.sql` | aplicat (toate obiectele există) | 4 politici |  |
| `plan_pregatire.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `pregatire_zilnica.sql` | aplicat (toate obiectele există) | 2 tabele, 3 politici |  |
| `progress_schema.sql` | ⛔ NU RULA — blocat (SB-10); politicile de scriere, înlocuite de audit_SB06 | 1 tabele, 3 politici | politici care nu (mai) există: users can insert own progress (progress), users can update own progress (progress), users can view own progress (progress) |
| `progress_server_only.sql` | neaplicat ca atare; același efect l-a avut audit_SB06 — nu mai e nevoie | — |  |
| `public_library_pdf.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `raport_storage.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `reset_sort_order-descending.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `reset_sort_order.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `reviews_schema.sql` | aplicat (toate obiectele există) | 2 tabele, 2 funcții, 5 politici |  |
| `reviews_v2.sql` | aplicat (toate obiectele există) | 2 funcții |  |
| `rezolvari_schema.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `rezolvari_schema2.sql` | aplicat (toate obiectele există) | 1 tabele, 2 politici |  |
| `schema.sql` | ⛔ NU RULA — blocat (SB-10); înlocuit parțial de audit_SB01 și storage_fisiere_premium | 2 tabele, 1 funcții, 9 politici | politici care nu (mai) există: free content visible to everyone (content), premium content visible to subscribers (content), users can update own profile (profiles), users can view own profile (profiles), authenticated users can download files (storage.objects), free files visible to everyone (storage.objects), service role can upload files (storage.objects) |
| `seo_agent.sql` | aplicat (toate obiectele există) | 3 tabele, 1 politici |  |
| `set_sort_order.sql` | reparații, date sau diagnostic (rulat o dată; nu creează obiecte) | — |  |
| `setari_ordine_gratuite.sql` | aplicat (toate obiectele există) | 1 tabele, 2 funcții, 1 politici |  |
| `social_posts.sql` | aplicat (toate obiectele există) | 1 tabele |  |
| `statistici_vizitatori.sql` | aplicat — în jurnalul Supabase (19 nov.) | 1 funcții |  |
| `statistici_vizite.sql` | aplicat (toate obiectele există) | 1 tabele, 1 funcții, 1 politici |  |
| `storage_fisiere_premium.sql` | aplicat — în jurnalul Supabase (19 nov. (SB-02)) | 3 politici |  |
| `supabase_grants.sql` | ⛔ NU RULA — blocat (SB-10); înlocuit parțial de audit_SB01, SB03c, SB06 | 16 politici | politici care nu (mai) există: content_modify_service (content), content_select_public (content), discussions_delete_own (discussions), profiles_insert_own (profiles), profiles_select_all (profiles), progress_insert_own (progress), progress_update_own (progress), rezolvari_modify_service (rezolvari), rezolvari_select_public (rezolvari) |
| `teacher_student_schema.sql` | aplicat (toate obiectele există) | 1 funcții |  |
| `teme_elevi.sql` | aplicat (toate obiectele există) | 3 tabele, 6 politici |  |
| `teme_grupa.sql` | aplicat (toate obiectele există) | 4 tabele, 7 politici |  |
