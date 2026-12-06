// Deterministic answers for application-form fields, from the student's profile and the answers they saved before.
// House rule (from auto-apply-template/answers.mjs): facts come from the profile, never from guessing. A field that needs a
// fact we don't have (date of birth, nationality, salary, visa outside Morocco…) is MANUAL: the student answers it once in
// the app, and that answer is reused on every later form with the same question ("learned answers").
import { readJson, writeJson } from '../store.mjs';

export const MANUAL = Symbol('manual');
export const SKIP = Symbol('skip');

export const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9+]+/g, ' ').trim();

/** text cut to n chars at the last sentence end (never mid-sentence) */
export const fitText = (t, n) => {
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return (end > n * 0.5 ? cut.slice(0, end + 1) : cut.slice(0, cut.lastIndexOf(' '))).trim();
};

/** the option meaning "Master / engineering degree" (Bac+5), never "Bac" or "Bac+2" */
export const masterLevelOption = (options) => (options || []).find((o) => /bac\s*\+?\s*5|master|ing[ée]nieur|engineer|\bm2\b|niveau\s*7|msc|graduate degree/i.test(String(o)) && !/bac\s*\+?\s*[2-4]\b/i.test(String(o))) || null;

/** best option for a desired value: exact → yes/no synonyms → prefix → contains (ported as is) */
export function pickOption(options, desired) {
  if (!options?.length || desired == null) return null;
  const want = [].concat(desired).map(norm).filter(Boolean);
  const syn = { yes: ['yes', 'oui', 'y', 'true', 'i do', 'i am', 'i will'], no: ['no', 'non', 'n', 'false', 'i do not', 'i am not', 'i don t', 'i will not'] };
  const opts = options.map((o) => ({ o, n: norm(o) })).filter((x) => x.n && !/^(select|choose|choisir|selectionnez|please select|--)/.test(x.n));
  for (const w of want) {
    const e = opts.find((x) => x.n === w); if (e) return e.o;
    for (const [k, list] of Object.entries(syn)) if (list.includes(w) || w === k) {
      const s = opts.find((x) => list.some((l) => x.n === l || x.n.startsWith(l + ' '))); if (s) return s.o;
    }
    const p = opts.find((x) => x.n.startsWith(w) || w.startsWith(x.n)); if (p) return p.o;
    const c = opts.find((x) => x.n.includes(w) || (x.n.length > 3 && w.includes(x.n))); if (c) return c.o;
  }
  return null;
}

// ---------- learned answers: the student's own answers, saved once, reused on every form ----------
// Work-permit questions depend on the country, so their key includes the offer's region.
const AUTH = /visa|sponsor|permit|permis|authori|eligible to work|right to work|citizen|resident|nationalit|autoris/;
export const learnedKey = (label, region) => { const l = norm(label).replace(/\s*\*$/, '').slice(0, 160); return AUTH.test(l) ? `${l}|${region || ''}` : l; };
export const learned = () => readJson('apply/answers.json', {});
export function saveLearned(label, region, value) {
  const k = learnedKey(label, region);
  if (!k || k.length < 2) throw new Error('empty question');
  const all = learned();
  if (value === null || value === '') delete all[k]; else all[k] = String(value).slice(0, 2000);
  writeJson('apply/answers.json', all);
  return { key: k };
}

const MONTHS = { fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] };
const SCHOOL = ['École Nationale Supérieure des Mines de Rabat', 'Ecole Nationale Superieure des Mines de Rabat', 'ENSMR', 'Mines Rabat', 'École des Mines de Rabat', 'ENIM'];
const MOROCCO = ['Morocco', 'Maroc', 'Marokko', 'Marruecos'];

/**
 * @param f {label, kind, required, options?, inputType?, maxLength?}
 * @param ctx {profile, offer: {company, location, region}, lang, cvPath, coverPath, letterText, appliedBefore, learned}
 * @returns {{value, source}|null}  null = no rule: the AI may try (facts only), else the student answers
 */
export function ruleAnswer(f, ctx) {
  const L = norm(f.label);
  const p = ctx.profile, me = p.personal, fr = ctx.lang === 'fr';
  const region = ctx.offer.region || '';
  const r = (value, source = 'profile') => ({ value, source });
  const has = (re) => re.test(L);
  const yesNo = f.options && pickOption(f.options, ['Yes', 'No', 'Oui', 'Non']);
  const yes = (src) => r(f.options ? pickOption(f.options, ['Yes', 'Oui', 'Ja']) || MANUAL : f.kind === 'checkbox' ? true : fr ? 'Oui' : 'Yes', src);
  const no = (src) => r(f.options ? pickOption(f.options, ['No', 'Non', 'Nein']) || MANUAL : f.kind === 'checkbox' ? false : fr ? 'Non' : 'No', src);
  const short = String(f.label).replace(/\[[^\]]*\]$/, '').trim().length <= 70;
  const isQuestion = has(/^(will|are|do|does|would|can|could|have|has|is|did|est ce|pouvez|avez|etes|serez|aurez|tell|describe|why|how|what|decrivez|pourquoi|comment|quel)\b/);
  const [fy, fm] = String(p.pfe?.from || '2027-02').split('-').map(Number);
  const [ty, tm] = String(p.pfe?.to || '2027-07').split('-').map(Number);

  if (f.kind === 'file') {
    if (has(/cover|motivation|lettre/)) return ctx.coverPath ? r(ctx.coverPath, 'packet letter (PDF)') : f.required ? r(MANUAL, 'cover letter file required') : r(SKIP, 'optional cover letter file');
    if (has(/resume|cv|curriculum|upload|attach|pi[eè]ce|fichier|document|dropzone|choose a file|drop it here/)) return ctx.cvPath ? r(ctx.cvPath, 'your CV') : r(MANUAL, 'no CV in the packet');
    if (!L) return f.required && ctx.cvPath ? r(ctx.cvPath, 'your CV (unlabelled required upload)') : r(SKIP, 'unlabelled upload left alone');
    return f.required ? r(MANUAL, 'unknown required file') : r(SKIP, 'optional file');
  }
  // Accounts are the student's: the app never types or creates a password.
  if (has(/password|mot de passe/)) return r(MANUAL, 'sign in or create the account yourself');

  // The student's saved answer to this exact question wins over every rule below.
  const k = learnedKey(f.label, region);
  const saved = (ctx.learned || {})[k];
  if (saved != null) return r(f.options ? pickOption(f.options, saved) || MANUAL : f.kind === 'checkbox' ? /^(yes|oui|true|1)$/i.test(saved) : saved, 'your saved answer');

  // A privacy / terms dropdown whose only real choice is "Acknowledge" / "I accept" (Greenhouse, Mirakl 2026-12-06)
  if (f.options?.length && f.kind !== 'checkbox' && has(/privacy|confidentialit|gdpr|rgpd|data protection|donnees personnelles|terms|conditions/)) {
    const ok = f.options.find((o) => /acknowledge|accept|agree|consent|j.accepte|je reconnais|^yes$|^oui$/i.test(String(o)) && !/not|pas|decline|refuse/i.test(String(o)));
    if (ok) return r(ok, 'privacy notice acknowledged to apply');
  }
  if (yesNo && (f.kind === 'radio' || f.kind === 'select' || f.kind === 'combobox') && /^(i hereby (consent|agree|confirm|declare)|i (consent|agree|accept|acknowledge|certify|confirm|declare)|j accepte|je consens|je certifie)\b/.test(L)) return yes('consent to apply');

  // identity and contact
  if (has(/\b(first|given|pre) ?name\b|\bprenom\b/) && me.first_name) return r(me.first_name);
  if (has(/\b(last|family|sur) ?name\b|\bnom de famille\b|^nom$|^nom \*?$/) && me.last_name) return r(me.last_name);
  if (has(/full name|^name$|^nom complet|nom et prenom|prenom et nom|^your name/) && me.first_name) return r(`${me.first_name} ${me.last_name}`.trim());
  if (has(/e ?mail/) && !has(/referee|reference|referen/) && me.email) return r(me.email);
  if (/phone ?(device )?type|type (de )?t[ée]l[ée]phone|device type/i.test(f.label)) return r(f.options ? pickOption(f.options, ['Mobile', 'Cell', 'Portable']) || MANUAL : 'Mobile', 'phone type = mobile');
  if (/extension/i.test(`${f.label} ${f.domId || ''}`)) return r(SKIP, 'phone extension left empty');
  if (/phone ?code|country.{0,20}code|code (du )?pays|dial/i.test(f.label)) return r(f.options ? pickOption(f.options, ['Morocco (+212)', '+212', ...MOROCCO]) || MANUAL : '+212', 'Moroccan number');
  if (has(/phone|telephone|mobile|portable|\btel\b|whatsapp/) && !has(/referee|reference/)) return me.phone ? r(me.phone) : r(MANUAL, 'phone missing in profile');
  if (has(/linkedin/)) return me.linkedin ? r(me.linkedin) : f.required ? r(MANUAL, 'LinkedIn link') : r(SKIP, 'no LinkedIn in profile');
  if (has(/github|twitter|\bx com\b|facebook|instagram|pronoun|portfolio|website|site web/) && !f.required) return r(SKIP, 'not provided');
  if (has(/rate (your|the|this) ?(experience|visit)|[ée]valuer votre exp|notez votre exp|feedback about (the|your)/)) return r(SKIP, 'site survey, not part of the application');
  if (short && !isQuestion && has(/\bcity\b|\bville\b|current location|^location$|localisation|lieu de residence/)) return me.city ? r(me.city) : r(MANUAL, 'your city');
  if (short && has(/\bcountry\b|\bpays\b/) && !has(/authori|work|eligible|sponsor|visa|citizen|living|reside|code/)) return r(f.kind === 'select' ? pickOption(f.options, MOROCCO) : MOROCCO);
  if (has(/18 years|over 18|majeur|age of 18|at least 18/)) return yes('final-year engineering student');

  // languages: ENSMR teaches in French, so French is a fact; any other language comes from the profile or the student
  const LANG = { french: /\b(french|francais)\b/, english: /\b(english|anglais)\b/, arabic: /\b(arabic|arabe)\b/, spanish: /\b(spanish|espagnol)\b/, german: /\b(german|allemand)\b/ };
  const lang = Object.keys(LANG).find((k) => LANG[k].test(L));
  const knows = (k) => k === 'french' || (p.languages || []).some((x) => LANG[k]?.test(norm(x)));
  if (lang && yesNo && has(/fluent|speak|proficien|parlez|couramment|maitris/)) return knows(lang) ? yes(`${lang}: yes`) : r(MANUAL, `${lang}: you answer`);
  if (lang === 'french' && f.options && has(/level|niveau|proficien/)) return r(pickOption(f.options, ['Fluent', 'Courant', 'C1', 'Bilingual', 'Advanced', 'Avancé']) || MANUAL, 'French: studies in French at ENSMR');
  // "are you enrolled at a university in <country>?": the student is enrolled at ENSMR, in Morocco
  const COUNTRY = /\b(france|germany|allemagne|spain|espagne|italy|italie|belgium|belgique|netherlands|pays bas|switzerland|suisse|united kingdom|uk|usa|united states|canada|portugal|ireland|uae|emirates|saudi|qatar)\b/;
  if (yesNo && has(/(enrolled|studying|student|inscrit|etudiant).{0,40}(universit|school|ecole|institution)/)) {
    if (has(/\b(morocco|maroc)\b/)) return yes('enrolled at ENSMR, Morocco');
    if (COUNTRY.test(L)) return no('enrolled at ENSMR, in Morocco');
  }
  // "able to start in January, February or March 2027?": yes when the PFE start month is one of them
  if (yesNo && has(/start|commencer|debut/) && L.includes(String(fy)) && (L.includes(norm(MONTHS.en[fm - 1])) || L.includes(norm(MONTHS.fr[fm - 1])))) return yes('PFE start (profile)');

  // education
  if (short && !isQuestion && has(/school|university|universit|ecole|institution|college|etablissement|hochschule/)) return r(f.kind === 'select' ? pickOption(f.options, SCHOOL) || MANUAL : f.kind === 'combobox' ? SCHOOL : SCHOOL[0], 'ENSMR');
  if (short && !isQuestion && has(/field of study|discipline|major|specialit|filiere|domaine d etude/) && p.course) return r(f.options ? pickOption(f.options, [p.course, 'Engineering', 'Ingénierie']) || MANUAL : p.course, 'your course');
  if (short && !isQuestion && has(/degree|diplome|level of education|niveau d etude/) && !has(/annee|year|quand|when|date/))
    return r(f.options ? masterLevelOption(f.options) || MANUAL : fr ? "Diplôme d'ingénieur d'État (Bac+5)" : "State engineering degree (Master's level)", 'ENSMR engineering degree');
  if (has(/graduation (year|date)|expected graduation|date d obtention|annee d obtention|graduat/) && !(isQuestion && f.options))
    return r(has(/year|annee/) ? (f.options ? pickOption(f.options, [String(ty)]) || MANUAL : String(ty)) : fr ? `${MONTHS.fr[tm - 1]} ${ty}` : `${MONTHS.en[tm - 1]} ${ty}`, 'end of your PFE');
  if (has(/gpa|cgpa|grade point|moyenne|average grade|toefl|ielts|toeic|test score/)) return r(MANUAL, 'grades and test scores: you answer');

  // the internship itself
  if (has(/end of stud|fin d etude|final (year )?internship|graduation internship|stage de fin|\bpfe\b|final project/)) return yes('final-year internship (PFE)');
  if (has(/convention|internship agreement|tripartite/)) return yes('ENSMR signs the internship agreement');
  if (has(/start date|starting date|date de debut|availability|disponibilit|when (can|could) you start|earliest|available (from|to start)/) && !/^(are|will|can|could|pouvez|etes|serez)\b/.test(L) && !f.options)
    return r(f.inputType === 'date' ? `${fy}-${String(fm).padStart(2, '0')}-01` : fr ? `${MONTHS.fr[fm - 1]} ${fy}` : `${MONTHS.en[fm - 1]} ${fy}`, 'PFE start (profile)');
  if (has(/duration|duree|how long|length of (the )?internship|nombre de mois/) && !isQuestion) {
    const n = Math.max(1, (ty - fy) * 12 + (tm - fm) + 1);
    return r(f.options ? pickOption(f.options, [`${n} months`, `${n} mois`, String(n)]) || MANUAL : fr ? `${n} mois` : `${n} months`, 'PFE dates (profile)');
  }
  // work authorization: a Moroccan student may work in Morocco; elsewhere it is the student's answer
  if (region === 'MA' && has(/sponsor|visa/)) return no('Moroccan student, internship in Morocco');
  if (region === 'MA' && has(/authori[sz]ed to work|work authori|right to work|eligible to work|autoris\w* a travailler|permis de travail|work permit/)) return yes('Moroccan student, internship in Morocco');
  if (AUTH.test(L)) return r(MANUAL, 'work permit question: you answer (saved for this region)');
  if (has(/salary|salaire|compensation|remuneration|stipend|gratification|expected pay/)) return r(MANUAL, 'pay expectation: you answer');
  if (has(/date of birth|birth ?date|date de naissance|\bdob\b|postal|zip|code postal|street|adresse postale|address line 1|^address|^adresse$/)) return r(MANUAL, 'personal detail: you answer');
  if (has(/address line 2|adresse ligne 2|complement/)) return r(SKIP, 'address line 2 left empty');
  if ((/(deja|auparavant|previously|before|already|ever)/.test(L) && /(appli|postul|candidat|recrut|interview|entretien)/.test(L) && !/employ|travaill|work(ed)? (at|for)/.test(L)) && yesNo)
    return ctx.appliedBefore ? yes('you applied to this company before') : no('first application to this company');
  if (yesNo && has(/(ever|already|previously|formerly|currently|current or former) .{0,40}(employ|worked (for|at))|ancien (salarie|collaborateur|employe)|deja travaille/) && !(p.experience || []).length) return no('no work experience in the profile');
  if (has(/how did you (hear|find|learn)|where did you (hear|find)|source|comment avez vous (connu|trouve|entendu parler)|entendu parler de|par quel (biais|moyen)/)) {
    if (f.options) return r(f.options.find((o) => /job ?boards?|sites? d.?(emploi|offres)|internet|website|site web/i.test(String(o)) && !/agency|referr|employee|internal/i.test(String(o))) || pickOption(f.options, ['Other', 'Autre']) || MANUAL, 'job board');
    return r(fr ? "Site d'offres de stage" : 'Job board', 'job board');
  }
  if (has(/cover letter|lettre de motivation|motivation letter|why (do you want|are you interested)|pourquoi.*(postul|candidat)|message to the hiring|hiring (team|manager)/) && f.kind === 'textarea' && ctx.letterText)
    return r(f.maxLength > 0 ? fitText(ctx.letterText, f.maxLength) : ctx.letterText, 'packet letter');
  if (/^if (yes|so)\b|^si oui\b/.test(L) && !f.required) return r(SKIP, 'follow-up to a question not answered yes');
  // diversity questions: "prefer not to say" when offered, else the student answers
  if (f.kind !== 'checkbox' && has(/gender|genre|\bsexe\b|hispanic|latino|race|ethnic|disabilit|handicap|veteran|military/))
    return r(f.options ? pickOption(f.options, ['Prefer not to say', 'I prefer not to answer', "I don't wish to answer", 'Decline to self identify', 'Je préfère ne pas répondre']) || MANUAL : MANUAL, 'personal question');
  if (f.kind === 'checkbox') {
    if (!f.required && has(/communit|future (career|job)|talent (pool|network|community)|newsletter|receive .{0,40}(sms|text|e mail|email|messages|news|offers)|marketing|promotional|keep my (profile|data|cv)|other (positions|roles|openings)/)) return r(SKIP, 'optional opt-in left unticked');
    if (has(/^select all|^tout selectionner/)) return r(SKIP, 'select-all would tick opt-ins too');
    if (has(/\b(refuse|refus|decline|declin|je n accepte pas|i do not (agree|consent|accept)|do not consent|ne souhaite pas)\b|d autres opportunit|other opportunit/)) return r(SKIP, 'refusal or opt-in box left unticked');
    if (has(/consent|agree|accept|privacy|confidentialit|donnees personnelles|rgpd|gdpr|terms|conditions|j accepte|i have read|j ai lu|certif|attest|acknowledg|reconnais/)) {
      if (has(/newsletter|marketing|promotion|commerciale|sms|partenaire|partner|third part|tiers|job alert|alertes? emploi/)) return r(SKIP, 'marketing opt-in left unticked');
      return r(true, 'terms needed to apply (ticked)');
    }
  }
  return null;
}
