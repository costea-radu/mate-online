// =====================================================================
// src/lib/aiClient.js — client front-end pentru Profesorul Virtual
// Atașează automat userId din sesiunea Supabase la fiecare cerere.
// =====================================================================
import { supabase } from './supabase';
import { authHeaders, getValidSession, forceRefresh } from './api';
import { setAIBudget, markAIBudgetBlocked, refreshAIBudgetSoon } from './aiCredit';
import { setInfo } from './testeSet';

// Rutele AI care CONSUMĂ credite (nu și cele de citire: progres, istoric…).
// După ele, dacă răspunsul nu aduce singur starea creditelor, o cerem noi —
// rar, o dată la 30 de secunde (src/lib/aiCredit.js).
const CONSUMA_CREDITE = /^\/api\/(ai-(chat|correct|exam|generate-interactive|vision|meditatii|practice|assignment|transcribe|handwriting)|rezolva-pdf)/;

async function uid() {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.user?.id || null;
}

async function post(path, body, { keepalive = false } = {}) {
  const session = await getValidSession();
  const userId = session?.user?.id || null;
  if (!userId) throw new Error('Trebuie să fii autentificat pentru a folosi Profesorul Virtual.');
  // `keepalive`: cererea pleacă până la capăt chiar dacă utilizatorul închide
  // fila în aceeași clipă (salvarea parțială a exercițiului).
  const extra = keepalive ? { keepalive: true } : {};
  let res = await fetch(path, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ userId, ...body }),
    ...extra,
  });
  if (res.status === 401) { // token expirat între timp → reîmprospătează și reîncearcă o dată
    await forceRefresh();
    res = await fetch(path, { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ userId, ...body }), ...extra });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `Eroare server (${res.status})`);
    if (data.code === 'PREMIUM_REQUIRED' || res.status === 402) e.premium = true;
    e.code = data.code || null;
    // „✏️ Rezolvă pe PDF" fără abonament: corectările gratuite ale grilei s-au terminat
    if (data.gratuite) e.gratuite = data.gratuite;
    // creditele lunii s-au terminat → banda de avertizare trece pe „blocat"
    if (data.code === 'BUDGET_MONTH') markAIBudgetBlocked();
    throw e;
  }
  // Starea creditelor, dintr-un singur loc pentru toate apelurile AI:
  // ori vine în răspuns (chat), ori o cerem noi, rar, după o acțiune care
  // consumă (corectări, subiecte, foto…).
  if (data && data.aiBudget !== undefined) setAIBudget(data.aiBudget);
  else if (CONSUMA_CREDITE.test(path)) refreshAIBudgetSoon();
  return data;
}

export const aiClient = {
  // Chat-tutor (non-streaming, fallback). mode: 'assistant' | 'tutor' | 'explain' | 'hint'
  chat: ({ message, mode = 'tutor', conversationId = null, context = {}, images = null, imageThumb = null }) =>
    post('/api/ai-chat', { message, mode, conversationId, context, ...(images ? { images, imageThumb } : {}) }),

  // Chat-tutor cu STREAMING. Apelează callback-urile pe măsură ce sosesc datele.
  // onMeta({conversationId, sources}), onDelta(textFragment), onDone({messageId})
  // `signal` (AbortSignal, opțional): butonul „Oprește" din chat întrerupe
  //   cererea — fetch/reader aruncă AbortError, pe care chatul îl tratează
  //   ca „răspuns oprit", nu ca eroare.
  // `regenerate` (opțional): „Regenerează" — serverul NU mai salvează încă o
  //   dată mesajul elevului și scoate răspunsul anterior din istoricul dat
  //   modelului (altfel l-ar repeta).
  // `images` (opțional, Etapa 3): pozele elevului (data URL) merg la model ca
  //   imagini; `imageThumb` = miniatura păstrată în conversație.
  async chatStream({ message, mode = 'tutor', conversationId = null, context = {}, regenerate = false, images = null, imageThumb = null }, { onMeta, onDelta, onDone, signal = null } = {}) {
    const session = await getValidSession();
    const userId = session?.user?.id || null;
    if (!userId) throw new Error('Trebuie să fii autentificat pentru a folosi Profesorul Virtual.');
    const payload = () => JSON.stringify({ userId, message, mode, conversationId, context, regenerate: !!regenerate, ...(images ? { images, imageThumb } : {}) });
    const opts = async () => ({ method: 'POST', headers: await authHeaders(), body: payload(), ...(signal ? { signal } : {}) });
    let res = await fetch('/api/ai-chat-stream', await opts());
    if (res.status === 401) { // token expirat → reîmprospătează și reîncearcă o dată
      await forceRefresh();
      res = await fetch('/api/ai-chat-stream', await opts());
    }
    if (!res.ok || !res.body) {
      const d = await res.json().catch(() => ({}));
      const e = new Error(d.error || `Eroare server (${res.status})`);
      // și pe ruta de streaming, un 402 trebuie să pornească bannerul de abonare
      if (res.status === 402 || d.code === 'PREMIUM_REQUIRED') e.premium = true;
      throw e;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const handle = (line) => {
      const t = line.trim();
      if (!t) return;
      let frame; try { frame = JSON.parse(t); } catch { return; }
      if (frame.type === 'meta') onMeta?.(frame);
      else if (frame.type === 'delta') onDelta?.(frame.text);
      else if (frame.type === 'done') {
        if (frame.aiBudget !== undefined) setAIBudget(frame.aiBudget);
        onDone?.(frame);
      }
      else if (frame.type === 'error') { const e = new Error(frame.error); if (frame.code === 'PREMIUM_REQUIRED') e.premium = true; e.code = frame.code || null; if (frame.code === 'BUDGET_MONTH') markAIBudgetBlocked(); throw e; }
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) handle(line);
      }
      // ultima linie, fără „\n" la final (ex. cadrul „done" trimis chiar înainte
      // de închiderea fluxului): fără flush, onDone nu se mai apela și mesajul
      // rămânea blocat în „streaming" (fără KaTeX, fără butoane)
      buf += dec.decode();
      if (buf.trim()) handle(buf);
    } finally {
      try { await reader.cancel(); } catch { /* fluxul e deja închis */ }
    }
  },

  // Antrenament (efemer)
  generate: ({ category = null, topic = '', difficulty = 'mediu' }) =>
    post('/api/ai-practice', { action: 'generate', category, topic, difficulty }),
  check: ({ token, studentAnswer = '', studentWork = '' }) =>
    post('/api/ai-practice', { action: 'check', token, studentAnswer, studentWork }),
  // Dezvăluie enunț+răspuns+rezolvare (pentru export PDF) — doar abonați
  reveal: ({ token }) => post('/api/ai-practice', { action: 'reveal', token }),

  // Generator de teste de examen (model oficial) — doar abonați.
  // chapters: liste de TITLURI de capitole — itemii vin doar din ele (opțional)
  // barem: false = „📄 Fără barem" (4 nov. 2026): fără rezolvări, mai rapid și mai ieftin
  generateExam: ({ examType, instructions = '', dataMode = 'modify', chapters = [], barem = true }) =>
    post('/api/ai-exam', { examType, instructions, dataMode, chapters, ...(barem === false ? { barem: false } : {}) }),

  // Generator de exerciții/teste interactive (HTML) — admin sau abonat.
  // kind: 'exercitiu' (implicit) | 'test' + count = numărul de itemi ai testului (4–24)
  // qtype: 'mixt' (implicit) | 'grila' (toate cu 4 variante) | 'redactare' (toate cu răspuns liber)
  // durationMin/oficiu: timpul de lucru și punctele din oficiu (apar pe test și
  //   ghidează AI-ul la numărul/dificultatea itemilor)
  // sourceText: materialul încărcat de profesor (poză / PDF / Word) — când
  //   există, itemii se compun DIN EL, nu din baza de date
  // model: „📐 Test după model" — structura testului-model (analyzeModel),
  //   eventual modificată de profesor: testul nou are exact exercițiile ei
  generateInteractive: ({ category = null, topic = '', difficulty = 'mediu', dataMode = 'modify', chapters = [], kind = 'exercitiu', count = null, qtype = 'mixt', durationMin = null, oficiu = null, sourceText = '', model = null, barem = true }) =>
    post('/api/ai-generate-interactive', { category, topic, difficulty, dataMode, chapters, kind, count, qtype, durationMin, oficiu, sourceText, ...(model ? { model } : {}), ...(barem === false ? { barem: false } : {}) }),
  // „📐 Test după model": citește STRUCTURA unui test al profesorului (textul
  //   extras în pagină din PDF / Word / poză) → { model: { title, category,
  //   difficulty, durationMin, oficiu, exercises:[{ type, topic, statement,
  //   points, difficulty }] } }. Nu generează nimic.
  analyzeModel: ({ modelText }) => post('/api/ai-generate-interactive', { action: 'model', modelText }),

  // Agenți Claude (admin): generator exerciții + SEO/marketing
  exerciseAgent: (payload) => post('/api/ai-exercise-agent', payload),
  seoAgent: (payload) => post('/api/ai-seo-agent', payload),

  // Task-urile programate ale agentului de exerciții (admin):
  // list / create / update / toggle / delete / run_now / runs / run_result / post_run / delete_run
  agentTasks: (payload) => post('/api/agent-tasks', payload),

  // Coada de aprobare a agentului SEO (admin): list / approve / reject / revert
  seoActions: (payload) => post('/api/seo-actions', payload),

  // Rank-tracking (admin): evoluția pozițiilor din gsc_snapshots + efectul acțiunilor
  seoRank: (payload) => post('/api/seo-rank', payload),

  // Calendarul social (admin): list / publish_now / mark_posted / cancel / retry / refresh_metrics
  socialQueue: (payload) => post('/api/social-queue', payload),

  // Newsletter (admin): campanii scrise de agentul SEO, trimise pe email
  newsletter: (payload) => post('/api/newsletter', payload),

  // Meditații cu Profesorul Virtual (payload: { action, ... })
  // Acțiuni: state · setup · assessment_submit · lesson · exercises ·
  // submit_set · remediation · homework_assign/list/start/submit ·
  // review_start · simulare · set_style · mentor_report · reset
  meditatii: (payload) => post('/api/ai-meditatii', payload),
  // Scorul unui test interactiv, VERIFICAT pe server din răspunsuri (Etapa 3)
  // pdfId + itemi (19 nov. 2026): testul deschis din PDF-ul lui („🧩 Interactiv") — exercițiile
  // rezolvate aici intră și în punctajul cumulat al PDF-ului (api/_lib/punctajCumulat.js)
  // grant (audit SB-06): tema trimisă cu „premium gratuit" — serverul acceptă scorul la testul Premium
  scoreSubmit: ({ contentId, answers, score, maxScore, durationSec = 0, duelId = null, partial = false, keepalive = false, pdfId = null, itemi = null, grant = null }) =>
    post('/api/ai-score',
      { contentId, answers, score, maxScore, durationSec, ...(duelId ? { duelId } : {}), ...(partial ? { partial: true } : {}), ...(pdfId ? { pdfId, itemi: Array.isArray(itemi) ? itemi.slice(0, 120) : null } : {}), ...(grant ? { grant } : {}) },
      { keepalive }),

  // Dueluri 1-la-1 (api/duel.js): list · optiuni · create · respond · set_open
  duel: (payload = {}) => post('/api/duel', { action: 'list', ...payload }),

  // Turnee de grupă (api/turneu.js): list · optiuni · materiale · create ·
  // update (editare: titlu, mesaj, durată, exerciții) · delete (admin) · close · join
  turneu: (payload = {}) => post('/api/turneu', { action: 'list', ...payload }),

  // Harta capitolelor (api/harta.js): state · unlock
  harta: (payload = {}) => post('/api/harta', { action: 'state', ...payload }),

  // Arena matematică — XP, streak, misiunea zilei, liga săptămânală
  // (supabase/gamificare_v2.sql · api/gamificare.js)
  gamificare: (payload = {}) => post('/api/gamificare', { action: 'state', ...payload }),

  // Progres + feedback
  progress: () => post('/api/ai-progress', {}),
  feedback: ({ messageId, value, note = null }) => post('/api/ai-feedback', { messageId, value, note }),

  // Pachet AI suplimentar (top-up de buget): întoarce { url } către Stripe Checkout
  topupCheckout: (pack) => post('/api/create-checkout', { type: 'topup', pack }),

  // Foto-rezolvare: transcrie exercițiul dintr-o imagine (data URL)
  visionExtract: ({ imageBase64, note = '' }) => post('/api/ai-vision', { imageBase64, note }),

  // „✍️ Foaie de lucru" → „🎓 Cere corectarea": SCRISUL DE MÂNĂ (imaginea foii,
  // în 1–6 bucăți — exportSheet din SpatiuDeLucru.jsx) merge direct la corector,
  // care îl citește și îl punctează după barem (api/ai-handwriting.js). Premium.
  // context = { pdf, contentId, category, title, meditatii }; exerciseText =
  // enunțul (la exercițiile interactive: cu rezolvarea oficială, pentru model).
  corectareScris: ({ images, thumb = null, grid = null, conversationId = null, context = {}, exerciseText = '' }) =>
    post('/api/ai-handwriting', { action: 'correct', images, thumb, grid, conversationId, context, exerciseText }),

  // „✏️ Rezolvă pe PDF" → „✅ Corectează" (api/rezolva-pdf.js): grilele încercuite pe
  // PDF (recunoscute în browser) se punctează după barem, fără AI; zonele scrise de
  // mână (imagini ale paginii cu scrisul pe ea) le corectează corectorul — Premium.
  rezolvaPdf: (payload) => post('/api/rezolva-pdf', payload),

  // ── Corectarea cu punctaj a testelor / exercițiilor PDF („Răspunde în chat") ──
  // Textul unui PDF încărcat de elev direct în chat (temă, fișă, variantă)
  correctPdfText: ({ fileBase64 }) => post('/api/ai-correct', { action: 'pdf_text', fileBase64 }),
  // Textul unui fișier WORD (.docx) încărcat — fișa de lucru a profesorului
  correctDocxText: ({ fileBase64 }) => post('/api/ai-correct', { action: 'docx_text', fileBase64 }),
  // Formularul de răspuns: câmpuri pe exerciții și subpuncte a), b), c) — din barem
  // (categoria activează punctajele oficiale: EN 5p/grilă + a)2p/b)3p; BAC 5p)
  // Pentru un test din platformă (contentId) serverul recitește SINGUR textul și
  // baremul (nu mai are încredere în cele din browser); răspunsul include un
  // `token` semnat care se trimite înapoi la corectare.
  // La un material din Biblioteca utilizatorilor (libraryId) — la fel, de pe server.
  correctForm: ({ testText, baremText = '', title = '', category = null, contentId = null, libraryId = null }) =>
    post('/api/ai-correct', { action: 'form', testText, baremText, title, category, contentId, libraryId }),
  // Corectarea: AI-ul primește testul + baremul + răspunsurile și dă punctajul
  correctGrade: (payload) => post('/api/ai-correct', { action: 'grade', ...payload }),

  // Profesor: stăpânirea AI a unui elev al său + raport agregat
  teacherStudentMastery: (studentId) => post('/api/ai-teacher', { action: 'student', studentId }),
  teacherReport: ({ groupId = null } = {}) => post('/api/ai-teacher', { action: 'report', groupId }),

  // Notificări
  notifications: () => post('/api/ai-notify', { action: 'list' }),
  notificationsUnread: () => post('/api/ai-notify', { action: 'unread_count' }),
  notificationRead: ({ id = null, kind = null, all = false }) => post('/api/ai-notify', { action: 'read', id, kind, all }),
  sendBroadcast: ({ title, body = null, url = null, type = 'update' }) => post('/api/ai-notify', { action: 'broadcast', title, body, url, type }),

  // Activitatea unui copil (pentru părinte)
  activityChildren: () => post('/api/ai-activity', { action: 'children' }),
  activityDetail: ({ studentId }) => post('/api/ai-activity', { action: 'detail', studentId }),

  // Teme profesor → elev
  // meta: { durationMin, oficiu } — elevul primește testul cu același
  // cronometru și cu aceleași puncte din oficiu ca la generare
  assignmentCreateInteractive: ({ html = null, questions = null, title = null, category = null, topic = null, meta = null }) =>
    post('/api/ai-assignment', { action: 'create', kind: 'interactive', html, questions, title, category, topic, meta }),
  assignmentCreatePractice: ({ token, title = null }) =>
    post('/api/ai-assignment', { action: 'create', kind: 'practice', token, title }),
  assignmentGet: ({ id }) => post('/api/ai-assignment', { action: 'get', id }),
  assignmentCreateFromPublic: ({ publicId }) => post('/api/ai-assignment', { action: 'create', fromPublicId: publicId }),
  assignmentSubmit: ({ id, answer = '', work = '', score = null, maxScore = null }) =>
    post('/api/ai-assignment', { action: 'submit', id, answer, work, score, maxScore }),
  assignmentResults: () => post('/api/ai-assignment', { action: 'results' }),
  assignmentsMine: () => post('/api/ai-assignment', { action: 'mine' }),
  assignmentDelete: ({ id }) => post('/api/ai-assignment', { action: 'delete', id }),
  assignmentStudents: () => post('/api/ai-assignment', { action: 'students' }),
  assignmentSend: ({ assignmentId, studentId }) => post('/api/ai-assignment', { action: 'send', assignmentId, studentId }),

  // ── TEST pe GRUPĂ: un singur link, teste DIFERITE per elev ────────────────
  //    (api/group-assignment.js + supabase/teme_grupa.sql)
  groupAssignmentGroups: () => post('/api/group-assignment', { action: 'groups' }),
  groupAssignmentCatalog: ({ source, category = null, format = 'interactive', q = '' }) =>
    post('/api/group-assignment', { action: 'catalog', source, category, format, q }),
  groupAssignmentCreate: (payload) => post('/api/group-assignment', { action: 'create', ...payload }),
  groupAssignmentsMine: () => post('/api/group-assignment', { action: 'mine' }),
  groupAssignmentReport: ({ id }) => post('/api/group-assignment', { action: 'report', id }),
  groupAssignmentRename: ({ id, title }) => post('/api/group-assignment', { action: 'rename', id, title }),
  groupAssignmentLeaderboard: ({ groupId = null } = {}) =>
    post('/api/group-assignment', { action: 'leaderboard', groupId }),
  groupAssignmentDelete: ({ id }) => post('/api/group-assignment', { action: 'delete', id }),
  groupAssignmentOpen: ({ id }) => post('/api/group-assignment', { action: 'open', id }),
  groupAssignmentPick: ({ pickId }) => post('/api/group-assignment', { action: 'pick', pickId }),
  groupAssignmentScore: ({ pickId, score, maxScore }) =>
    post('/api/group-assignment', { action: 'score', pickId, score, maxScore }),
  // Testul pe grupă oprește mesageria cât timp e în desfășurare
  groupAssignmentTestStart: ({ pickId }) => post('/api/group-assignment', { action: 'test_start', pickId }),
  groupAssignmentTestEnd: ({ pickId }) => post('/api/group-assignment', { action: 'test_end', pickId }),
  // a expirat timpul de lucru → testul se închide singur
  groupAssignmentTimeUp: ({ pickId }) => post('/api/group-assignment', { action: 'time_up', pickId }),

  // ── TEME: exercițiile bifate de profesor, aceleași pentru toți elevii vizați
  //    — pe grupă sau pe un singur elev (api/homework.js + supabase/teme_elevi.sql)
  homeworkCatalog: ({ sources = ['site'], category = null, format = null, q = '' } = {}) =>
    post('/api/homework', { action: 'catalog', sources, category, format, q }),
  homeworkCreate: (payload) => post('/api/homework', { action: 'create', ...payload }),
  homeworkMine: () => post('/api/homework', { action: 'mine' }),
  homeworkReport: ({ id }) => post('/api/homework', { action: 'report', id }),
  homeworkRename: ({ id, title }) => post('/api/homework', { action: 'rename', id, title }),
  homeworkDelete: ({ id }) => post('/api/homework', { action: 'delete', id }),
  homeworkStudentList: () => post('/api/homework', { action: 'student_list' }),
  // 📝 „Creează o temă elevului" (asistentul părinților, 11 nov. 2026): tema se alege
  // automat, FĂRĂ AI — pe nivelul elevului (clasa, ce n-a făcut / sub 70%) sau un
  // subiect de examen din site
  homeworkAutoOptions: () => post('/api/homework', { action: 'auto_options' }),
  homeworkAuto: ({ studentId, fel = 'nivel', clasa = null, examen = null, numar = 5, dueAt = null, note = null } = {}) =>
    post('/api/homework', { action: 'auto_create', studentId, fel, clasa, examen, numar, dueAt, note }),
  // 📒 catalogul profesorului: note, plusuri, minusuri, aprecieri (api/teacher-manage.js)
  catalogMine: () => post('/api/teacher-manage', { action: 'my_marks' }),
  catalogAdd: ({ studentId, kind, value = null, title = null, comment = null }) =>
    post('/api/teacher-manage', { action: 'add_mark', studentId, kind, value, title, comment }),
  catalogDelete: ({ markId }) => post('/api/teacher-manage', { action: 'delete_mark', markId }),
  homeworkOpen: ({ id }) => post('/api/homework', { action: 'open', id }),
  homeworkScore: ({ progressId, score = null, maxScore = null, done = true }) =>
    post('/api/homework', { action: 'score', progressId, score, maxScore, done }),

  // ── MESAGERIE (tip messenger) pe grupele profesorului ─────────────────────
  //    (api/messages.js + supabase/mesagerie.sql)
  chatThreads: () => post('/api/messages', { action: 'threads' }),
  chatMembers: ({ groupId }) => post('/api/messages', { action: 'members', groupId }),
  chatDirect: ({ otherId }) => post('/api/messages', { action: 'direct', otherId }),
  chatMessages: ({ threadId, limit = 80 }) => post('/api/messages', { action: 'messages', threadId, limit }),
  chatSend: ({ threadId, body = '', attachment = null }) =>
    post('/api/messages', { action: 'send', threadId, body, attachment }),
  chatRead: ({ threadId }) => post('/api/messages', { action: 'read', threadId }),
  chatUnread: () => post('/api/messages', { action: 'unread' }),
  chatAttachables: () => post('/api/messages', { action: 'attachables' }),

  // ── COLEGI (pe tot site-ul): oricine poate căuta pe oricine, pe CATEGORII ─
  //    profesor → colegi / elevi / părinți; elev → colegi / profesori /
  //    părinți; părinte → alți părinți / profesori / elevi (api/colegi.js).
  //    `role` = categoria în care caut; lipsă → categoria mea.
  colegiList: () => post('/api/colegi', { action: 'list' }),
  colegiSearch: ({ q, role = null }) => post('/api/colegi', { action: 'search', q, role }),
  colegiRequest: ({ otherId }) => post('/api/colegi', { action: 'request', otherId }),
  colegiRespond: ({ id, accept = true }) => post('/api/colegi', { action: 'respond', id, accept }),
  colegiRemove: ({ otherId }) => post('/api/colegi', { action: 'remove', otherId }),
  colegiSetVisible: ({ visible }) => post('/api/colegi', { action: 'set_visible', visible }),

  // Anunțuri admin (listă + ștergere)
  broadcastList: () => post('/api/ai-notify', { action: 'broadcast_list' }),
  broadcastDelete: ({ id }) => post('/api/ai-notify', { action: 'broadcast_delete', id }),
  broadcastDeleteByContent: ({ contentId }) => post('/api/ai-notify', { action: 'broadcast_delete_by_content', contentId }),

  // Biblioteca utilizatorilor (teste publice)
  publicPublish: ({ kind, title, category = null, topic = null, payload }) =>
    post('/api/ai-public', { action: 'publish', kind, title, category, topic, payload }),
  publicList: ({ q = '', category = null } = {}) => post('/api/ai-public', { action: 'list', q, category }),
  publicGet: ({ id }) => post('/api/ai-public', { action: 'get', id }),
  publicSetFree: ({ id, isFree }) => post('/api/ai-public', { action: 'set_free', id, isFree }),
  // Materiale ÎNCĂRCATE din poze: textul paginilor (modelul de vedere, o dată, la încărcare)
  publicTranscribe: ({ images }) => post('/api/ai-public', { action: 'transcribe', images }),

  // Cont
  accountDelete: () => post('/api/ai-account', { action: 'delete' }),
  accountCheckUsername: ({ username }) => post('/api/ai-account', { action: 'check_username', username }),
  publicDelete: ({ id }) => post('/api/ai-public', { action: 'delete', id }),
  publicRecord: ({ id, score, maxScore }) => post('/api/ai-public', { action: 'record', id, score, maxScore }),

  // Voce: transcriere audio (fallback STT)
  transcribe: ({ audioBase64, mime = 'audio/webm' }) => post('/api/ai-transcribe', { audioBase64, mime }),

  // Textul unui PDF deschis — ca Profesorul Virtual să „vadă" exercițiile din el.
  // contentId = material din platformă; libraryId = din Biblioteca utilizatorilor
  // (PDF publicat / încărcat de profesor sau test generat — /pdf-viewer?lib=<id>)
  pdfContext: ({ contentId = null, libraryId = null }) => post('/api/ai-pdf-context', libraryId && !contentId ? { libraryId } : { contentId }),
  // Admin (Etapa 2, 3.1): asocierea test ↔ barem confirmată manual.
  //   candidates → { candidates:[{id,title,isBarem}], current:{barem,baremStatus,override} }
  //   set_barem  → baremId=null revine la potrivirea automată
  pdfBaremCandidates: ({ contentId }) => post('/api/ai-pdf-context', { contentId, action: 'candidates' }),
  pdfSetBarem: ({ contentId, baremId }) => post('/api/ai-pdf-context', { contentId, action: 'set_barem', baremId: baremId || null }),

  // Conversații (citite direct din Supabase, protejate de RLS)
  async listConversations(limit = 20) {
    const userId = await uid();
    if (!userId) return [];
    const { data } = await supabase.from('ai_conversations')
      .select('id, title, updated_at').eq('user_id', userId)
      .order('updated_at', { ascending: false }).limit(limit);
    return data || [];
  },
  async getMessages(conversationId) {
    const { data } = await supabase.from('ai_messages')
      .select('id, role, content, mode, metadata, created_at')
      .eq('conversation_id', conversationId).order('created_at', { ascending: true });
    // răspunsurile înlocuite prin „Regenerează" rămân în DB (marcate), dar nu se mai afișează
    return (data || []).filter((m) => !(m.metadata && m.metadata.superseded === true));
  },

  // Admin: indexare bază de cunoștințe
  ingest: (action) => post('/api/ai-ingest', { action }),

  // ── Biblioteca personală (privată, RLS proprietar): teste/exerciții generate ──
  async saveLibraryItem(item) {
    const userId = await uid();
    if (!userId) throw new Error('Trebuie să fii autentificat.');
    const { data, error } = await supabase.from('ai_personal_items')
      .insert({ user_id: userId, ...item }).select('id').single();
    if (error) throw new Error(error.message);
    return data?.id || null;
  },
  // Salvează un PDF (ex. subiect combinat exact) în bibliotecă: fișierul merge
  // în Storage (bucket privat 'personal-pdfs'), în tabel rămâne doar calea.
  // Base64 în payload NU merge pentru fișiere mari: API-ul Supabase respinge
  // cererile JSON de peste ~1 MB cu eroarea 413 — de aceea „nu se salvau”.
  // `extra` intră în payload (ex. { text, pageTexts } ale subiectului combinat —
  // le citește Profesorul Virtual după publicare, în locul textului din fișier).
  async savePdfLibraryItem({ title, category = null, topic = null, blob, sources = [], extra = {} }) {
    const userId = await uid();
    if (!userId) throw new Error('Trebuie să fii autentificat.');
    if (blob.size > 24 * 1024 * 1024) throw new Error('PDF-ul e prea mare pentru bibliotecă (max 24 MB).');
    const path = `${userId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
    const { error: upErr } = await supabase.storage.from('personal-pdfs')
      .upload(path, blob, { contentType: 'application/pdf', upsert: false });
    if (upErr) {
      // instalări fără bucket: doar PDF-urile mici mai încap ca base64 în payload
      if (blob.size <= 700 * 1024) {
        const b64 = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
          fr.onerror = reject; fr.readAsDataURL(blob);
        });
        return this.saveLibraryItem({ kind: 'pdf', title, category, topic, payload: { ...extra, pdfBase64: b64, sources } });
      }
      throw new Error(`Storage indisponibil (${upErr.message}). Rulează scriptul supabase/personal_pdfs_bucket.sql în Supabase → SQL Editor.`);
    }
    try {
      return await this.saveLibraryItem({ kind: 'pdf', title, category, topic, payload: { ...extra, pdfPath: path, bucket: 'personal-pdfs', sources } });
    } catch (e) {
      await supabase.storage.from('personal-pdfs').remove([path]).catch(() => {});
      const hint = /check|constraint|kind/i.test(e.message) ? ' — rulează scriptul supabase/personal_pdfs_bucket.sql (permite kind=pdf).' : '';
      throw new Error(e.message + hint);
    }
  },
  // ÎNCARCĂ UN MATERIAL în Biblioteca utilizatorilor (profesor / admin) — PDF-ul
  // gata făcut (din PDF, Word sau poze: src/lib/materialPdf.js) merge în folderul
  // profesorului din bucketul privat, rămâne și în „Testele și exercițiile mele"
  // și se publică (serverul face copia publică — api/ai-public.js → publish).
  // extra = { source, fileName, pages, text?, pageTexts? } → payload-ul PDF-ului.
  // Întoarce { publicId, privateId, title }.
  async uploadMaterial({ title, category = null, topic = null, blob, extra = {} }) {
    const userId = await uid();
    if (!userId) throw new Error('Trebuie să fii autentificat.');
    if (!blob || !blob.size) throw new Error('Nu am niciun fișier de încărcat.');
    if (blob.size > 24 * 1024 * 1024) throw new Error('Fișierul e prea mare (cel mult 24 MB).');
    const path = `${userId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
    const { error: upErr } = await supabase.storage.from('personal-pdfs')
      .upload(path, blob, { contentType: 'application/pdf', upsert: false });
    if (upErr) throw new Error(`Încărcarea a eșuat (${upErr.message}). Dacă persistă: scriptul supabase/personal_pdfs_bucket.sql trebuie rulat în Supabase.`);
    const payload = { pdfPath: path, bucket: 'personal-pdfs', origin: 'upload', ...extra };
    // copia privată, în „Testele și exercițiile mele" (dacă nu merge, publicăm oricum)
    let privateId = null;
    try { privateId = await this.saveLibraryItem({ kind: 'pdf', title, category, topic, payload }); }
    catch (e) { console.warn('uploadMaterial: copia privată nu s-a salvat:', e.message); }
    try {
      const r = await post('/api/ai-public', { action: 'publish', kind: 'pdf', title, category, topic, payload });
      return { publicId: r.id, privateId, title: r.title || title };
    } catch (e) {
      if (!privateId) await supabase.storage.from('personal-pdfs').remove([path]).catch(() => {});
      throw e;
    } finally {
      // fără copie privată, fișierul din folderul profesorului nu mai folosește la nimic
      if (!privateId) supabase.storage.from('personal-pdfs').remove([path]).catch(() => {});
    }
  },
  // TESTE PDF COMBINATE (31 oct. 2026) — din 1 nov. 2026 în „👥 Teste diferite /
  // elev" → „🎓 Subiectele de examen" (src/components/CombinedPdfGenerator.jsx). Fiecare PDF:
  //   1. merge în folderul profesorului din bucketul privat (ca uploadMaterial);
  //   2. rămâne în „Testele și exercițiile mele" (copia privată — pe ea o primesc
  //      elevii prin testul pe grupă, fără abonament);
  //   3. se publică în „Biblioteca utilizatorilor" (serverul face copia publică);
  //      copia privată ține minte publicarea (`publicId`), ca „🏛️ Publică" din
  //      „Testele mele" să nu facă un duplicat.
  // Dacă publicarea pică, testul rămâne salvat (publishError) — se poate publica
  // mai târziu din „Testele și exercițiile mele".
  // Întoarce { privateId, publicId, title, publishError }.
  // `syncTitle`: titlul copiei private îl urmează pe cel public („X 2" la un nume
  // deja publicat); la seturile de teste diferite titlul cerut rămâne neschimbat.
  // Întoarce și `payload` (seturile ascund variantele scriind în el `setId`).
  async saveCombinedPdf({ title, category = null, topic = null, blob, extra = {}, publish = true, syncTitle = true }) {
    const userId = await uid();
    if (!userId) throw new Error('Trebuie să fii autentificat.');
    if (!blob || !blob.size) throw new Error('PDF-ul generat e gol.');
    if (blob.size > 24 * 1024 * 1024) throw new Error('PDF-ul e prea mare (cel mult 24 MB).');
    const path = `${userId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
    const { error: upErr } = await supabase.storage.from('personal-pdfs')
      .upload(path, blob, { contentType: 'application/pdf', upsert: false });
    if (upErr) throw new Error(`Salvarea PDF-ului a eșuat (${upErr.message}). Dacă persistă: scriptul supabase/personal_pdfs_bucket.sql trebuie rulat în Supabase.`);
    const payload = { ...extra, pdfPath: path, bucket: 'personal-pdfs' };
    let privateId;
    try { privateId = await this.saveLibraryItem({ kind: 'pdf', title, category, topic, payload }); }
    catch (e) {
      await supabase.storage.from('personal-pdfs').remove([path]).catch(() => {});
      throw e;
    }
    if (!publish) return { privateId, publicId: null, title, publishError: null, payload };
    try {
      // copia publică nu are nevoie de lista variantelor private (doar câte sunt)
      const pub = payload.set ? { ...payload, set: { ...payload.set, childIds: [] } } : payload;
      const r = await post('/api/ai-public', { action: 'publish', kind: 'pdf', title, category, topic, payload: pub });
      const finalTitle = syncTitle ? (r.title || title) : title;
      const withPub = { ...payload, publicId: r.id };
      try {
        await supabase.from('ai_personal_items')
          .update({ title: finalTitle, payload: withPub }).eq('id', privateId);
      } catch { /* doar semnul publicării — testul e salvat și publicat oricum */ }
      return { privateId, publicId: r.id, title: finalTitle, publicTitle: r.title || title, publishError: null, payload: withPub };
    } catch (e) {
      return { privateId, publicId: null, title, publishError: e.message || 'publicarea a eșuat', payload };
    }
  },
  // SETUL DE TESTE DIFERITE (1 nov. 2026 — src/lib/testeSet.js): când „👥 Teste
  // diferite / elev" face mai multe teste, în „Testele și exercițiile mele" intră
  // UN SINGUR element — PDF-ul cu toate variantele („25 de teste grilă diferite,
  // pentru 25 de elevi") —, publicat în bibliotecă dacă se cere. Variantele,
  // salvate deja separat (children: [{ id, payload }]), se ASCUND în spatele lui
  // (payload.setId): pe ele le folosește testul pe grupă, câte una pe elev.
  //   kind 'exam' → `exam` = setul (buildExamSet), tipărit de examPrint.js;
  //   kind 'pdf'  → `blob` = PDF-ul unit (variantele decupate exact), + `extra`.
  // Întoarce { privateId, publicId, title, publicTitle, publishError, hidden }.
  async saveTestSet({ kind = 'exam', title, category = null, topic = null, exam = null, blob = null, extra = {}, children = [], grila = false, publish = true }) {
    const kids = (children || []).filter((c) => c && c.id);
    const set = setInfo(kids.map((c) => c.id), { grila, kind });
    let r;
    if (kind === 'pdf') {
      r = await this.saveCombinedPdf({ title, category, topic, blob, extra: { ...extra, set }, publish, syncTitle: false });
    } else {
      const payload = { exam, set };
      const privateId = await this.saveLibraryItem({ kind: 'exam', title, category, topic, payload });
      r = { privateId, publicId: null, title, publicTitle: null, publishError: null };
      if (publish) {
        try {
          const p = await post('/api/ai-public', { action: 'publish', kind: 'exam', title, category, topic, payload: { exam, set: { ...set, childIds: [] } } });
          r.publicId = p.id || null;
          r.publicTitle = p.title || title;
          if (p.id) {
            try { await supabase.from('ai_personal_items').update({ payload: { ...payload, publicId: p.id } }).eq('id', privateId); }
            catch { /* doar semnul publicării */ }
          }
        } catch (e) { r.publishError = e.message || 'publicarea a eșuat'; }
      }
    }
    // variantele, ascunse în spatele setului (câte 6 deodată)
    let hidden = 0;
    const queue = kids.filter((c) => c.payload);
    for (let i = 0; i < queue.length; i += 6) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await Promise.all(queue.slice(i, i + 6).map((c) => supabase.from('ai_personal_items')
        .update({ payload: { ...c.payload, setId: r.privateId } }).eq('id', c.id)
        .then(({ error }) => !error, () => false)));
      hidden += ok.filter(Boolean).length;
    }
    return { ...r, hidden };
  },
  // variantele unui set (în ordinea lor), pentru „Testele și exercițiile mele"
  async getLibraryItems(ids) {
    const list = (ids || []).filter(Boolean);
    if (!list.length) return [];
    const { data } = await supabase.from('ai_personal_items').select('id, kind, title, category, topic, payload').in('id', list);
    const pos = new Map(list.map((id, i) => [id, i]));
    return (data || []).sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
  },
  // Următorul număr pentru „Test combinat nr. N" — după testele combinate deja
  // salvate de profesor, ca numerotarea să continue de la un lot la altul (și
  // titlurile din „Biblioteca utilizatorilor" să nu se repete).
  // (1 nov. 2026: numără și testele kind 'exam' — „🔢 Schimbă numerele" la
  //  „👥 Teste diferite / elev" face tot „Test combinat nr. N", ca JSON de examen)
  async nextCombinedTestNumber() {
    return this.nextNumberedTitle('Test combinat nr.');
  },
  // Următorul N pentru titlurile „<prefix> N" ale profesorului (PDF, examene,
  // teste interactive) — „Test din fișe nr. N" la testele din fișele claselor.
  async nextNumberedTitle(prefix) {
    const userId = await uid();
    if (!userId) return 1;
    const { data } = await supabase.from('ai_personal_items').select('title')
      .eq('user_id', userId).in('kind', ['pdf', 'exam', 'interactive']).ilike('title', `${prefix}%`).limit(5000);
    const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(\\d+)`);
    let max = 0;
    (data || []).forEach((r) => {
      const m = re.exec(r.title || '');
      if (m) max = Math.max(max, Number(m[1]));
    });
    return max + 1;
  },
  // ── Banca de exerciții din fișele claselor 5–12 (api/fise.js) ──
  // fișele PDF ale clasei + starea lor (citită / necitită / se citește)
  fiseList: ({ category }) => post('/api/fise', { action: 'list', category }),
  // grupele unei fișe (nivele / tipuri / secțiuni) cu exercițiile lor; fișa
  // necitită se citește acum, o singură dată (1–3 minute) → { reading:true } dacă
  // o citește deja altcineva. refresh = admin: citește din nou.
  fiseBank: ({ contentId, refresh = false }) => post('/api/fise', { action: 'bank', contentId, refresh }),
  // Descarcă PDF-ul unui element din bibliotecă (Storage sau base64 vechi) ca Blob.
  async getLibraryPdfBlob(payload) {
    // PDF publicat: serverul a atașat un URL semnat (bucketul e privat,
    // descărcarea directă merge doar pentru proprietar)
    if (payload?.signedUrl) {
      const r = await fetch(payload.signedUrl);
      if (!r.ok) throw new Error('PDF-ul nu a putut fi descărcat.');
      return await r.blob();
    }
    if (payload?.pdfPath) {
      const { data, error } = await supabase.storage.from(payload.bucket || 'personal-pdfs').download(payload.pdfPath);
      if (error || !data) throw new Error(error?.message || 'PDF-ul nu a putut fi descărcat.');
      return data;
    }
    if (payload?.pdfBase64) {
      const bin = atob(payload.pdfBase64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: 'application/pdf' });
    }
    throw new Error('Elementul nu conține un PDF.');
  },
  async updateLibraryScore(id, score, maxScore) {
    const { error } = await supabase.from('ai_personal_items')
      .update({ score, max_score: maxScore, completed_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error(error.message);
  },
  async updateLibraryItem(id, patch) {
    // salvează peste itemul privat (ex: payload editat). RLS permite doar proprietarului.
    const { error } = await supabase.from('ai_personal_items').update(patch).eq('id', id);
    if (error) throw new Error(error.message);
  },
  // „📚 Testele și exercițiile mele" PE PAGINI (4 nov. 2026): profesorii cu multe
  // teste nu le mai văd doar pe ultimele 60 — fiecare pagină se cere separat, cu
  // numărul total (count exact), filtrul pe fel (interactiv / PDF / exercițiu) și
  // căutarea în titlu. Variantele unui set rămân ascunse în spatele setului.
  // → { items, total }
  async listLibraryPage({ page = 1, pageSize = 20, kinds = null, q = '' } = {}) {
    const userId = await uid();
    if (!userId) return { items: [], total: 0 };
    const size = Math.max(5, Math.min(100, parseInt(pageSize, 10) || 20));
    const from = Math.max(0, (Math.max(1, parseInt(page, 10) || 1) - 1) * size);
    let qq = supabase.from('ai_personal_items')
      // nb = testul generat „📄 Fără barem" (fără butonul „📝 Barem")
      .select('id, kind, title, category, topic, score, max_score, completed_at, created_at, set:payload->set, nb:payload->exam->>noBarem', { count: 'exact' })
      .eq('user_id', userId).is('payload->>setId', null)
      .order('created_at', { ascending: false })
      .range(from, from + size - 1);
    if (Array.isArray(kinds) && kinds.length) qq = qq.in('kind', kinds);
    const t = String(q || '').trim().slice(0, 80);
    // % și _ sunt metacaractere în ILIKE — le căutăm ca litere
    if (t) qq = qq.ilike('title', `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const { data, count, error } = await qq;
    if (error) throw error;
    return { items: data || [], total: typeof count === 'number' ? count : (data || []).length };
  },
  async listLibrary(kind = null) {
    const userId = await uid();
    if (!userId) return [];
    // variantele unui set de teste diferite nu apar separat — doar setul lor
    // (payload.setId; src/lib/testeSet.js). `set` = { count, childIds, grila, kind }.
    let q = supabase.from('ai_personal_items')
      .select('id, kind, title, category, topic, score, max_score, completed_at, created_at, set:payload->set')
      .eq('user_id', userId).is('payload->>setId', null)
      .order('created_at', { ascending: false }).limit(60);
    if (kind) q = q.eq('kind', kind);
    const { data } = await q;
    return data || [];
  },
  async getLibraryItem(id) {
    const { data } = await supabase.from('ai_personal_items').select('*').eq('id', id).single();
    return data;
  },
  async deleteLibraryItem(id) {
    // dacă elementul are un PDF în Storage, îl ștergem și pe acela (best-effort);
    // un SET de teste diferite se șterge împreună cu variantele lui
    let kids = [];
    try {
      const { data } = await supabase.from('ai_personal_items').select('payload').eq('id', id).single();
      const p = data?.payload;
      const files = [];
      if (p?.pdfPath) files.push([p.bucket || 'personal-pdfs', p.pdfPath]);
      kids = (p?.set?.childIds || []).filter(Boolean);
      if (kids.length) {
        const { data: rows } = await supabase.from('ai_personal_items').select('id, payload').in('id', kids);
        (rows || []).forEach((r) => { if (r.payload?.pdfPath) files.push([r.payload.bucket || 'personal-pdfs', r.payload.pdfPath]); });
      }
      const byBucket = {};
      files.forEach(([b, f]) => { (byBucket[b] = byBucket[b] || []).push(f); });
      for (const [b, list] of Object.entries(byBucket)) {
        // eslint-disable-next-line no-await-in-loop
        await supabase.storage.from(b).remove(list);
      }
    } catch { /* ignorăm — ștergem măcar rândurile */ }
    if (kids.length) await supabase.from('ai_personal_items').delete().in('id', kids);
    await supabase.from('ai_personal_items').delete().eq('id', id);
  },
};
