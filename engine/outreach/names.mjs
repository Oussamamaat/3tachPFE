// Name splitting and email-format guessing, ported from pfe_outreach_rh_alumni/build_outreach.py
// and .pfe_employer_build_1127/claude_hunter.py (Moroccan names: particles, glued surnames, compound first names).

const ascii = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
const STOP = new Set(['dr', 'prof', 'mr', 'mme', 'm', 'mlle', 'ing', 'mba', 'phd', 'pmp', 'eng', 'msc', 'cpa']);
export const PARTICLES = new Set(['el', 'al', 'ben', 'bel', 'ait', 'ou', 'bou', 'ibn', 'de', 'la', 'le', 'du', 'des', 'abou', 'ould', 'lalla', 'my', 'moulay', 'sidi', 'et', 'es', 'ez']);
const COMPOUND_2ND = new Set(['zahra', 'ezzahra', 'zohra', 'ezzohra', 'amine', 'ali', 'reda', 'yassine', 'mehdi', 'karim', 'taha', 'said', 'anas', 'ayoub', 'adil', 'hamza', 'salim', 'oualid', 'walid', 'elamine']);

// Shared inboxes a company publishes for applications. Only these local parts may ship in the seed.
export const GENERIC = /^(rh|drh|recrutement|recruitment|recrute|recruiting|careers?|carrieres?|jobs?|emploi|stages?|stagiaires?|pfe|talents?|candidatures?|hr|hiring|contact|info|infos|openroles)$/i;
export const isGeneric = (email) => GENERIC.test(String(email).split('@')[0].replace(/[0-9._-]+$/, ''));

function tokens(raw) {
  const s = ascii(String(raw || '').split(/[,|(]/)[0]);
  return s.split(/[^A-Za-z'-]+/).filter((t) => t && !STOP.has(t.toLowerCase().replace(/^['-]+|['-]+$/g, '')));
}

/** -> { first, rest[], compound } lowercased, or null when there is no usable first + last name. */
export function splitName(raw) {
  let toks = tokens(raw);
  if (toks.length < 2) return null;
  const caps = toks.map((t) => t.length > 1 && t === t.toUpperCase());
  if (caps[0] && !caps.every(Boolean)) { const k = caps.indexOf(false); toks = [...toks.slice(k), ...toks.slice(0, k)]; } // "ALAMI Sara" -> "Sara ALAMI"
  const low = toks.map((t) => t.toLowerCase().replace(/^['-]+|['-]+$/g, ''));
  if (low.length === 2 && low[1].length === 1) return null; // "Yassine B."
  let [first, ...rest] = low;
  let compound = null;
  if (rest.length >= 2 && (COMPOUND_2ND.has(rest[0]) || ['fatima', 'abdel', 'abd'].includes(first))) { compound = first + rest[0]; rest = rest.slice(1); }
  return { first, rest, compound };
}

/** Glued is the most common Moroccan form (elamrani); also dashed and without particles. */
export function lastVariants(rest) {
  const glued = rest.join('').replace(/['-]/g, '');
  const out = [glued, rest.join('-').replace(/'/g, '')];
  const core = rest.filter((t) => !PARTICLES.has(t));
  if (core.length) out.push(core.join('').replace(/['-]/g, ''));
  return [...new Set(out)];
}

export const PATTERNS = ['first.last', 'flast', 'f.last', 'firstlast', 'first_last', 'last.first', 'first', 'lastf', 'first-last'];
export function makeLocal(pattern, first, last) {
  const f = first.replace(/['-]/g, '');
  return { 'first.last': `${f}.${last}`, flast: f[0] + last, 'f.last': `${f[0]}.${last}`, firstlast: f + last, first_last: `${f}_${last}`,
    'last.first': `${last}.${f}`, first: f, lastf: last + f[0], 'first-last': `${f}-${last}` }[pattern];
}

/** Ordered candidate addresses: the domain's pattern first, then name variants, then the three usual fallbacks. */
export function guessEmails(name, domain, pattern = 'first.last') {
  const sp = splitName(name);
  if (!sp || !domain) return [];
  const lasts = lastVariants(sp.rest);
  const c = [makeLocal(pattern, sp.first, lasts[0]), ...lasts.slice(1).map((l) => makeLocal(pattern, sp.first, l))];
  if (sp.compound) c.push(makeLocal(pattern, sp.compound, lasts[0]));
  for (const alt of ['first.last', 'flast', 'f.last']) if (alt !== pattern) c.push(makeLocal(alt, sp.first, lasts[0]));
  return [...new Set(c)].filter((l) => /^[a-z0-9._-]+$/.test(l)).slice(0, 6).map((l) => `${l}@${domain}`);
}

/** Which pattern a known (name, email) pair follows, or null. */
export function patternOf(name, email) {
  const sp = splitName(name);
  if (!sp) return null;
  const local = String(email).split('@')[0].toLowerCase().replace(/\d+$/, '');
  for (const l of lastVariants(sp.rest)) for (const p of PATTERNS) if (makeLocal(p, sp.first, l) === local) return p;
  return null;
}

/** Display form for greetings: "ALAMI sara" -> "Sara Alami" (accents kept). */
export function displayName(raw) {
  let toks = String(raw || '').split(/[,|(]/)[0].split(/[^\p{L}'-]+/u).filter((t) => t && !STOP.has(t.toLowerCase()));
  if (toks.length < 2) return '';
  const caps = toks.map((t) => t.length > 1 && t === t.toUpperCase());
  if (caps[0] && !caps.every(Boolean)) { const k = caps.indexOf(false); toks = [...toks.slice(k), ...toks.slice(0, k)]; }
  return toks.map((t) => t.split('-').map((x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase()).join('-')).join(' ');
}
