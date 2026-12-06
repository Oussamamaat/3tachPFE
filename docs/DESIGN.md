# 3tachPFE design handout

Visual reference (mock-ups, clickable in Play): https://claude.ai/artifact/U6CX8ybSKpjQzxGjRHnVPN
Claude Code can read any board with the claude-artifacts `read_file` tool (slug `db608fd7-90d9-432c-b6c6-3ab6a0c80709`, paths `project/<file>`). Each board is HTML with inline styles: copy the layout and copy text from it, but build with the tokens and classes below, not inline styles.

| Board | File | What it specifies |
|---|---|---|
| Design system | `Main.dc.html` | principles, colours, type, spacing, components |
| Handoff | `Handoff.dc.html` | tokens.css, native features, repos, done-means |
| Brand | `Brand.dc.html` | logo, mark, app icon, tray, usage rules |
| States | `States.dc.html` | approval + destructive dialogs, captcha hand-over, gate banners, Claude override banner, empty state, long job, error, toasts, dark mode |
| Wizard I | `WizardStart.dc.html` | welcome + language (FR/EN switch live) |
| Wizard II–III | `WizardCV.dc.html` | CV imported, confirm each extracted field |
| Wizard IV | `Wizard.dc.html` | mailbox choice, app password, test email |
| Wizard V | `WizardKeys.dc.html` | Serper, QEV, Hunter cards with Test |
| Wizard VI | `WizardLLM.dc.html` | hardware detection, provider choice (tweak `gpu`) |
| Accueil | `Accueil.dc.html` | what next, 4 KPIs, autopilot, this week |
| Contacts | `Contacts.dc.html` | include/exclude table + email preview |
| Offres | `Offres.dc.html` | ranked offers by tier + packet with gate checklist |
| Suivi | `Suivi.dc.html` | merged tracking, stage filters, "C'est un entretien" |
| Réglages | `Reglages.dc.html` | setup health, sending pace, keys, exclusions, updates |
| Aide | `Aide.dc.html` | guides + "Demander à Claude" |
| Components | `Sidebar.dc.html`, `WizRail.dc.html` | shared nav and wizard rail |

Logo files (owner-supplied, recoloured to the palette): `assets/brand/` → `logo.svg`, `logo-dark.svg`, `logo-ink.svg`, `mark.svg`, `mark-gilt.svg`, `mark-ink.svg`, `mark-paper.svg`, `icon.svg` (512, paper mark on a clay square; convert to `build/icon.ico`). Mock-up names, companies and addresses are fictional.

## Look
Classical, paper and ink, made in Morocco. A calm "notebook" rather than a cockpit. Every screen answers "what do I do next?" with one sentence and one button.

## Principles
1. **Paper, not panel.** Warm ground, 1 px hairlines, no shadows on cards (drawer and dialog only).
2. **One action per view.** One clay `.btn-primary` per screen; everything else is outline or text.
3. **Honest labels.** Every address is tagged Publié / Vérifié / Deviné. Gates, caps and the autopilot state are always visible.
4. **Ornament once.** The logo's mark is the only decoration: clay in the sidebar logo, paper on clay in the app icon, gilt at 56 px in empty states. Mark clay, "3tach" ink, "PFE" clay. Clear space = height of "PFE"; minimum wordmark 120 px, mark 16 px. Never recolour outside the palette, stretch or add effects.

## Tokens (`ui/tokens.css`)
```css
:root {
  --paper:#F6F1E7; --vellum:#EFE8DA; --sheet:#FFFDF8;
  --rule:#E2D9C6;  --rule-strong:#CFC3AA;
  --ink:#1C1A17;   --ink-2:#57524A;  --ink-3:#6B6458;
  --clay:#A2462C;  --clay-hover:#8A3A24; --clay-wash:#F1DFD5;
  --green:#2E5E50; --green-wash:#DCE7E1;   /* Vérifié, sent, autopilot on */
  --blue:#3E5C82;                          /* Publié, links */
  --saffron:#9A6412;                       /* Deviné, needs you */
  --madder:#A12B22;                        /* bounced, failed, opt-out */
  --gilt:#A88A4A;                          /* ornament only, never text */
  --serif:"EB Garamond",Georgia,serif;
  --sans:"Inter",system-ui,sans-serif;
  --mono:"IBM Plex Mono",ui-monospace,monospace;
  --r-ctl:6px; --r-card:10px; --nav:232px;
  --ease:cubic-bezier(.2,.7,.2,1);
}
@media (prefers-color-scheme: dark) { :root {
  --paper:#1B1A17; --vellum:#151412; --sheet:#24221E;
  --rule:#36332D; --ink:#EFE8DA; --ink-2:#BDB4A3;
  --clay:#D0775A; --green:#7FB09E; } }
```

## Type
| Role | Font | Size |
|---|---|---|
| Page title / greeting | EB Garamond 500 | 40–44 px, `text-wrap: balance` |
| KPI figure | EB Garamond 500, lining + tabular nums | 40–44 px |
| "What next" lede | EB Garamond italic | 22–24 px |
| UI, tables, buttons | Inter 400/500/600 | 13–14 px |
| Eyebrow | Inter 600 caps, +0.14em | 11 px |
| Addresses, dates, logs | IBM Plex Mono | 12–13 px |

Fonts are bundled with Fontsource (`@fontsource/eb-garamond`, `@fontsource-variable/inter`, `@fontsource/ibm-plex-mono`): no runtime Google Fonts request.

## Space, shape, motion
- 4 px base: 4 · 8 · 12 · 16 · 24 · 32 · 48 · 72.
- Radius: 6 controls, 10 cards, 999 chips and switch.
- Page title sits on a `3px double var(--rule-strong)` rule.
- Rows 48 px; buttons 40 px (primary 44); hit areas ≥ 44 px.
- Motion: 160 ms fades, drawer 240 ms, no bounce; all off under `prefers-reduced-motion`.
- Window minimum 1024×680; sidebar 232 px; content max-width 1040–1120 px.

## Components (`ui/style.css`)
- **Sidebar:** `logo.svg` at 150 px wide, 52 px from the top, 6 items (Accueil, Contacts, Offres, Suivi, Réglages, Aide) with icon, label and mono count. Active = sheet fill + 2 px clay inset rule. Footer: autopilot dot + state, FR · EN switch.
- **Buttons:** primary (clay fill), secondary (sheet + rule-strong border), quiet (underlined text). Destructive = secondary + `<dialog>` confirm.
- **Chip:** 7 px dot + word on a paper chip with a hairline border. Never a filled colour block.
- **Switch:** 48×28, track rule-strong when off, green when on. Autopilot is locked until 5 approvals and shows the daily cap and sending window next to it.
- **KPI card:** serif figure, Inter label, one muted hint line.
- **Table:** vellum header with 11 px caps; selected row = clay-wash + 2 px clay inset rule.
- **Drawer / preview:** sheet, `0 12px 40px rgba(28,26,23,.08–.12)`; the email body is set in EB Garamond 17 px so it reads like a letter. Shows the lint result ("aucun fait inventé, N mots").
- **Toast:** ink background, bottom centre, 4 s, one link. Replies, captchas and bounces also raise a native Windows `Notification`.
- **Wizard:** vellum rail with Roman-numeral steps I–VII, done steps ticked in green; one question per page; "Continuer" is dimmed until the step's Test passes.

## Native features (no libraries)
- `titleBarStyle:'hidden'` + `titleBarOverlay:{color:'#F6F1E7', symbolColor:'#57524A', height:36}`; update the colours on `nativeTheme` change. No Mica or acrylic.
- `document.startViewTransition()` for screen changes; `<dialog>` + `@starting-style` for drawer and confirm; the `popover` attribute for menus.
- `Intl.DateTimeFormat('fr-MA' | 'en-GB')` for dates and numbers.

## Repositories
- Use: electron-userland/electron-builder (+ electron-updater), lucide-icons/lucide (copy SVGs from lucide-static), fontsource/fontsource, modelcontextprotocol/typescript-sdk.
- Later, only if the UI outgrows plain JS: LuanRoger/electron-shadcn.
- Reference only: andrejilderda/desktop-ui.
- Skip: Tailwind, component kits, radix-ui/colors.

## Trends
Taken: the modern serif revival, "quiet luxury" warm neutrals with one small accent, editorial hierarchy (rules, eyebrows, numerals).
Refused: glass and blur, gradient washes, bento grids, sparkle "AI" icons, emoji, coloured left-border cards.

## Done means
- One `.btn-primary` per view (a test greps each view).
- Contrast ≥ 4.5:1 in light and dark; status always has a word.
- Full keyboard use, 2 px clay focus ring, Esc closes drawer and dialog.
- Every screen tested in French at 1024×680 (FR strings run 20–30% longer).
- Assets from `assets/brand/`: `icon.svg` → `build/icon.ico` (16–256 px layers); tray = `mark-ink` (light taskbar) / `mark-paper` (dark), 16 and 32 px PNGs, plus a 5 px green dot while autopilot runs. Check the traced mark at 16 px.
- Mock-up data (companies, people, addresses) is fictional. Never ship it as seed data.
