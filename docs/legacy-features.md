# LEGACY_FEATURES

Optional env var restoring selected #49 (`67aaf88`) UI behavior. Unset, the site stays on the current UI.

## Shape

- **Name:** `LEGACY_FEATURES`
- **Value:** comma-separated tokens, trimmed, lower-cased
- **`all`:** enables every known token listed below
- **Unset / empty:** no `legacy` key in bootstrap; no `data-legacy` / `legacy-*` on `<body>`; default-off paths match main

Client: `A.legacy(token)` reads `bootstrap.legacy`. Server helpers: `legacyList` / `legacyOn` in `app/src/legacy-features.ts` (mirrored via `config`).

Set it on the iqsig deploy when ready.

## Recommended iqsig value

```
LEGACY_FEATURES=nav-pin,inline-privacy,chat-copy,respond-legacy,saved-search-label,import-help,value-label,activity-defaults,dash-customize,settings-tabs,list-inline,pursuit-single-form,client-tabs,fu-tiles,search-blurb
```

## Tokens (default off)

| Token | DELTA | Restores when on |
|---|---|---|
| `nav-pin` | D01, D02 | `#rail-pin` “Keep navigation open”, `.rail-foot`, `applyPin` / `A.prefs.navPinned`, pin CSS |
| `inline-privacy` | D04 | Inline footer privacy sentence (About dialog still available) |
| `chat-copy` | D43 | #49 admin ops hints (server setting names on screen) |
| `respond-legacy` | D30, D31 | Inline `rb-note` + Ready-for-review KPI tile |
| `saved-search-label` | D35 | “Save search” / “Saved” instead of “Save view” / “Saved views” |
| `import-help` | D37 | Always-on “Fictional data only in Phase 1.” help (no client-specific content) |
| `value-label` | D27, D29 | “$1 placeholder(s)” / “excluding $1 placeholders” instead of Unvalued / valued only |
| `activity-defaults` | D38 | Default Timeline; sign-ins shown until the user hides them |
| `dash-customize` | D39, D40 | Inline Customize layout; no `foldCards` |
| `settings-tabs` | D41, D42 | #49 Settings tab set + Integrations `external` icon |
| `list-inline` | D23, D24, D32, D33 chips | Filter chips visible inline (Filters / More menus remain); Pipeline Export CSV/Excel/PDF + Partners/Contacts Export CSV + Import CSV buttons inline (… menus remain). Column picker, saved views, search stay |
| `pursuit-single-form` | D25 | New pursuit uses the #49 single sectioned form instead of `PURSUIT_STEPS` (edit form unchanged) |
| `client-tabs` | D28 | Client detail #49 tab set (Pipeline, Pursuits, Contacts, Follow-ups, Partners, Documents, Activity, Settings) + #49 content; hash aliases still work; the Files card sits below the tabs |
| `fu-tiles` | D33 tiles | Follow-ups static KPI tiles (#49); search may stay |
| `search-blurb` | D36 | Search page blurb “Partners, contacts, pursuits and activity…” instead of “Records and activity…” |

## No change needed (iqsig config)

| Item | Reason |
|---|---|
| D26 | `DEMO_MODE=1` already keeps sample scoring phrasing |
| D44 | Additive owner validation broadening |
| D45 | Additive `responses` saved-views entity + migration 040 |
| D46 | Additive search types; clients/files already gated on for iqsig |
| D47 | Additive bootstrap keys; `demoMode` present when DEMO=1 |
| D48 | Sample chrome still shows with `DEMO_MODE=1` |
| D49 | What's new `demoOnly` still visible with DEMO=1 |

## Not done

| Item | Reason |
|---|---|
| D34 (`ROADMAP_PLATFORM_EXAMPLE`, old client-specific roadmap example) | Client-specific content must not appear in code or tests; skipped on purpose |

## D50 (always)

