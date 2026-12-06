# 3tachPFE

Trouve ton PFE. Une application Windows pour les élèves ingénieurs de l’ENSMR, toutes filières : elle écrit aux
recruteurs et aux ingénieurs de ton domaine, et postule aux offres de stage, à partir de ton vrai CV.

*Find your final-year internship. A Windows app for ENSMR engineering students: it emails recruiters and engineers in
your field and applies to internship offers, from your real CV. English: switch FR/EN at the bottom left of the app.*

## Installer

1. Télécharge `3tachPFE-Setup-x.y.z.exe` depuis la page [Releases](https://github.com/Oussamamaat/3tachPFE/releases/latest).
2. Ouvre-le. Windows peut afficher « Windows a protégé votre ordinateur » : l’application n’est pas encore signée.
   Clique sur **Informations complémentaires**, puis **Exécuter quand même**.
3. L’assistant (10 minutes, une fois) te guide : CV, profil et domaine, boîte mail, trois clés gratuites, modèle d’IA.

Les mises à jour s’installent seules au démarrage suivant. Des guides pas à pas sont dans l’écran **Aide**.

## Ce que fait l’application

- **Emails** : trouve des entreprises et des personnes de ton domaine (RH, ingénieurs, anciens de l’ENSMR), devine et
  vérifie leurs adresses, rédige un email court pour chacune, l’envoie depuis ta boîte et relance une fois.
- **Offres** : lit les sites de stages marocains et les pages carrières, garde les stages de ton domaine, écrit la
  lettre, remplit le formulaire dans Edge et l’envoie quand tu l’as approuvé.
- **Suivi** : réponses, entretiens, refus, adresses rejetées, au même endroit.
- **Claude** (facultatif) : Claude Code peut piloter l’application, avec les mêmes contrôles que tes boutons.

## Tes données

Tout reste sur ton ordinateur (`%APPDATA%\3tachPFE`). Les clés et le mot de passe de la boîte mail sont chiffrés par
Windows. Rien n’est envoyé sans ton accord, aucune statistique n’est collectée. **Aide → Vos données** permet de tout
exporter ou de tout supprimer.

L’application ne résout jamais de captcha, ne contacte jamais quelqu’un qui a demandé à ne plus l’être, et n’invente
rien sur toi.

## Développement

```powershell
npm ci
./build/get-tectonic.ps1   # compilateur LaTeX, vérifié par empreinte
npm start
npm test                   # tests unitaires
npm run dist               # installateur dans dist/
npm run test:security      # suite de sécurité (après dist pour les vérifications du binaire)
```

Publier : mettre à jour `version` dans `package.json` et `RELEASE_NOTES.md`, puis pousser un tag `vX.Y.Z`. GitHub
Actions teste, construit et publie la release ; les applications installées se mettent à jour.

Licence MIT.
