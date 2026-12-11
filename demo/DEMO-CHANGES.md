# IQ Sig sample CRM: v4

A working single-page CRM running on fictional sample data. It saves your edits in the browser. To use it, open `index.html`, or serve the folder from any path (for example `/ray-demo/`). It has no build step, no install, and makes no network calls. Every asset path is relative (`./styles.css`, `./app.js`, and so on), and `index.html` includes `<meta name="robots" content="noindex,nofollow">`. v4 builds on v3 and replaces it.

## New in v4

- **Match score (0 to 100) on every pursuit.** It is computed live by a transparent rule set in the "match score" section of `core.js`. There are five weighted factors, and each gives a plain-English reason:
  - NAICS fit (30). An exact match earns full points. A code in the same 4-digit industry group earns half.
  - Set-aside fit (25). Full points if we are eligible. Full and Open or Not applicable count as neutral.
  - Route and vehicle fit (20). Checks whether we hold the vehicle, or whether a partner on the pursuit (or elsewhere) holds it.
  - Partner coverage (15). Needs a teaming partner with a signed agreement and an NDA on file.
  - Time to due date (10). Under 14 days is tight, and under 7 days is penalized.

  Bands are Strong (80+), Fair (60 to 79) and Weak (under 60). The score shows as a colored badge on pipeline cards, the list view, partner records and the pursuit record. The pursuit record also has a **Why this score** breakdown with each factor's points and reason. Every score is labeled as a sample scoring model, not advice.
- **Our profile dialog.** Edit the company's NAICS capabilities, set-aside eligibilities and held vehicles, and every score updates when you save. You can open it from the sidebar, Reports, the dashboard, the pipeline list and any pursuit record. The defaults live in `data.js` (`profile`).
- **Pipeline: match filter and sort.** Filter by Strong, Fair or better, or Weak. "Sort: match, high first" works in both the list and the board, and the list has a Match column.
- **Dashboard: Best matches card.** Shows the top 5 open pursuits by score, with the badge and due date.
- **Partner record upgrade.**
  - Teaming agreement and NDA status now sit at the top as status panels, with the **Mark agreement signed** and **Mark NDA on file** quick actions. After a quick action, focus moves to the status it changed.
  - A summary shows open pursuits, won and lost.
  - **Opportunities with this partner** lists every pursuit with title, stage, due date, role, match score and a link.
  - **Contracts under this partner** has an empty state.
  - Partner cards also show won and lost counts.
- **Import from SAM.gov (sample).** A Pipeline button opens a dialog with 6 fictional solicitations (SAMPLE-0031 to 0035, plus SAMPLE-0006, which is already in the pipeline). Each has a computed match score and a checkbox. **Add to pipeline** creates pursuits in Identified, skips duplicates by solicitation number, and offers **Undo**. The dialog says: "Sample data only. A live import would use the free SAM.gov Get Opportunities API with a key from the account owner." Nothing is fetched. The list comes from `IQ_SAM_SAMPLE` in `data.js`.
- **Deep links.** `#/pipeline/o1`, `#/partners/p1`, `#/contacts/k1` and `#/contracts/c1` open that record over its list page.
- **Saved data.** v4 saves under `iqsig-sample-crm-v4`. On first load it migrates saved v3 data from `iqsig-sample-crm-v3` and fills any missing fields or profile with defaults. **Reset sample data** restores the profile too.

## v4 update: Respond-by queue

- **Respond-by view** (`#/respond`, sidebar, timer icon). It lists RFIs, sources-sought notices, solicitations and partner requests, soonest due first, because the first to respond often wins. Each item shows a live countdown ("Due in 5 h", "2 days left", "Overdue by 1 day"). The countdown updates every 30 seconds and is colored by urgency: red for overdue, amber under 24 hours, blue under 3 days. The sidebar badge counts items that are overdue or due within 24 hours.
- **Status flow:** New, Drafting, Ready for review, Sent, Skipped. Change it with the status button, which opens a picker, and every change has **Undo**. **Mark as sent** asks you to confirm and says the demo does not send anything. It only records which person sent it, and when.
- **Draft reply** on every item: a placeholder template in a neutral voice built from the fictional details, marked "Draft only: a person must review and edit before anything is sent." You can edit it in a dialog and **Copy** it. Nothing is ever sent.
- Add, edit and delete use the standard form, with title, type, respond-by time and owner required. Filters cover owner and status, plus a **Hide sent and skipped** toggle that is on by default.
- **Dashboard: Respond next** card with the top 3 open items.
- **Data:** 8 fictional items in `data.js` (`responses`). Due times are relative to when the data loads. Saved data without `responses` (older v4 or v3) gets the sample items. **Reset sample data** restores them. The code lives in `respond.js`.
- **Checked:** `node --check` passes on all five JS files. On this machine, plain `--dump-dom` hangs even on a blank test page, apparently because of policy-installed browser extensions. So the same Chrome (`--headless=new --no-sandbox --disable-gpu`, no screenshots) was driven over the DevTools protocol instead. `#/respond`, `#/dashboard` and `#/pipeline` rendered with zero uncaught errors. The run also covered 375, 768 and 1280px in light and dark with no sideways scrolling, plus status, undo, confirm, draft, copy, form validation, filters, old-data fallback, reset and existing features.

## What's in it

| View | What it does |
|---|---|
| **Dashboard** | Five tiles: open pursuits (prime and sub), responses due in 30 days, overdue follow-ups, win rate over the last 12 months, and contracts ending within 12 months. Also shows follow-ups for the next 7 days (with check-off), response deadlines for the next 30 days, **Best matches**, **Needs attention** and open pipeline by stage. |
| **Pipeline** | Board covering Identified through Submitted, with Won, Lost and No-bid behind a toggle. Drag a card to change its stage, or use its **Move** button (touch and keyboard). Moving to No-bid asks for a reason, and every move has **Undo**. There's also a list view, search, filters (owner, agency, prime/sub, route, set-aside, match), sort by match, and the sample import. |
| **Pursuit record** | Match score with **Why this score**, plus agency, solicitation, NAICS, set-aside, incumbent, role and prime, route and vehicle, teaming partners, contacts, stage, owner, due date, priority, bid / no-bid with reason, notes, follow-ups and a history timeline. |
| **Follow-ups** | Grouped as overdue, today, next 7 days, later and completed. Checking off a call, email or meeting adds it to the contact's activity log and offers **Add next**. |
| **Contacts** | Agency and partner contacts sorted by next follow-up. Each record has linked pursuits, follow-ups and an activity log with an inline **Log** form. |
| **Partners** | Primes, subs, mentors and consortia, with vehicles held, capabilities and agreement status. Each record has the status panels, summary, opportunities, contracts, people and history. |
| **Contracts** | Task orders and contracts with a period-of-performance bar, a 12-month **Recompete watch**, and one-click **Track recompete**. |
| **Reports** | CSS-only charts: stages, outcomes, deadlines, agencies, route to market, prime vs sub, set-aside mix, partner agreements, contracts ending by fiscal quarter, and team follow-through. Also has **Our profile** and **Print**. |

Everywhere:
- Full add, edit and delete for every record type, with validation and undo.
- Global search (press `/`).
- A **Viewing as** menu.
- Light and dark mode.
- **Sample data** badges.
- **Reset sample data**.

## Data

All of it is fictional: agencies ("Department of Sample Services"), partners ("Example Prime Systems"), vehicles ("Example Enterprise IT IDIQ"), solicitation numbers (`SAMPLE-0001`), UEIs (`EXAMPLEUEI01`), emails and notice links at `example.gov` / `example.com`, and phone numbers in the 555-010x range. Dates are relative to today. There are no dollar figures and no security or compliance topics. The data structure follows `../iqsig-deep-research-oct23.md`.

## Accessibility and layout

- Native `<dialog>` modals trap focus, close with Escape, and return focus to the button that opened them. Form errors are linked to their fields.
- A live region announces stage moves, imports and profile saves.
- Score badges and factor points include screen-reader text ("82 out of 100, strong fit").
- Import checkboxes are native and labeled.
- Below 900px the sidebar becomes a tab strip. Below 560px, dialogs become bottom sheets, tables hide secondary columns, and the partner status panels stack.

## Files

- `index.html` is the page shell.
- `data.js` holds the seed data, the default profile and the sample import list.
- `core.js` has the store and migration, dates, the match score rules, icons, dialogs and the form engine.
- `app.js` has the shell, routing and deep links, search, the profile dialog, the import, the dashboard, the pipeline and pursuits.
- `views.js` has follow-ups, contacts, partners, contracts and reports.
- `respond.js` has the Respond-by queue and the dashboard's Respond next card.
- `styles.css` has all styling.

## Verification (v4)

- `node --check` passes on all four JS files.
- A headless Chrome `--dump-dom` run (virtual time, no screenshots) rendered `#/dashboard`, `#/pipeline`, `#/partners/p1` and `#/pipeline/o1` with no JS errors.
- A scripted headless Chrome run, also with no screenshots, tested:
  - v3 saved data migrating without errors, and deep-link hops.
  - 375, 768 and 1280px in light and dark on 7 views plus the import dialog, with no sideways scrolling.
  - The import: 6 items, 1 duplicate disabled, 5 added to Identified, then undo, then a re-import showing all 6 as duplicates.
  - Match filter and sort.
  - Profile validation and rescoring.
  - Partner quick actions and focus.
  - Existing features: stage move and undo, drag and drop, search, theme toggle, new pursuit form, and reset restoring the profile.

  It finished with zero console errors.

## Heads-up

- No new screenshots were taken.
- `../iqsig-sample-crm-offline.html`, `../iqsig-sample-crm.zip` and `../iqsig-demo-script.md` still describe older versions.
