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

- **Committed baseline:** `main` at `f21711b` (website v1.2.1, 2026-11-13).
- **Locally verified working-tree checkpoint:** adds the v1.3.0 redesign, updated documentation/privacy pages, changelog, three feature pages, updated screenshots, and a 7-URL sitemap.
- **Deployed state:** the live GitHub Pages site reflected the v1.2.1 baseline until the Stage 1 checkpoint is approved, committed, and pushed. New routes were not live at audit time.

These states must be described separately in reports. Do not assume an uncommitted working-tree file is deployed.

## Stage status

- **Stage 0 (completed, 2026-12-24):** read-only recovery, ground-truth audit, and continuity report.
- **Stage 1 (in progress in the working tree):** preserve and repair the existing v1.3.0 checkpoint, correct confirmed link/dimension/whitespace issues, update repository docs, and validate before an approval-gated commit.
- **Stage 2+ (deferred; do not silently drop):** current v1.3.0 screenshot recapture, full browser/visual audit, progressive enhancement for reveal animations, full contrast validation, automated link-checking CI, Lighthouse/Core Web Vitals, Google Search Console dashboard verification and sitemap resubmission, branded 404 page, SaaS conversion improvements, custom domain evaluation, advanced analytics, and future product landing-page enhancements.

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

The current website target is ECHO Knowledge v1.3.0. Verified public product facts from the Stage 0 audit:

- Release: `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.3.0`
- Published: 2026-11-29
- Installer: `ECHO.Knowledge_1.3.0_x64-setup.exe`
- Size: `4,247,232 bytes`
- Advertised and previously verified SHA-256: `9CCDB015C7E907C8330604E356CD4A456FCC041B0F1A3DFAA41EB5162F2571D1`

Do not change checksum or size values without independently verifying the release asset. Product feature descriptions are website/release-note claims; desktop application source is not part of this repository.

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
- `README.md` — repository overview and local preview instructions

## Validation commands

```powershell
git status --short --branch
git diff --check
node --check script.js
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

- The working-tree v1.3.0 checkpoint must be committed and pushed before it is live.
- Screenshots predate the v1.3.0 visual refresh; updated captures are deferred pending authorized capture.
- Screenshot intrinsic dimensions are 1920x1020; declarations are corrected in the Stage 1 checkpoint.
- `.reveal` content visibility still depends on JavaScript unless reduced motion is active; progressive enhancement is deferred.
- Some theme color combinations may be below WCAG AA normal-text contrast; full contrast validation is deferred.
- No automated link/HTML/JSON-LD CI check exists.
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
