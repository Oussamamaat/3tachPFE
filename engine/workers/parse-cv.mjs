// Runs in an isolated process (utilityProcess in the app, child process in tests). Input: { path, type }.
import fs from 'node:fs';

async function extract({ path, type }) {
  const buf = fs.readFileSync(path);
  if (type === 'pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buf), { isEvalSupported: false, disableFontFace: true });
    if (pdf.numPages > 6) throw new Error('CV has too many pages');
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  }
  if (type === 'docx') {
    const mammoth = (await import('mammoth')).default;
    return (await mammoth.extractRawText({ buffer: buf })).value;
  }
  if (type === 'tex') {
    // Plain-text view of a LaTeX CV: drop comments and commands, keep their text arguments.
    return buf.toString('utf8')
      .replace(/(^|[^\\])%.*$/gm, '$1')
      .replace(/\\(begin|end)\{[^}]*\}/g, '\n')
      .replace(/\\(section|subsection|textbf|textit|emph|entry|project|item|href\{[^}]*\})\*?/g, '\n')
      .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ')
      .replace(/[{}]/g, ' ')
      .replace(/\\\\/g, '\n')
      .replace(/[ \t]+/g, ' ');
  }
  throw new Error('unsupported');
}

const port = process.parentPort;
const reply = (m) => (port ? port.postMessage(m) : process.send(m));
const onMsg = async (msg) => {
  const data = msg?.data ?? msg;
  try { reply({ ok: true, result: { text: String(await extract(data)).slice(0, 200000) } }); }
  catch (e) { reply({ ok: false, error: String(e.message || e).slice(0, 200) }); }
};
if (port) port.on('message', onMsg); else process.on('message', onMsg);
