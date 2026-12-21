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
export const masterLevelOption = (options) => {
  const ok = (options || []).filter((o) => !/bachelor|licen[cs]e|undergraduate|bac\s*\+?\s*[2-4]\b|\bbeng\b|technicien/i.test(String(o)));
  for (const re of [/bac\s*\+?\s*5/i, /master|\bm2\b|niveau\s*7|msc/i, /ing[ée]nieur|engineer/i, /graduate degree/i]) { const o = ok.find((x) => re.test(String(x))); if (o) return o; }
  return null;
};
// Only ENSMR: "ENIM" is also the school of Metz, and "Mines" alone is Paris, Nancy or Douai.
const schoolOption = (options) => (options || []).find((o) => /\bensmr\b/.test(norm(o)) || (/\bmines\b/.test(norm(o)) && /\brabat\b/.test(norm(o)))) || null;
// What a consent box may cover without asking the student: the privacy notice, the site's terms, "my information is correct".
const TERMS = /privacy|confidentialit|donnees (a caractere )?(personnel|sont|soient|fournies)|mes donnees|personal (data|information)|rgpd|gdpr|terms (of|and)|terms$|conditions (generales|d utilisation|of use)|and conditions|\bcgu\b|mentions legales|data protection|traitement (de|des) (mes |donnees)|processing of (my|personal)/;
const TRUE_INFO = /^(?=.*\b(information|renseignement|donnee|reponse|details|answers|statement)).*(certif|attest|confirm|declar|acknowledg)\w*\b.{0,80}\b(exact\w*|veridi\w*|sincer\w*|correct\w*|accurate|true|complete)\b/;
// Advertising, CV pools, other jobs: the student's choice, never ticked for them, whatever privacy words come with it.
const MARKETING = /newsletter|marketing|promotion|prospection|commerciale|\bsms\b|partenaire|partner|third part|\btiers\b|job alert|alertes? emploi|communit|cvtheque|vivier|\bnews\b|\bevents?\b|evenement|actualites|campaign|campagnes?\b|future (career|job|opportunit|recruit)|futurs? (recrutement|poste|offre)|talent (pool|network|community)|receive .{0,40}(text|e ?mail|messages|news|offers)|keep my (profile|data|cv)|cv soit conserve|other (positions|roles|openings)|autres postes/;
// Something already done, or about a second one: the profile does not say.
const PAST = /\b(deja|already|previous\w*|auparavant|precedent\w*|anterieur\w*|completed|effectuee?s?|obtenue?s?|obtained|signee?s?|signed|deuxieme|second|seconde|plusieurs|autre|another|sans|without)\b/;
const COUNTRY = /\b(france|germany|allemagne|spain|espagne|italy|italie|belgium|belgique|netherlands|pays bas|switzerland|suisse|luxembourg|austria|autriche|poland|pologne|sweden|suede|united kingdom|royaume uni|uk|usa|united states|etats unis|the us|canada|portugal|ireland|irlande|uae|emirates|emirats|dubai|saudi|saoudite|qatar|eu|ue|eea|european union|union europeenne|europe|schengen|abroad|etranger|tunisi\w*|algeri\w*|senegal)\b/;
const REFUSAL = /\b(refuse|refus|decline|declin|je n accepte pas|i do not (agree|consent|accept)|do not consent|ne souhaite pas)\b/;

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
    if (syn.yes.includes(w) || syn.no.includes(w)) continue; // "Non" is not "Novembre"
    const p = opts.find((x) => x.n.startsWith(w) || w.startsWith(x.n)); if (p) return p.o;
    const c = opts.find((x) => x.n.includes(w) || (x.n.length > 3 && w.includes(x.n))); if (c) return c.o;
  }
  return null;
}

// ---------- learned answers: the student's own answers, saved once, reused on every form ----------
// Work-permit questions depend on the country, so their key includes the offer's region.
const AUTH = /visa|sejour|residence permit|sponsor|permit|permis|authori|eligible to work|right to work|citizen|resident|nationalit|autoris/;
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
const SCHOOL = ['École Nationale Supérieure des Mines de Rabat', 'Ecole Nationale Superieure des Mines de Rabat', 'ENSMR', 'Mines Rabat', 'École des Mines de Rabat', 'Mines de Rabat'];
const MOROCCO = ['Morocco', 'Maroc', 'Marokko', 'Marruecos'];

/**
 * @param f {label, kind, required, options?, inputType?, maxLength?}
 * @param ctx {profile, offer: {company, location, region}, lang, cvPath, coverPath, letterText, appliedBefore, learned}
 * @returns {{value, source}|null}  null = no rule: the AI may try (facts only), else the student answers
 */
export function ruleAnswer(f, ctx) {
  const L = norm(f.label).replace(/ (obligatoire|required|requis)$/, '');
  const p = ctx.profile, me = p.personal, fr = ctx.lang === 'fr';
  const region = ctx.offer.region || '';
  const r = (value, source = 'profile') => ({ value, source });
  const has = (re) => re.test(L);
  const choices = (f.options || []).map(norm).filter((o) => o && !/^(select|choose|choisi|selectionne|please|veuillez)/.test(o));
  const yesNo = choices.length >= 2 && choices.length <= 3 && choices.every((o) => /^(yes|no|oui|non|ja|nein|n a|not sure|je ne sais pas)( |$)/.test(o));
  const monthOf = (n) => { const i = [MONTHS.fr[n - 1], MONTHS.en[n - 1]].map(norm); return f.options?.find((o) => i.includes(norm(o).replace(/ \d{4}$/, ''))); };
  const yes = (src) => r(f.options ? pickOption(f.options, ['Yes', 'Oui', 'Ja']) || MANUAL : f.kind === 'checkbox' ? true : fr ? 'Oui' : 'Yes', src);
  const no = (src) => r(f.options ? pickOption(f.options, ['No', 'Non', 'Nein']) || MANUAL : f.kind === 'checkbox' ? false : fr ? 'Non' : 'No', src);
  const short = String(f.label).replace(/\[[^\]]*\]$/, '').trim().length <= 70;
  const isQuestion = has(/^(will|are|do|does|would|can|could|have|has|is|did|est ce|pouvez|avez|etes|serez|aurez|tell|describe|why|how|what|decrivez|pourquoi|comment|quel|disposez|possedez|parlez|souffrez|acceptez|faites)\b/);
  const [fy, fm] = String(p.pfe?.from || '2027-02').split('-').map(Number);
  const [ty, tm] = String(p.pfe?.to || '2027-07').split('-').map(Number);

  if (f.kind === 'file') {
    if (has(/cover|motivation|lettre/)) return ctx.coverPath ? r(ctx.coverPath, 'packet letter (PDF)') : f.required ? r(MANUAL, 'cover letter file required') : r(SKIP, 'optional cover letter file');
    // an ID, a transcript, a photo… is never the CV
    if (!has(/\b(resume|cv|curriculum)\b/) && has(/identit|\bcin\b|passe?port|releve|notes|transcript|photo|picture|diplom|degree|attestation|certificat|portfolio|convention|recommand|recommend|\brib\b|bank|assurance|insurance/)) return f.required ? r(MANUAL, 'attach this file yourself in Edge') : r(SKIP, 'optional file');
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

  // Boxes first: "J'accepte que mes données (nom, email…)" is a consent, not an email field.
  if (f.kind === 'checkbox') {
    const off = f.value === true && !f.required ? false : SKIP; // pre-ticked by the site: unticked
    if (has(REFUSAL) || has(/d autres opportunit|other opportunit|^select all|^tout selectionner/)) return r(off, 'refusal or opt-in box left unticked');
    if (has(MARKETING)) return f.required ? r(MANUAL, 'you decide') : r(off, 'opt-in left unticked');
    if (has(TRUE_INFO) && !AUTH.test(L)) return r(true, 'your information is correct (ticked)');
    if (has(TERMS)) return r(true, 'terms needed to apply (ticked)');
    if (/^(j accepte|i agree|i accept|accepter?|agree|consent|i consent|je consens|i have read|j ai lu)( and (agree|accept)| et (j )?accepte?)*$/.test(L)) return r(true, 'terms needed to apply (ticked)');
    // anything else states a fact or a commitment (night work, a certificate, a citizenship): the student's to say
    return f.required ? r(MANUAL, 'this box states something about you: you answer') : r(SKIP, 'left unticked: states something about you');
  }

  if (yesNo && has(MARKETING) && has(/accept|agree|consent|souhait|wish|like to|recevoir|receive|contact/)) return no('advertising: refused');
  // Someone else's details (tutor, guarantor, emergency contact): never the student's own.
  if (has(/tuteur|garant|referee|referent|\breferences?\b|emergency|urgence|\b(pere|mere|parent|parents|conjoint|encadrant|superviseur|supervisor|tutor|responsable|maitre de stage|directeur|director|coordinat\w*|manager|referral|parrain|cooptation|recommandee? par|referred by)\b/) && has(/\bnom\b|prenom|\bname\b|mail|phone|\btel|numero/)) return f.required ? r(MANUAL, 'details of another person: you answer') : r(SKIP, 'details of another person');
  if (has(/naissance|\bbirth|\bborn\b|\bdob\b/)) return f.required ? r(MANUAL, 'personal detail: you answer') : r(SKIP, 'personal detail left empty');
  // work authorization: a Moroccan student may work in Morocco; elsewhere it is the student's answer
  if (AUTH.test(L) && !(yesNo && has(TERMS))) {
    if (COUNTRY.test(L)) return r(MANUAL, 'work permit in another country: you answer');
    if (region === 'MA' && yesNo && has(/authori[sz]ed to work|work authori|right to work|eligible to work|autoris\w* a travailler/) && (!has(/sponsor|visa/) || has(/without|sans/))) return yes('Moroccan student, internship in Morocco');
    if (region === 'MA' && yesNo && has(/(need|require|besoin|necessit)\w*.{0,40}(sponsor|visa|permi)/)) return no('Moroccan student, internship in Morocco');
    return r(MANUAL, 'work permit or nationality: you answer (saved for this region)');
  }

  // A privacy / terms dropdown whose only real choice is "Acknowledge" / "I accept" (Greenhouse, Mirakl 2026-12-06)
  if (f.options?.length && f.kind !== 'checkbox' && !yesNo && !has(MARKETING) && !has(/experience|knowledge|connaissance/) && has(/privacy|confidentialit|gdpr|rgpd|data protection|donnees personnelles|\bterms\b|conditions (generales|d utilisation|of use)/)) {
    const ok = f.options.find((o) => /acknowledge|accept|agree|consent|j.accepte|je reconnais|^yes$|^oui$/i.test(String(o)) && !/not|pas|decline|refuse/i.test(String(o)));
    if (ok) return r(ok, 'privacy notice acknowledged to apply');
  }
  if (yesNo && (f.kind === 'radio' || f.kind === 'select' || f.kind === 'combobox') && (has(TERMS) || has(TRUE_INFO)) && !has(REFUSAL) && has(/\b(agree|accept\w*|consent\w*|acknowledge|certif\w*|confirm\w*|have read|avez lu|ai lu)\b/) && !has(/experience|knowledge|connaissance|conditions? (de|du) (travail|poste)|working conditions/)) return yes('consent to apply');

  // identity and contact
  if (((has(/\bprenoms?\b/) && has(/\bnoms?\b/)) || has(/first (name )?(and|&) (last|family)/)) && me.first_name) return r(`${me.first_name} ${me.last_name}`.trim());
  if (has(/\b(first|given|pre) ?name\b|\bprenom\b/) && me.first_name) return r(me.first_name);
  if (has(/\b(last|family|sur) ?name\b|\bnom de famille\b|^nom$|^nom \*?$/) && me.last_name) return r(me.last_name);
  if (has(/full name|^name$|^nom complet|nom et prenom|prenom et nom|^your name|^votre nom$/) && me.first_name) return r(`${me.first_name} ${me.last_name}`.trim());
  if (has(/e ?mail|courriel|messagerie|adresse electronique/) && !isQuestion && !has(/referee|reference|referen/) && me.email) return r(me.email);
  if (/phone ?(device )?type|type (de )?t[ée]l[ée]phone|device type/i.test(f.label)) return r(f.options ? pickOption(f.options, ['Mobile', 'Cell', 'Portable']) || MANUAL : 'Mobile', 'phone type = mobile');
  if (/extension/i.test(`${f.label} ${f.domId || ''}`)) return r(SKIP, 'phone extension left empty');
  if (/phone ?code|country.{0,20}code|code (du )?pays|dial/i.test(f.label)) return r(f.options ? pickOption(f.options, ['Morocco (+212)', '+212', ...MOROCCO]) || MANUAL : '+212', 'Moroccan number');
  if ((has(/telephone|\btel\b|whatsapp|\b(phone|mobile|cell)( phone)? (number|no)\b|numero (de )?(mobile|portable|gsm)|\bgsm\b/) || /^(your |votre |primary |home )?(phone|mobile|portable|cell phone|mobile phone)$/.test(L)) && !isQuestion && !has(/referee|reference/)) return me.phone ? r(me.phone) : r(MANUAL, 'phone missing in profile');
  if (has(/linkedin/)) return me.linkedin ? r(me.linkedin) : f.required ? r(MANUAL, 'LinkedIn link') : r(SKIP, 'no LinkedIn in profile');
  if (has(/github|twitter|\bx com\b|facebook|instagram|pronoun|portfolio|website|site web/) && !f.required) return r(SKIP, 'not provided');
  if (has(/rate (your|the|this) ?(experience|visit)|[ée]valuer votre exp|notez votre exp|feedback about (the|your)/)) return r(SKIP, 'site survey, not part of the application');
  if (has(/souhait|prefer|desir|desired/) && has(/ville|city|location|lieu|pays|country|region/)) return null; // where they want to go, not where they live
  const ELSEWHERE = /stage|internship|baccalaureat|\bbac\b|naissance|birth|ecole|school|universit|poste|job|travail|work|etablissement|lycee/;
  if (short && !isQuestion && !has(ELSEWHERE) && has(/\bcity\b|\bville\b|current location|^location$|localisation|lieu de residence/)) return me.city ? r(me.city) : r(MANUAL, 'your city');
  if (short && has(/\bcountry\b|\bpays\b/) && !isQuestion && !has(ELSEWHERE) && !has(/authori|eligible|sponsor|visa|citizen|living|reside|code/)) return r(f.kind === 'select' || f.kind === 'radio' ? pickOption(f.options, MOROCCO) || MANUAL : MOROCCO);
  if (has(/under 18|moins de 18|younger than 18|\bminor\b|\bmineur\b/)) return yesNo ? no('final-year engineering student') : r(MANUAL, 'your age: you answer');
  if (has(/18 ans|18 years|over 18|age of 18|at least 18|(etes vous|je suis|suis) majeur/)) return yes('final-year engineering student');

  // languages: ENSMR teaches in French, so French is a fact; any other language comes from the profile or the student
  const LANG = { french: /\b(french|francais)\b/, english: /\b(english|anglais)\b/, arabic: /\b(arabic|arabe)\b/, spanish: /\b(spanish|espagnol)\b/, german: /\b(german|allemand)\b/ };
  const langs = Object.keys(LANG).filter((k) => LANG[k].test(L)), lang = langs[0];
  const entry = (k) => (p.languages || []).map(norm).find((x) => LANG[k]?.test(x));
  const STRONG = /courant|fluent|biling|natif|native|matern|avance|advanced|\bc1\b|\bc2\b|professionnel|professional/;
  const knows = (k) => k === 'french' || (has(/fluent|couramment|proficien|maitris/) ? STRONG.test(entry(k) || '') : !!entry(k) && !/notion|debut|beginner|basic|scolaire|\ba1\b|\ba2\b/.test(entry(k)));
  if (lang && yesNo && has(/native|natif|native|maternelle|mother tongue|autre|other/)) return r(MANUAL, 'your languages: you answer');
  if (lang && yesNo && has(/fluent|speak|proficien|parlez|couramment|maitris/)) return langs.every(knows) ? yes(`${lang}: yes`) : r(MANUAL, `${lang}: you answer`);
  if (lang === 'french' && langs.length === 1 && f.options && has(/level|niveau|proficien/)) return r(pickOption(f.options, ['Fluent', 'Courant', 'C1', 'Bilingual', 'Advanced', 'Avancé']) || MANUAL, 'French: studies in French at ENSMR');
  // "are you enrolled at a university in <country>?": the student is enrolled at ENSMR, in Morocco
  if (yesNo && has(/(enrolled|studying|student|inscrit|etudiant).{0,40}(universit|school|ecole|institution)/)) {
    if (has(/\b(morocco|maroc)\b/)) return yes('enrolled at ENSMR, Morocco');
    if (COUNTRY.test(L)) return no('enrolled at ENSMR, in Morocco');
  }
  // "able to start in January, February or March 2027?": yes when the PFE start month is one of them
  if (yesNo && has(/start|commencer|debut/) && L.includes(String(fy)) && (L.includes(norm(MONTHS.en[fm - 1])) || L.includes(norm(MONTHS.fr[fm - 1])))) return yes('PFE start (profile)');

  // a list of months: the one the internship starts (or ends)
  if (monthOf(fm) && !has(/naissance|birth|experience|obten|graduat/)) {
    if (has(/debut|start|begin|commenc|disponib|availab|arrive/)) return r(monthOf(fm), 'PFE start (profile)');
    if (has(/\bmois de fin\b|\bend (date|month)\b|date de fin/) && monthOf(tm)) return r(monthOf(tm), 'PFE end (profile)');
  }

  // education: where the student is now. What they did before, or hold already, is theirs to say.
  const BEFORE = has(PAST) || has(/high school|lycee|baccalaureat|\bbac\b|dernier|last|highest|secondary|exchange|echange/);
  if (short && !isQuestion && BEFORE && has(/school|universit|ecole|institution|college|etablissement|lycee|degree|diplome|niveau d etude|level of education/)) return r(f.required ? MANUAL : SKIP, 'your earlier studies: you answer');
  if (short && !isQuestion && !has(/\bgpa\b|moyenne|annee|year|responsable|contact|adresse|address|ville|city|pays|country|site/) && has(/school|university|universit|ecole|institution|college|etablissement|hochschule/)) return r(f.kind === 'combobox' || f.kind === 'listbox' ? schoolOption(f.options) || SCHOOL : f.options ? schoolOption(f.options) || MANUAL : SCHOOL[0], 'ENSMR');
  if (short && !isQuestion && has(/field of study|discipline|\bmajor\b|\bmajeure\b|specialit|filiere|domaine d etude/) && p.course) return r(f.options ? pickOption(f.options, [p.course, 'Engineering', 'Ingénierie']) || MANUAL : p.course, 'your course');
  if (short && !isQuestion && has(/degree|diplome|level of education|niveau d etude/) && !has(/annee|year|quand|when|date/))
    return r(f.options ? masterLevelOption(f.options) || MANUAL : fr ? "Diplôme d'ingénieur d'État (Bac+5)" : "State engineering degree (Master's level)", 'ENSMR engineering degree');
  if (has(/graduation (year|date)|expected graduation|date d obtention|annee d obtention|graduat/) && !has(/\bgpa\b|grade\b|undergraduate|postgraduate/) && !(isQuestion && f.options))
    return r(has(/year|annee/) ? (f.options ? pickOption(f.options, [String(ty)]) || MANUAL : String(ty)) : fr ? `${MONTHS.fr[tm - 1]} ${ty}` : `${MONTHS.en[tm - 1]} ${ty}`, 'end of your PFE');
  if (has(/gpa|cgpa|grade point|moyenne|average grade|toefl|ielts|toeic|test score/)) return r(MANUAL, 'grades and test scores: you answer');

  // the internship itself
  if (!has(PAST) && has(/end of stud|fin d etude|final (year )?internship|graduation internship|stage de fin|\bpfe\b|final project/) && (yesNo || (isQuestion && short && !has(/^(describe|decrivez|tell|what|quel|how|comment|why|pourquoi)/)))) return yes('final-year internship (PFE)');
  if (!has(PAST) && has(/convention|internship agreement|tripartite/) && (yesNo || has(/^(avez|pouvez|do|can|will|is|est ce)\b/))) return yes('ENSMR signs the internship agreement');
  if (has(/start date|starting date|date de debut|availability|disponibilit|when (can|could) you start|earliest|available (from|to start)/) && !/^(are|will|can|could|pouvez|etes|serez)\b/.test(L) && !f.options)
    return r(f.inputType === 'date' ? `${fy}-${String(fm).padStart(2, '0')}-01` : f.inputType === 'month' ? `${fy}-${String(fm).padStart(2, '0')}`
      : /(jj|dd)[/. -]mm[/. -](a{4}|y{4})/i.test(f.placeholder) ? `01/${String(fm).padStart(2, '0')}/${fy}` : /mm[/. -]dd[/. -]y{4}/i.test(f.placeholder) ? `${String(fm).padStart(2, '0')}/01/${fy}` : fr ? `${MONTHS.fr[fm - 1]} ${fy}` : `${MONTHS.en[fm - 1]} ${fy}`, 'PFE start (profile)');
  if (has(/duration|duree|how long|length of (the )?internship|nombre de mois/) && !isQuestion && !has(/experience|preavis|notice|contrat|contract/)) {
    const n = Math.max(1, (ty - fy) * 12 + (tm - fm) + 1);
    return r(f.options ? pickOption(f.options, [`${n} months`, `${n} mois`, String(n)]) || MANUAL : f.inputType === 'number' ? String(n) : fr ? `${n} mois` : `${n} months`, 'PFE dates (profile)');
  }
  if (has(/salary|salaire|compensation|remuneration|stipend|gratification|expected pay/)) return r(MANUAL, 'pay expectation: you answer');
  if (has(/date of birth|birth ?date|date de naissance|\bdob\b|postal|zip|code postal|street|adresse postale|address line 1|^address|^adresse$/)) return r(MANUAL, 'personal detail: you answer');
  if (has(/address line 2|adresse ligne 2|complement/)) return r(SKIP, 'address line 2 left empty');
  if (yesNo && has(/\b(related|relative|relatives|family|famille|parente|lien|liens|proche|conjoint|know anyone|connaissez)\b/)) return r(MANUAL, 'about someone else: you answer');
  if ((/\b(deja|auparavant|previously|already|ever)\b|\b(applied|interviewed)\b.{0,60}\bbefore\b/.test(L) && /(appli|postul|candidat|recrut|interview|entretien)/.test(L) && !/employ|travaill|work(ed)? (at|for)/.test(L)) && yesNo)
    return ctx.appliedBefore ? yes('you applied to this company before') : no('first application to this company');
  if (yesNo && has(/(ever|already|previously|formerly|currently|current or former) .{0,40}(employ|worked (for|at))|ancien (salarie|collaborateur|employe)|deja travaille/) && !(p.experience || []).length) return no('no work experience in the profile');
  if (has(/how did you (hear|find|learn)|where did you (hear|find)|^source\b|source (de|of) (la |your |l )?(candidature|application|offre|recruit)|comment avez vous (connu|trouve|entendu parler)|entendu parler de|par quel (biais|moyen)/)) {
    if (f.options) return r(f.options.find((o) => /job ?boards?|sites? d.?(emploi|offres)|internet|website|site web/i.test(String(o)) && !/agency|referr|employee|internal/i.test(String(o))) || pickOption(f.options, ['Other', 'Autre']) || MANUAL, 'job board');
    return r(fr ? "Site d'offres de stage" : 'Job board', 'job board');
  }
  if (has(/cover letter|lettre de motivation|motivation letter|why (do you want|are you interested)|pourquoi.*(postul|candidat)|message to the hiring|hiring (team|manager)/) && f.kind === 'textarea' && ctx.letterText)
    return r(f.maxLength > 0 ? fitText(ctx.letterText, f.maxLength) : ctx.letterText, 'packet letter');
  if (/^if (yes|so)\b|^si oui\b/.test(L) && !f.required) return r(SKIP, 'follow-up to a question not answered yes');
  // diversity questions: "prefer not to say" when offered, else the student answers
  if (f.kind !== 'checkbox' && has(/gender|genre|\bsexe\b|hispanic|latino|race|ethnic|disabilit|handicap|veteran|military/))
    return r(f.options ? pickOption(f.options, ['Prefer not to say', 'I prefer not to answer', "I don't wish to answer", 'Decline to self identify', 'Je préfère ne pas répondre']) || MANUAL : MANUAL, 'personal question');
  return null;
}
