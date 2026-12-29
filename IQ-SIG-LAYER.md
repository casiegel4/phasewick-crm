# IQ Sig layer

This repository builds one product, Phasewick for IQ Sig:

| Site | Worker | Brand layer | Build |
| --- | --- | --- | --- |
| Phasewick for IQ Sig (iqsig.crmpicks.org) | `phasewick-crm` (`worker/wrangler.jsonc`) | `iqsig` | `node scripts/build-assets.mjs` |

Everything that belongs only to IQ Sig's product lives in the IQ Sig layer, listed below. The Worker bundle is built
from the shared code plus this layer. `worker/test/brand-separation-build.test.ts` builds the real bundle and checks
that it holds this layer and that no other brand layer exists in the repository.

## How shared code reaches the layer

Shared code never imports a brand folder. It goes through one interface, `app/src/brand-layer.ts`:

- A layer is a `BrandLayer` object: `id`, `productName`, and optional hooks: `renderPage` (add the layer's own
  stylesheets and scripts to a page), `bootstrap` (extra `/api/bootstrap` keys for the browser), `proposalTemplate`
  (a company outline seeded once), `welcomeEmail` (the welcome email kit), `assets` (logo and icon paths), and `publicDir` (Node app only: the layer's public folder).
- `brandLayerFor(config)` returns the active layer, which is always the IQ Sig layer.
- How the layer is loaded:
  - Worker: `scripts/build-assets.mjs` writes `worker/src/generated/brand-layers.ts`, which imports the IQ Sig layer.
    Public files come from `app/public` plus the layer's `public/` folder (a layer may add files but may not replace
    a shared one).
  - Node app and tests: `app/src/brands/index.ts` registers the layer and serves its public folder.
  - `--all-brands` is still accepted by the Worker build for the test and typecheck scripts; with one layer it changes nothing.

## Files in the IQ Sig layer

### Server code: `app/src/brands/iqsig/`

| File | What it does |
| --- | --- |
| `layer.ts` | Builds the IQ Sig `BrandLayer` (product name "Phasewick") from the parts below. The one entry point the registry and the Worker build call. |
| `ui.ts` | The IQ Sig page hook and bootstrap hook. Adds the IQ Sig stylesheets and scripts to the signed-in app page (after the shared sheets, before the shared late scripts) and the IQ Sig sheets to the sign-in and signed-out pages. Adds `brandUi: "iqsig"` and the preferred proposal outline id to `/api/bootstrap`. |
| `proposal-template.ts` | IQ Sig's company proposal outline: its fixed id (`pt00000000d001`), its name, when it is seeded (demo instances with sample notices and clients off), and the seed itself. |
| `fixtures/proposal-template.txt` | The body of IQ Sig's proposal outline (company name, address and section headings). Embedded into the iqsig Worker build only. |
| `welcome-email.ts` | IQ Sig's welcome email kit: sends the Phasewick welcome for `iqsig.crmpicks.org`, its sender name, subject and attachments. |
| `welcome-email-template.ts` | The Phasewick welcome email HTML and text. |

### UI: `app/src/brands/iqsig/public/` (served at the site root on iqsig only)

| File | What it does |
| --- | --- |
| `iq-tokens.css` | IQ Sig design tokens: indigo and violet brand scale, orange accent, surfaces, borders, text, status colors, radius, shadow and spacing, each with a light and a dark value. Maps the shared shell's color variables onto these tokens so every shared view picks up the IQ Sig palette. |
| `iq-shell.css` | IQ Sig app shell and navigation layout: the one-row top bar with its tabs and wide search, the All pages panel, the full-width page area and the page title line. |
| `iq-components.css` | IQ Sig component styles: its own card, table, list, button, pill, empty state, meter, legend and chart classes (`iq-*`), plus an IQ Sig restyle of the shared cards, tiles, buttons, badges, tags, list tables and segmented controls. |
| `iq-dashboard.css` | Layout for Home (`home.js`): the strip of numbers, the next six weeks side by side, and three columns that fill the window, with tablet and phone rules. |
| `iq-dashboards.css` | Home dashboards (`dashboards.js`): tabs, filter chips, the 12-column grid, the editor and the New dashboard page. |
| `iq-dash-widgets.css` | The widgets on a dashboard (`dash-widgets.js`): numbers, charts, lists, groups and the roadmap. |
| `iq-dash-builder.css` | The widget builder dialog (`dash-builder.js`). |
| `iq-shell.js` | Marks the page as the IQ Sig product UI (`data-brand-ui="iqsig"` on `<html>`). Makes no data calls. |
| `brand/brand-sheet.html` | The Phasewick brand sheet page (logo, colors, type), served at `/brand/brand-sheet.html`. |

### Worker-only content: `worker/src/brands/iqsig/`

| File | What it does |
| --- | --- |
| `manual/guide.html` | The Phasewick user manual (embedded into the iqsig build and served at the in-app guide). |
| `manual/assets/*.png` (26 files) | The manual's screenshots: login, dashboard, navigation, pipeline board and list, pursuit, proposal, roadmap, partners, partner record, contacts, calendar, follow-ups, respond-by, clients, client page and files, import and history, search, account security, users, backups, activity, financial, integrations. |

## Shared code IQ Sig still runs

These parts are shared platform code, not in the layer. Whether each is IQ Sig's or retained platform code is an open question for the ownership schedules:

- The server (Fastify app, Worker, database, migrations 001 to 047, with gaps where removed features had their own tables), the API, roles, security and backups.
- The shared views other than the Dashboard (pipeline, pursuit record, respond-by queue, partners, contacts, calendar,
  follow-ups, proposals, financials, import, search, settings). On iqsig they are restyled by the IQ Sig sheets, but
  their code is shared.
- Home dashboards: `app/public/dashboards.js`, `dash-widgets.js` and `dash-builder.js`, the server routes, and migration
  `047_dashboards.sql` (saved dashboards and the daily pipeline record). Only the stylesheets above are in this layer.
- Roadmap Flow (`app/public/roadmap-flow.js`).
- The Phasewick logos in `app/public/brand/` (`phasewick-*`, favicons, social card): Phasewick is the platform name, and
  these are the default logo set.
- LinkedIn connections import, which only iqsig turns on (`LINKEDIN_IMPORT_ENABLED`). It is woven into the shared
  importer, the contacts API, backups and the contact pages, and its columns come from shared migrations, so it needs an importer extension point before it can move into this layer.
- Clients and client files, set-asides and financials: shared features behind their own flags.
- Storage names the site already uses in browsers and cookies (`iqsig_sid`, `iqsig_csrf`, `iqsig-crm-prefs` and
  similar). Renaming them would sign every user out and reset saved settings, so they stay for now.
