# Backlog

Ideas recorded for later.

## Test campaign of 2026-12-21: done

Two rounds of test agents (nine, then five) on copies of a student's data. What they found in email sending, form filling,
offers, setup and daily use is fixed, except the list below. Tests: `sending`, `replies`, `forms`, `setup-and-drafts`, `harvest`.

Not proven yet, because no test may do it:

- a real send and a real inbox reading through Gmail;
- a form on a real employer's site (every form tested was a local copy). Many offers are on Workday, which asks for an account.

Known limits:

- Excluding "Green s.a" also excludes "Green Oil": the app leaves out too many rather than too few.
- A form that asks "are you sure?" in a second window ends as "to check in the tab".
- A LaTeX CV must be a single file: a photo beside it is not found, and the app asks for the PDF.
- Most offers give no closing date. The rekrute.com source answered with an error (HTTP 500) during the tests.
- Hiring managers called "Direction Achats" and the like are skipped as names; one company can appear under two spellings.

## Features worth adding

- Gradual start: 15 emails a day, then more.
- One line on "why this company" in each email.
- A checklist for the internship agreement after a yes.
- "I found my internship": stops everything, thanks the people who answered.
- Import what "Export my data" wrote: today the zip is unzipped by hand into the data folder.
- Form filling: show how many fields are done in the sidebar bar (it only moves).
