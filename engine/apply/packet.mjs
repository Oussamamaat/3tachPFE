// One application packet per offer: the cover letter (text + PDF) and the CV that goes with it, in apply/packets/<id>/.
// The letter is the email template for kind 'offer' (same facts-only rules, same lint), laid out as a letter.
// Offers come from the web: their title and company only ever reach LaTeX through escapeTex.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dir, readJson, writeJson } from '../store.mjs';
import { escapeTex } from '../latex.mjs';
import { compose, langFor } from '../outreach/compose.mjs';
import { regionOf } from './harvest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** tectonic.exe: bundled in resources/bin when packaged, bin/ in the repo otherwise. */
export function tectonicPath() {
  for (const p of [process.env.TACH_TECTONIC, process.resourcesPath && path.join(process.resourcesPath, 'bin', 'tectonic.exe'), path.join(ROOT, 'bin', 'tectonic.exe')]) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Compile a .tex file to PDF next to it. --untrusted turns off shell-escape and other insecure features.
 * Note: the first compile on a laptop downloads tectonic's TeX bundle (once, cached in %LOCALAPPDATA%).
 */
export function compileTex(texFile, outDir, { timeout = 180000 } = {}) {
  const exe = tectonicPath();
  if (!exe) return Promise.reject(new Error('LaTeX compiler not bundled'));
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE, TEMP: process.env.TEMP, TMP: process.env.TMP };
  return new Promise((resolve, reject) => {
    execFile(exe, ['--untrusted', '--chatter', 'minimal', '-o', outDir, texFile], { cwd: path.dirname(texFile), env, timeout, windowsHide: true },
      (err, _o, stderr) => (err ? reject(new Error(`LaTeX failed: ${String(stderr || err.message).split('\n').find((l) => /error/i.test(l)) || 'see the .tex file'}`.slice(0, 300))) : resolve(path.join(outDir, path.basename(texFile, '.tex') + '.pdf'))));
  });
}

/** The student's .tex CV compiled as is to cv/compiled.pdf (also what the email route attaches). */
let compiling = null; // one at a time: setup and a send may both ask for it
export function compileCv(profile) { return (compiling ||= compileCvNow(profile).finally(() => { compiling = null; })); }
async function compileCvNow(profile) {
  if (profile.cv?.type !== 'tex' || !profile.cv.file) return null;
  const src = dir(profile.cv.file);
  const out = dir('cv/compiled.pdf');
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) return out;
  const pdf = await compileTex(src, path.dirname(src));
  if (path.resolve(pdf) !== path.resolve(out)) fs.copyFileSync(pdf, out);
  return out;
}

const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
export const packetDir = (offerId) => dir('apply', 'packets', safeId(offerId));

/** The contact-like view of an offer that the email templates take. Web text is clipped to one line. */
export function asContact(o) {
  const line = (s, n) => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  // "X recrute des stagiaires…" is a headline, not a job title; a long title is cut between words
  let title = line(o.title, 300).split(/ \| /)[0].replace(/\s*\((h ?\/ ?f|f ?\/ ?h|m ?\/ ?f|f ?\/ ?m)\)/gi, '').replace(/\s+(h\/f|f\/h|m\/f)$/i, '').trim();
  if (/\brecrute\b/i.test(title)) title = 'Stage PFE';
  if (title.length > 100) title = title.slice(0, 100).replace(/\s+\S*$/, '').replace(/[\s,(–-]+$/, '');
  const region = regionOf(o), about = `${o.title} ${o.description || ''}`;
  // the letter follows the offer's language: an English offer in France gets an English letter
  const french = (about.match(/\b(le|la|les|des|du|une|vous|nous|pour|dans|avec|votre)\b/gi) || []).length;
  const english = (about.match(/\b(the|and|you|your|with|for|will|our|of|to)\b/gi) || []).length;
  return { kind: 'offer', company: line(o.company, 80) || 'votre entreprise', offerTitle: title, region, lang: region === 'GULF' || english > 2 * french + 3 ? 'en' : 'fr', title: '' };
}

/** The letter as a LaTeX document; every paragraph is escaped text. */
export function letterTex(p, letterText, lang) {
  const paras = letterText.split(/\n\n/).map((x) => escapeTex(x).replace(/\n/g, '\\\\\n'));
  const date = new Date().toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=2.2cm]{geometry}
\\usepackage{fontspec}
\\setlength{\\parindent}{0pt}\\setlength{\\parskip}{0.8em}
\\pagestyle{empty}
\\begin{document}
\\begin{flushright}${escapeTex(date)}\\end{flushright}
${paras.join('\n\n')}
\\end{document}
`;
}

/** Build (or rebuild) the packet. Returns { dir, letter: {subject,text,lang,problems,ai}, files: {letter_pdf?, cv?} , errors[] }. */
export async function buildPacket(profile, offer, { llmCfg = null } = {}) {
  const c = asContact(offer);
  const mail = await compose(profile, c, { llmCfg });
  // In a letter the "reply stop" line of the email has no place.
  const text = mail.text.split('\n\n').filter((x) => !/« stop »|"stop"/.test(x)).join('\n\n');
  const d = packetDir(offer.id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'lettre.txt'), text);
  fs.writeFileSync(path.join(d, 'lettre.tex'), letterTex(profile, text, mail.lang));
  const files = {};
  const errors = [];
  try { files.letter_pdf = await compileTex(path.join(d, 'lettre.tex'), d); } catch (e) { errors.push(e.message); }
  try {
    const cv = profile.cv?.type === 'tex' ? await compileCv(profile) : profile.cv?.file && dir(profile.cv.file);
    if (cv && fs.existsSync(cv)) { files.cv = path.join(d, `CV_${safeId(`${profile.personal.first_name}_${profile.personal.last_name}`)}${path.extname(cv)}`); fs.copyFileSync(cv, files.cv); }
  } catch (e) { errors.push(e.message); }
  const store = readJson('apply/offers.json', {});
  if (store[offer.id]) { store[offer.id].status = store[offer.id].status === 'new' ? 'ready' : store[offer.id].status; store[offer.id].packet = { at: new Date().toISOString(), problems: mail.problems, errors, files: Object.keys(files) }; writeJson('apply/offers.json', store); }
  return { dir: d, letter: { subject: mail.subject, text, lang: mail.lang || langFor(c.region), problems: mail.problems, ai: mail.ai }, files, errors };
}
