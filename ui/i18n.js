// FR is the reference; EN mirrors every key. A missing key shows the FR text, never the key.
const fr = {
  'nav.accueil': 'Accueil', 'nav.contacts': 'Contacts', 'nav.offres': 'Offres', 'nav.suivi': 'Suivi', 'nav.reglages': 'Réglages', 'nav.aide': 'Aide',
  'pilot.on': 'Pilote auto : actif', 'pilot.off': 'Pilote auto : arrêté',
  'home.hello': 'Bonjour {name}.', 'home.helloAnon': 'Bonjour.',
  'home.next': 'À faire maintenant',
  'home.next.setup': 'Terminez la configuration pour commencer.',
  'home.next.contacts': 'Préparez vos premiers contacts : l’application trouve les recruteurs pour vous.',
  'home.next.approve': 'Relisez et approuvez vos {n} premiers emails avant le pilote automatique.',
  'home.next.replies': '{n} réponse(s) reçue(s). Indiquez si c’est un entretien.',
  'home.next.running': 'Tout avance. Le pilote envoie dans votre fenêtre horaire.',
  'home.cta.setup': 'Continuer la configuration', 'home.cta.contacts': 'Trouver des contacts', 'home.cta.approve': 'Relire les emails', 'home.cta.replies': 'Voir les réponses', 'home.cta.running': 'Voir le suivi',
  'kpi.contacts': 'Contacts prêts', 'kpi.sent': 'Emails envoyés', 'kpi.applications': 'Candidatures', 'kpi.replies': 'Réponses',
  'kpi.contacts.hint': 'publiés ou vérifiés', 'kpi.sent.hint': 'depuis le début', 'kpi.applications.hint': 'formulaires envoyés', 'kpi.replies.hint': 'à qualifier',
  'pilot.title': 'Pilote automatique', 'pilot.state.on': 'Actif', 'pilot.state.off': 'Arrêté',
  'pilot.hint.off': 'Rien ne part sans votre accord', 'pilot.hint.on': '{n} / {cap} emails envoyés aujourd’hui',
  'pilot.locked': 'Approuvez encore {n} élément(s) pour l’activer',
  'pilot.approvals': 'Approbations', 'pilot.cap': 'Plafond', 'pilot.window': 'Fenêtre',
  'pilot.capValue': '{e} emails · {a} candidatures / jour',
  'week.title': 'Cette semaine', 'week.all': 'Tout le suivi', 'week.empty': 'Rien pour l’instant.',
  'soon.title': 'Bientôt ici.', 'soon.body': 'Cet écran arrive dans une prochaine version.',
  'days': 'dim.,lun.,mar.,mer.,jeu.,ven.,sam.',
};
const en = {
  'nav.accueil': 'Home', 'nav.contacts': 'Contacts', 'nav.offres': 'Offers', 'nav.suivi': 'Tracking', 'nav.reglages': 'Settings', 'nav.aide': 'Help',
  'pilot.on': 'Autopilot: on', 'pilot.off': 'Autopilot: off',
  'home.hello': 'Hello {name}.', 'home.helloAnon': 'Hello.',
  'home.next': 'Do this now',
  'home.next.setup': 'Finish the setup to get started.',
  'home.next.contacts': 'Prepare your first contacts: the app finds the recruiters for you.',
  'home.next.approve': 'Read and approve your first {n} emails before autopilot.',
  'home.next.replies': '{n} reply(ies) received. Say whether it is an interview.',
  'home.next.running': 'All on track. Autopilot sends within your time window.',
  'home.cta.setup': 'Continue setup', 'home.cta.contacts': 'Find contacts', 'home.cta.approve': 'Read the emails', 'home.cta.replies': 'See the replies', 'home.cta.running': 'Open tracking',
  'kpi.contacts': 'Contacts ready', 'kpi.sent': 'Emails sent', 'kpi.applications': 'Applications', 'kpi.replies': 'Replies',
  'kpi.contacts.hint': 'published or verified', 'kpi.sent.hint': 'since the start', 'kpi.applications.hint': 'forms submitted', 'kpi.replies.hint': 'to qualify',
  'pilot.title': 'Autopilot', 'pilot.state.on': 'On', 'pilot.state.off': 'Off',
  'pilot.hint.off': 'Nothing leaves without your OK', 'pilot.hint.on': '{n} / {cap} emails sent today',
  'pilot.locked': 'Approve {n} more item(s) to turn it on',
  'pilot.approvals': 'Approvals', 'pilot.cap': 'Daily cap', 'pilot.window': 'Window',
  'pilot.capValue': '{e} emails · {a} applications / day',
  'week.title': 'This week', 'week.all': 'All tracking', 'week.empty': 'Nothing yet.',
  'soon.title': 'Coming here soon.', 'soon.body': 'This screen arrives in a next version.',
  'days': 'Sun,Mon,Tue,Wed,Thu,Fri,Sat',
};
const dicts = { fr, en };
let lang = 'fr';

export function setLang(l) { lang = dicts[l] ? l : 'fr'; document.documentElement.lang = lang; }
export function getLang() { return lang; }
export function t(key, vars = {}) {
  const s = dicts[lang][key] ?? fr[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}
export const dateFmt = (d, opts) => new Intl.DateTimeFormat(lang === 'fr' ? 'fr-MA' : 'en-GB', opts).format(d);
export { fr, en };
