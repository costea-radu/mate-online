// Referințe sigure către PDF-urile din Storage (audit SB-04, problema API-01).
//
// Serverul semnează, descarcă, copiază și șterge PDF-uri cu cheia de serviciu,
// după `payload.bucket` și `payload.pdfPath` din rânduri scrise de client
// (ai_personal_items) sau trimise în cerere (publicarea în bibliotecă).
// De aceea, orice folosire trece prin una dintre funcțiile de mai jos:
//   · ownPdfRef(payload, ownerId) — PDF personal: calea începe cu id-ul proprietarului;
//   · libraryPdfRef(payload)       — copia publică: calea începe cu „public-library/".
// Bucketul e întotdeauna „personal-pdfs"; orice altă valoare e refuzată (400).
// Aceleași reguli le impun constrângerile din supabase/audit_SB04_pdf_ref.sql.
'use strict';

const PDF_BUCKET = 'personal-pdfs';
const LIBRARY_PREFIX = 'public-library/';
const MAX_PATH = 300;

function invalid(message) {
  const e = new Error(message);
  e.status = 400;
  e.code = 'PDF_REF_INVALID';
  return e;
}

// reguli comune: bucketul, lungimea și forma căii
function checkedPath(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (p.bucket != null && p.bucket !== PDF_BUCKET) throw invalid('PDF-ul trebuie să fie în bucketul personal-pdfs.');
  const path = p.pdfPath;
  if (typeof path !== 'string' || !path) throw invalid('Lipsește calea PDF-ului.');
  if (path.length > MAX_PATH) throw invalid('Calea PDF-ului e prea lungă.');
  if (path.startsWith('/') || path.includes('\\') || path.includes('..') || /[\u0000-\u001f]/.test(path)) {
    throw invalid('Calea PDF-ului nu e validă.');
  }
  return path;
}

function ownPdfRef(payload, ownerId) {
  const path = checkedPath(payload);
  const owner = ownerId == null ? '' : String(ownerId);
  const slash = path.indexOf('/');
  if (!owner || slash <= 0 || path.slice(0, slash) !== owner || slash === path.length - 1) {
    throw invalid('PDF-ul nu se află în dosarul proprietarului.');
  }
  return { bucket: PDF_BUCKET, path };
}

function libraryPdfRef(payload) {
  const path = checkedPath(payload);
  if (!path.startsWith(LIBRARY_PREFIX) || path.length === LIBRARY_PREFIX.length) {
    throw invalid('PDF-ul nu se află în biblioteca publică.');
  }
  return { bucket: PDF_BUCKET, path };
}

module.exports = { PDF_BUCKET, LIBRARY_PREFIX, MAX_PATH, ownPdfRef, libraryPdfRef };
