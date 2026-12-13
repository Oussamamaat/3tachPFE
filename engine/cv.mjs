// CV intake: check the file, extract its text in an isolated worker, read the obvious fields without AI.
import fs from 'node:fs';
import path from 'node:path';
import { dir } from './store.mjs';

export const MAX_BYTES = 10 * 1024 * 1024;
const MAX_UNZIPPED = 60 * 1024 * 1024;
const MAX_RATIO = 100;

export function sniff(buf, name = '') {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return /\.docx$/i.test(name) || zipHas(buf, 'word/document.xml') ? 'docx' : null;
  const head = buf.subarray(0, 4096).toString('utf8');
  if (/\.tex$/i.test(name) && /\\(documentclass|begin\{document\})/.test(head + buf.toString('utf8'))) return 'tex';
  return null;
}

// Read the ZIP central directory: total uncompressed size and ratio, without unzipping.
export function zipStats(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  let total = 0; const names = [];
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('bad zip');
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    names.push(buf.subarray(off + 46, off + 46 + nlen).toString('utf8'));
    total += usize === 0xffffffff ? Infinity : usize; // zip64 entries are treated as too big
    off += 46 + nlen + xlen + clen;
  }
  return { total, ratio: total / buf.length, names, count };
}
function zipHas(buf, name) { try { return zipStats(buf).names.includes(name); } catch { return false; } }

export function checkUpload(buf, name) {
  if (buf.length > MAX_BYTES) throw new Error('file too large (10 MB max)');
  if (buf.length < 20) throw new Error('file is empty');
  const type = sniff(buf, name);
  if (!type) throw new Error('unsupported file: use .tex, .pdf or .docx');
  if (type === 'docx') {
    const z = zipStats(buf);
    if (z.total > MAX_UNZIPPED || z.ratio > MAX_RATIO || z.count > 2000) throw new Error('suspicious archive refused');
  }
  return type;
}

/**
 * Store the CV in the data dir and extract its text through runWorker (an isolated process with a timeout).
 * Returns { type, file, text, adaptable }.
 */
export async function importCv({ name, bytes }, runWorker) {
  const buf = Buffer.from(bytes);
  const type = checkUpload(buf, name);
  const file = `cv/original.${type}`;
  const incoming = `cv/incoming.${type}`;
  fs.mkdirSync(dir('cv'), { recursive: true });
  // Parse a copy first: a CV that fails to read must never replace the good one already in use.
  fs.writeFileSync(dir(incoming), buf);
  let text;
  try {
    ({ text } = await runWorker('parse-cv', { path: dir(incoming), type }, 20000));
    if (!text || text.trim().length < 40) throw new Error('no readable text in this CV (scanned image?)');
  } catch (e) { fs.rmSync(dir(incoming), { force: true }); throw e; }
  for (const old of fs.readdirSync(dir('cv'))) if (/^original\./.test(old) && old !== `original.${type}`) fs.rmSync(dir('cv', old), { force: true });
  fs.renameSync(dir(incoming), dir(file));
  fs.writeFileSync(dir('cv/text.txt'), text);
  return { type, file, text, adaptable: type === 'tex', original: path.basename(name).slice(0, 120) };
}

// ---- No-AI field reading (enough for the confirm screen) ----
const SCHOOL = /\b(ENSMR|ENIM|[ÉE]cole Nationale Sup[ée]rieure des Mines de Rabat|[ÉE]cole Nationale de l.Industrie Min[ée]rale)\b/i;

export function quickFields(text, fieldPacks = []) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const email = (text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [])[0] || '';
  const phone = (text.match(/(?:\+212|00212|0)\s?[5-7](?:[\s.-]?\d{2}){4}/) || [])[0]?.replace(/[\s.-]/g, '') || '';
  const nameLine = lines.find((l) => /^[A-ZÀ-ÖØ-Ý][\p{L}'-]+(\s+[A-ZÀ-ÖØ-Ý][\p{L}'-]+){1,3}$/u.test(l) && l.length < 50 && !SCHOOL.test(l)) || '';
  const school = SCHOOL.test(text) ? 'ENSMR' : '';
  // Course: the "Génie …" line the CV states, else the closest preset name (only a suggestion to edit).
  const stated = (text.match(/G[ée]nie\s+(des?\s+|de\s+l.|du\s+)?[A-ZÉa-zéèêàç-]+(\s+(et|&)\s+[A-ZÉa-zéèêàç-]+)?/) || [])[0] || '';
  let course = stated.trim();
  // Headline or profile wording: "Élève-ingénieur en Maintenance industrielle", "spécialisé en …", "filière …".
  if (!course) {
    const m = text.match(/(?:[ée]l[èe]ve[\s-]*ing[ée]nieure?|sp[ée]cialis[ée]e?|fili[èe]re|option)\s*(?:en|:)?\s+([\p{L}' -]{4,60}?)(?=[\n.,;·|(]|$)/iu);
    if (m) course = sentenceCase(m[1]);
  }
  if (!course) {
    let best = 0;
    for (const p of fieldPacks) {
      const n = p.match.reduce((s, re) => s + (text.match(new RegExp(re, 'gi'))?.length || 0), 0);
      if (n > best) { best = n; course = p.fr; }
    }
  }
  // What they look for, without the "Recherche d'un stage PFE en 2027 en" lead-in: "maintenance, fiabilité ou méthodes".
  const wish = ((text.match(/(?:je\s+)?recherch\w*\s+(?:d.un|un)\s+stage[^\n.]*(?:\n[^\n.]{0,120})?/i) || [])[0] || '')
    .replace(/\s+/g, ' ').trim()
    .replace(/^(?:je\s+)?recherch\w*\s+(?:d.un|un)\s+stage(?:\s+(?:de\s+fin\s+d.[ée]tudes|pfe|de\s+\d+\s+(?:à\s+\d+\s+)?mois))*(?:\s+(?:en|dès|à partir de)\s+(?:\w+\s+)?20\d\d)?\s*(?:,\s*)?(?:en|dans|sur)?\s*/i, '');
  const city = (text.match(/\b([A-ZÀ-Ý][\p{L}-]+(?:[ -][A-ZÀ-Ý][\p{L}-]+)?),\s*(?:Maroc|Morocco)\b/u) || [])[1] || '';
  const linkedin = (text.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w%-]+/i) || [])[0] || '';
  // First entry under a section heading (a short line that is only the heading), e.g. "EXPÉRIENCES INDUSTRIELLES".
  const projIdx = lines.findIndex((l) => l.length < 45 && /^(projets?|exp[ée]riences?|stages?|projects?|experiences?)(\s+[\p{L}]+)?\s*:?$/iu.test(l));
  const project = projIdx >= 0 ? (lines.slice(projIdx + 1).find((l) => l.length > 15 && !/@|\+?\d[\d\s]{7,}/.test(l)) || '') : '';
  const [first, ...rest] = nameLine.split(/\s+/);
  return { first_name: first || '', last_name: rest.join(' '), email, phone, school, course, wish: wish.slice(0, 300), city, linkedin, project: project.slice(0, 160) };
}

// "MAINTENANCE INDUSTRIELLE" → "Maintenance industrielle"; mixed case is kept as written.
export function sentenceCase(s) {
  const t = s.trim();
  return t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t;
}
