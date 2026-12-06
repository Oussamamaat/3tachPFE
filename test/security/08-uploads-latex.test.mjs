// Group 8: CV uploads (type sniffing, size, zip bombs, isolated parsing) and LaTeX escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setDataDir } from '../../engine/store.mjs';
import { checkUpload, sniff, importCv, quickFields, MAX_BYTES } from '../../engine/cv.mjs';
import { runWorkerNode } from '../../engine/worker-run.mjs';
import { escapeTex } from '../../engine/latex.mjs';
import { saveProfile, fieldPacks } from '../../engine/profile.mjs';
import { tmp, ROOT } from './helpers.mjs';

setDataDir(tmp('uploads'));

// Minimal valid one-page PDF with real text.
function pdf(text) {
  const stream = `BT /F1 12 Tf 50 750 Td (${text}) Tj ET`;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

// A ZIP whose central directory claims huge uncompressed sizes (what a zip bomb looks like from outside).
function fakeZip(entries) {
  const cds = []; let off = 0; const locals = [];
  for (const [name, usize] of entries) {
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(n.length, 26);
    locals.push(lh, n);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(10, 20); cd.writeUInt32LE(usize, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(off, 42);
    cds.push(cd, n); off += 30 + n.length;
  }
  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

test('type is decided by content, not by the file name', () => {
  assert.equal(sniff(pdf('x'), 'cv.pdf'), 'pdf');
  assert.equal(sniff(pdf('x'), 'cv.docx'), 'pdf');
  assert.equal(sniff(Buffer.from('MZ\x90\x00 this is an exe'.padEnd(100)), 'cv.pdf'), null);
  assert.equal(sniff(Buffer.from('<html><script>alert(1)</script></html>'.padEnd(100)), 'cv.pdf'), null);
  assert.equal(sniff(Buffer.from('\\documentclass{article}\\begin{document}Hi\\end{document}'), 'cv.tex'), 'tex');
  assert.equal(sniff(Buffer.from('\\documentclass{article}'), 'cv.txt'), null, '.tex content needs a .tex name');
});

test('oversized and empty files are refused', () => {
  assert.throws(() => checkUpload(Buffer.alloc(MAX_BYTES + 1, 0x25), 'a.pdf'), /too large/);
  assert.throws(() => checkUpload(Buffer.alloc(3), 'a.pdf'), /empty/);
});

test('zip bombs and oversized archives are refused before unzipping', () => {
  assert.throws(() => checkUpload(fakeZip([['word/document.xml', 500 * 1024 * 1024]]), 'cv.docx'), /suspicious/);
  assert.throws(() => checkUpload(fakeZip([['word/document.xml', 0xffffffff]]), 'cv.docx'), /suspicious/, 'zip64 marker');
  assert.throws(() => checkUpload(fakeZip(Array.from({ length: 2100 }, (_, i) => [`f${i}`, 1])), 'cv.docx'), /suspicious/);
  assert.equal(checkUpload(fakeZip([['word/document.xml', 2000]]), 'cv.docx'), 'docx');
});

test('a malformed file fails cleanly in the worker, the app keeps running', async () => {
  const bad = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5000, 0x41)]);
  await assert.rejects(importCv({ name: 'cv.pdf', bytes: bad }, runWorkerNode));
});

test('a real PDF is parsed in the isolated worker and fields are read without AI', async () => {
  const r = await importCv({ name: 'cv.pdf', bytes: pdf('Yasmine El Fassi - ENSMR - yasmine.elfassi@example.com - 0612345678 - flottation et concentration des minerais, exploitation miniere') }, runWorkerNode);
  assert.equal(r.type, 'pdf'); assert.equal(r.adaptable, false);
  const q = quickFields(r.text, fieldPacks());
  assert.equal(q.email, 'yasmine.elfassi@example.com');
  assert.equal(q.school, 'ENSMR');
  assert.equal(q.course, 'Génie Minéral', 'closest suggestion when the CV states no "Génie …" line');
});

test('workers never inherit the full environment (only PATH and SystemRoot)', () => {
  for (const f of ['engine/worker-run.mjs', 'electron/worker.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/\.\.\.process\.env/.test(src), f);
    assert.match(src, /env: \{ (PATH: process\.env\.PATH, SystemRoot: process\.env\.SystemRoot|SystemRoot: process\.env\.SystemRoot, PATH: process\.env\.PATH) \}/, f);
  }
});

test('escapeTex neutralises every LaTeX control character', () => {
  const evil = '\\input{/etc/passwd} \\write18{calc} \\catcode`\\@=11 $x$ 100% #1 a&b c_d ^ ~ {}';
  const out = escapeTex(evil);
  assert.ok(!/\\(input|write18|catcode)\b/.test(out.replace(/\\textbackslash\{\}/g, '')), out);
  assert.ok(!/(^|[^\\])[$%#&_{}]/.test(out.replace(/\\textbackslash\{\}|\\textasciicircum\{\}|\\textasciitilde\{\}/g, '')), out);
  assert.equal(escapeTex('Génie des Procédés'), 'Génie des Procédés');
  assert.equal(escapeTex('a\u0000b\u001bc'), 'abc');
});

test('escaped text compiles to the literal text with tectonic (skipped if not bundled yet)', { skip: !fs.existsSync(path.join(ROOT, 'bin', 'tectonic.exe')) && 'bin/tectonic.exe not present yet' }, () => {
  const d = tmp('tex');
  fs.writeFileSync(path.join(d, 'a.tex'), `\\documentclass{article}\\begin{document}${escapeTex('\\input{a.tex} \\write18{calc} 100% $')}\\end{document}`);
  execFileSync(path.join(ROOT, 'bin', 'tectonic.exe'), ['--untrusted', '-o', d, path.join(d, 'a.tex')], { timeout: 120000, stdio: 'ignore' });
  assert.ok(fs.existsSync(path.join(d, 'a.pdf')));
});

test('profile accepts only known keys, sane types and bounded sizes', () => {
  const p = saveProfile({ personal: { first_name: 'A'.repeat(5000), evil: 'x' }, __proto__: { polluted: 1 }, regions: ['MA'], pfe: { from: '2027-02' } });
  assert.equal(p.personal.first_name.length, 120);
  assert.equal(p.personal.evil, undefined);
  assert.equal({}.polluted, undefined);
  assert.throws(() => saveProfile({ regions: ['MARS'] }));
  assert.throws(() => saveProfile({ pfe: { from: '2027-13' } }));
  const q = saveProfile({ course: 'x'.repeat(500), wish: 'y'.repeat(5000), targeting: { titles: Array(50).fill('t').map((s, i) => s + i), sectors: ['mines', 'mines', 42, null], evil: ['x'] } });
  assert.equal(q.course.length, 120); assert.equal(q.wish.length, 600);
  assert.equal(q.targeting.titles.length, 12);
  assert.deepEqual(q.targeting.sectors, ['mines']);
  assert.equal(q.targeting.evil, undefined);
});
