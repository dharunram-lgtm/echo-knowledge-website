# ECHO Knowledge Website — Project Context

Last verified: 2026-12-24

This document is the concise continuity reference for future maintainers and coding assistants. It records verified repository facts without treating plans or external dashboard state as confirmed.

## Purpose

Static marketing, documentation, changelog, and feature website for ECHO Knowledge, a local-first AI knowledge management desktop application for Windows.

## Repository and production URLs

- Repository: `https://github.com/dharunram-lgtm/echo-knowledge-website`
- Production: `https://dharunram-lgtm.github.io/echo-knowledge-website/`
- Product repository: `https://github.com/dharunram-lgtm/Echo_Knowledge`
- Product releases: `https://github.com/dharunram-lgtm/Echo_Knowledge/releases`

## Architecture

- Static HTML5, CSS3, and vanilla JavaScript
- Zero package manager, framework runtime, backend, database, or build step
- Hosted on GitHub Pages
- Deployed by `.github/workflows/deploy-pages.yml` from the repository root (`.`)
- External font request: Google Fonts (`Geist` and `Geist Mono`)
- No configuration or environment files are required for the site

## Hosting and deployment

The GitHub Actions workflow runs on pushes to `main` and on `workflow_dispatch`. It uses `actions/checkout@v4`, `actions/configure-pages@v5`, `actions/upload-pages-artifact@v3` with `path: '.'`, and `actions/deploy-pages@v4`.

Release flow:

1. Review changes and verify internal links.
2. Commit website changes on `main`.
3. Push `main` to `origin` to trigger deployment.
4. Confirm the GitHub Actions run succeeds.
5. Verify all public routes, stylesheet, script, sitemap, assets, and verification file return HTTP 200.

Do not force-push. Do not commit or deploy without explicit approval when working under a gated task.

## Route inventory

Expected public routes (7):

- `/`
- `/documentation/`
- `/privacy/`
- `/changelog/`
- `/features/knowledge-graph/`
- `/features/local-knowledge-management/`
- `/features/web-clipper/`

Supporting public files:

- `/sitemap.xml`
- `/robots.txt`
- `/googleee62f35bdd0a1108.html`

## State distinction

As of the last verified audit on 2026-12-24:

- **Committed and deployed baseline:** `main` at `753624f` (`feat: complete ECHO Knowledge website v1.3.0 release`), website v1.3.0. Prior live verification confirmed the seven routes and referenced assets returned HTTP 200 and matched local bytes at this commit.
- **Uncommitted working-tree delta (Stage 5 + Stage 6, 2026-12-24):** ERSE tooling (`data/release.json`, `scripts/`, `tests/`, plan+PR-delivery `.github/workflows/sync-release.yml`, `docs/RELEASE_SYNC.md`, README/context updates) plus explicit current-release markers and JSON-LD/prose synchronization changes in the seven HTML pages. These changes are unstaged and uncommitted and are **not deployed**. Stage 6 adds `scripts/lib/release-delivery.mjs`, CLI `--plan`/`--deliver`, a two-job `plan` (`contents: read`) + `deliver` (`contents: write`, `pull-requests: write`) workflow that creates/updates one deterministic automation branch and PR, and expanded tests/docs. No branch, commit, push, PR, dispatch, or deployment has been performed by Stage 6. The older "Stage 1 checkpoint pending" wording is stale.
- **Product release drift:** the official product repository's latest stable release is v1.4.0, while the checked-in website manifest and pages remain at verified v1.3.0. The v1.4.0 candidate was verified read-only and via a local isolated `--plan` dry-run, and intentionally not applied to the actual checkout.

These states must be described separately in reports. Do not assume an uncommitted working-tree file is deployed.

## Stage status

- **Stage 0 (completed, 2026-12-24):** read-only recovery, ground-truth audit, and continuity report.
- **Stage 1 (completed):** v1.3.0 checkpoint repair and validation were committed in `753624f` and deployed; earlier "in progress" status is stale.
- **Stage 2 (completed):** checkpoint verification/release work was completed in the committed `753624f` baseline; the previously listed deferred items remain tracked under Stage 3 and later rather than dropped.
- **Stage 3 (pending):** current v1.3.0 screenshot recapture, full browser/visual audit, progressive enhancement for reveal animations, full contrast validation, automated link-checking CI, Lighthouse/Core Web Vitals, Google Search Console dashboard verification and sitemap resubmission, branded 404 page, SaaS conversion improvements, custom domain evaluation, advanced analytics, and future product landing-page enhancements. Browser/visual/keyboard/no-JS runtime checks are NOT TESTED in automated sessions.
- **Stage 5 (working tree only; uncommitted/unstaged, 2026-12-24):** ECHO Release Sync Engine (ERSE) core implemented and locally verified: canonical manifest, marker/JSON-LD rendering, CLI checks/candidate/apply, read-only workflow baseline, tests, and docs. Not committed, pushed, or deployed.
- **Stage 6 (working tree only; uncommitted/unstaged, 2026-12-24):** ERSE automated PR delivery added: `scripts/lib/release-delivery.mjs`, CLI `--plan` dry-run and `--deliver`, hardened two-job `.github/workflows/sync-release.yml` (`plan` read-only; `deliver` with `contents: write` + `pull-requests: write`, only on verified update), deterministic branch `automation/echo-release-v<version>` and one PR `chore(release): sync ECHO Knowledge v<tag>`, expanded tests (53 passing) and docs. Locally verified via mocked GitHub API tests and a real isolated `--plan` for v1.4.0; the workflow has not run on GitHub Actions, real PR creation has not been executed, and the actual repo remains at v1.3.0. Cross-repository dispatch is documented only (not configured or sent).

## Design system

Current working-tree direction: Apple Liquid Glass materials with Windows 11 Fluent geometry, light/dark/system themes, and Geist typography.

Core tokens:

- Brand blue: `#1870F0`; hover `#1462D6`; active `#0F53BA`
- Light backgrounds: `#FFFFFF` and `#F6F7F9`
- Dark backgrounds: `#070709` and `#0D0D11`
- Light primary text: `#09090B`
- Dark primary text: `#F6F4EF`
- Dark gold accent: `#C8A45D`
- Glass surfaces: translucent light/dark materials with border, highlight, and shadow tokens
- Content container: `1220px`
- Control heights: `32px`, `40px`, `44px`
- Radii: `4px`, `6px`, `8px`, `12px`, `16px`
- Section spacing: `6rem` / `4rem`
- Motion: `150ms` / `240ms`, `cubic-bezier(0.2, 0.8, 0.2, 1)`
- Backdrop blur values: `12px`, `16px`, `22px`, `24px`, `28px`

Do not introduce a competing visual system without an explicit redesign task.

## Theme behavior

- `localStorage['echo-theme']` stores an explicit `light` or `dark` choice.
- If no choice is stored, the page follows `prefers-color-scheme`.
- An inline head script applies the stored/system theme before paint to reduce flash.
- `script.js` toggles theme state, updates `data-theme`, theme-color metadata, and toggle ARIA labels.
- System preference changes are followed when the user has not made an explicit choice.
- `prefers-reduced-motion` disables transitions/animations and smooth scrolling.

## Product release integration

The current checked-in website target is ECHO Knowledge v1.3.0, recorded canonically in `data/release.json`. Verified public product facts from the Stage 0 audit:

- Release: `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.3.0`
- Published: 2026-11-29
- Installer: `ECHO.Knowledge_1.3.0_x64-setup.exe`
- Size: `4,247,232 bytes`
- Advertised and previously verified SHA-256: `9CCDB015C7E907C8330604E356CD4A456FCC041B0F1A3DFAA41EB5162F2571D1`

As of the 2026-12-24 read-only Stage 5 verification and the Stage 6 isolated `--plan` dry-run, the latest official stable product release is v1.4.0 ("DOCX Support", published 2026-11-30T13:40:36Z, installer `ECHO.Knowledge_1.4.0_x64-setup.exe`, 4,076,148 bytes, SHA-256 `6D3070F3B703A6C38FFE83DFF1BE0A85C4A717FD77308786434DAC230C95A4EB`). This drift is reported/delivered only as a plan artifact; the candidate was not applied to the checked-in website pages or actual repository.

Do not change checksum or size values without independently verifying the release asset (ERSE verifies streaming bytes, size, and the official GitHub digest when present). Product feature descriptions are website/release-note claims; desktop application source is not part of this repository.

## Important files

- `index.html` — homepage, features, showcase, download, FAQ, structured data
- `styles.css` — Liquid Glass/Fluent design tokens, layouts, responsive rules
- `script.js` — theme, navigation, tabs, FAQ, copy, scroll-spy, reveal
- `documentation/index.html` — v1.3.0 setup and troubleshooting
- `privacy/index.html` — v1.3.0 privacy and security guide
- `changelog/index.html` — release history
- `features/*/index.html` — dedicated feature pages
- `sitemap.xml` — 7 canonical public URLs
- `robots.txt` — crawler directives and sitemap location
- `googleee62f35bdd0a1108.html` — Google verification file
- `assets/images/` — logo, favicons, and four 1920x1020 screenshots
- `data/release.json` — canonical current-release manifest (v1.3.0 snapshot)
- `scripts/lib/release-core.mjs` — manifest schema, semver, rendering, validation, atomic writes
- `scripts/lib/release-remote.mjs` — official GitHub discovery and installer verification
- `scripts/lib/release-delivery.mjs` — delivery boundary, plan artifacts, PR body, GitHub branch/PR delivery
- `scripts/sync-release.mjs` — ERSE CLI (`--check`, `--check-remote`, `--candidate --out`, `--apply`, `--plan --out`, `--deliver`)
- `scripts/validate-release.mjs` — offline manifest/site/history/JSON-LD validator
- `tests/release-sync/` — Node.js built-in tests (mocked network/GitHub API, no real installer downloads)
- `.github/workflows/sync-release.yml` — ERSE `plan` (read-only) + `deliver` (PR only) workflow; never pushes to main, merges, deploys, or uploads installers
- `docs/RELEASE_SYNC.md` — ERSE architecture, schema, security, dry-run, PR delivery, dispatch guidance, and runbook
- `README.md` — repository overview, ERSE commands, and local preview instructions

## Validation commands

```powershell
git status --short --branch
git diff --check
node --check script.js
node --check scripts/lib/release-core.mjs
node --check scripts/lib/release-remote.mjs
node --check scripts/lib/release-delivery.mjs
node --check scripts/sync-release.mjs
node --check scripts/validate-release.mjs
node --test tests/release-sync/*.test.mjs
node scripts/sync-release.mjs --check
node scripts/validate-release.mjs
# Read-only remote verification (expected to report v1.4.0 drift until promoted):
node scripts/sync-release.mjs --check-remote
# Local dry-run delivery plan outside the repo (zero remote mutations; verify installer):
node scripts/sync-release.mjs --plan --out "$env:TEMP\erse-plan-local"
```

Also verify with local tooling or scripts:

- All seven HTML pages parse
- No duplicate IDs
- All local `href`/`src` references and fragment targets resolve
- Canonical, Open Graph, Twitter, robots meta, and JSON-LD are present and valid
- Sitemap has exactly seven intended URLs and valid XML
- Image intrinsic dimensions match HTML/metadata declarations
- Navigation and theme toggle semantics remain intact

A browser and Google Search Console are not assumed to be available in automated sessions.

## Current known issues and deferred work

- Stage 6 ERSE delivery changes are uncommitted and unstaged alongside Stage 5; they are not deployed. The live site remains at committed baseline `753624f` until an approval-gated commit/push runs `.github/workflows/deploy-pages.yml`.
- The official product release v1.4.0 differs from the checked-in v1.3.0 website target. The verified candidate is not applied; local `--plan` dry-run produced isolated v1.4.0 artifacts only. Promotion to the actual site still requires explicit approval and manual review of release-note prose/changelog details that are not auto-derived.
- `.github/workflows/sync-release.yml` (plan + PR delivery) has not been executed on GitHub Actions; real `--deliver` against GitHub has not been tested (only mocked API tests and local plan/delivery preflight gates). Remote dispatch from the product repository is documented only and not configured or sent. Creating a real PR requires the workflow files to exist on the remote default branch first.
- Screenshots predate the v1.3.0 visual refresh; updated captures are deferred pending authorized capture.
- `.reveal` content visibility still depends on JavaScript unless reduced motion is active; progressive enhancement is deferred.
- Some theme color combinations may be below WCAG AA normal-text contrast; full contrast validation is deferred.
- No automated link-checking/HTML/browser CI exists; ERSE covers release markers, checksums, historical preservation, and JSON-LD validation only. Browser/visual/keyboard/no-JS checks remain NOT TESTED.
- No branded 404 page exists.
- Lighthouse/Core Web Vitals have not been measured.
- Google Search Console indexing, coverage, and sitemap processing require authorized dashboard verification; resubmit the 7-URL sitemap after deployment.
- Future website work: full browser audit, SaaS conversion improvements, custom domain evaluation, advanced analytics, and product landing-page enhancements as separately authorized.

## Continuity rules

- Treat uncommitted working-tree changes as valuable prior work.
- Do not run `git reset`, `git clean`, `git stash`, `git restore`, force checkout, or force push to discard changes.
- Never commit secrets or credentials.
- Preserve the static zero-build architecture unless an explicit architectural change is approved.
- Do not access Google Search Console without authorization.
- Do not claim an unperformed browser, deployment, or checksum check succeeded.
