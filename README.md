# ECHO Knowledge — Official Website

Official website and product showcase for **ECHO Knowledge**, a local-first AI knowledge management and document intelligence desktop application for Windows 11.

- **Live Website**: [https://dharunram-lgtm.github.io/echo-knowledge-website/](https://dharunram-lgtm.github.io/echo-knowledge-website/)
- **Core Desktop Application Repository**: [https://github.com/dharunram-lgtm/Echo_Knowledge](https://github.com/dharunram-lgtm/Echo_Knowledge)
- **Windows Releases**: [https://github.com/dharunram-lgtm/Echo_Knowledge/releases](https://github.com/dharunram-lgtm/Echo_Knowledge/releases)

---

## Overview

This repository hosts the official product website for ECHO Knowledge. It is built as an independent, lightweight, zero-dependency static web project designed for fast loading, accessible navigation, and seamless automated deployment through GitHub Pages.

### Design Standards

- **Visual Identity**: Apple Liquid Glass materials combined with Windows 11 Fluent geometry, supporting Light, Dark, and System themes. Brand blue `#1870F0`; light backgrounds `#FFFFFF` / `#F6F7F9`; dark backgrounds `#070709` / `#0D0D11` with gold `#C8A45D` accent.
- **Typography**: Dual-font typography system featuring **Geist Sans** (with fallback to Segoe UI Variable Text) for legibility and **Geist Mono** for cryptographic hashes, file paths, and technical specifications.
- **Microinteractions**: Accessible keyboard-first interactions, subtle hover states, theme persistence, smooth anchor offset scrolling, responsive showcase tab switching, and collapsible FAQ accordions.
- **Product Truth**: The checked-in release manifest `data/release.json` and marked pages target ECHO Knowledge v1.3.0. Existing screenshots predate the v1.3.0 visual refresh and updated captures are pending; see `docs/PROJECT_CONTEXT.md` for verified release facts and current limitations, and `docs/RELEASE_SYNC.md` for release synchronization.

---

## Repository Structure

```text
.
├── .github/
│   └── workflows/
│       ├── deploy-pages.yml     # Automated GitHub Actions workflow for GitHub Pages
│       └── sync-release.yml     # ERSE plan + PR delivery workflow (no auto-merge/deploy)
├── assets/
│   └── images/
│       ├── dashboard.png        # Application capture: Dashboard (1920x1020)
│       ├── my-knowledge.png     # Application capture: Document Library (1920x1020)
│       ├── collections.png      # Application capture: Collections (1920x1020)
│       ├── knowledge-graph.png  # Application capture: Interactive Graph (1920x1020)
│       ├── logo.svg             # Application vector logo
│       ├── favicon.ico          # Multi-resolution favicon
│       └── favicon.png          # PNG favicon asset
├── changelog/
│   └── index.html               # Release history and installer verification details
├── data/
│   └── release.json             # Canonical current-release manifest (v1.3.0 snapshot)
├── docs/
│   ├── PROJECT_CONTEXT.md       # Continuity context, design tokens, release state
│   └── RELEASE_SYNC.md          # ERSE architecture, CLI, workflow, and runbook
├── documentation/
│   └── index.html               # Getting started, installation, and troubleshooting guide
├── features/
│   ├── knowledge-graph/
│   │   └── index.html           # Knowledge Graph feature page
│   ├── local-knowledge-management/
│   │   └── index.html           # Local library and Collections feature page
│   └── web-clipper/
│       └── index.html           # Bundled Chromium Web Clipper feature page
├── privacy/
│   └── index.html               # Privacy, data-flow, and credential-protection guide
├── scripts/
│   ├── lib/
│   │   ├── release-core.mjs     # Manifest, rendering, validation, atomic writes
│   │   ├── release-remote.mjs   # GitHub discovery and installer verification
│   │   └── release-delivery.mjs # Plan artifacts, PR body, GitHub PR delivery
│   ├── sync-release.mjs         # ERSE CLI (check, check-remote, candidate, apply, plan, deliver)
│   └── validate-release.mjs     # Offline manifest and static-site validator
├── tests/
│   └── release-sync/            # Node.js built-in tests for ERSE
├── index.html                   # Semantic HTML5, Schema.org JSON-LD, Open Graph metadata
├── styles.css                   # Liquid Glass / Fluent CSS tokens and responsive layout
├── script.js                    # Zero-dependency vanilla JavaScript interactions
├── robots.txt                   # Search crawler directives and sitemap declaration
├── sitemap.xml                  # Canonical XML sitemap for all public pages
├── googleee62f35bdd0a1108.html  # Google Search Console verification file
└── README.md                    # Project overview and local preview instructions
```

### Content Pages

- **Homepage (`/`)** — Product overview, verified features, screenshots, workflow, privacy summary, download details, and FAQ.
- **Documentation (`/documentation/`)** — Installation, themes and modes, document import, Web Clipper setup, AI provider configuration, data locations, and troubleshooting.
- **Privacy (`/privacy/`)** — Data-flow transparency, local storage, Web Clipper loopback bridge, credential protection, offline capabilities, retention, and security boundaries.
- **Changelog (`/changelog/`)** — Version history with v1.3.0 release details and historical v1.2.x releases.
- **Feature pages (`/features/knowledge-graph/`, `/features/local-knowledge-management/`, `/features/web-clipper/`)** — Focused capability pages with dedicated screenshots and setup links.

Each of the seven pages uses a self-referencing canonical URL, unique metadata, BreadcrumbList structured data, and relative asset paths that work on GitHub Pages project hosting.

---

## Local Development & Preview

To preview the website locally:

```bash
# Using Python
python -m http.server 8080

# Using Node.js (npx)
npx serve .
```

Open your browser to `http://localhost:8080/`.

---

## Release Sync Engine (ERSE)

Current-release fields (version, date, installer filename/size/checksum/URLs, selected prose, and current-release JSON-LD) are rendered from the checked-in canonical manifest `data/release.json` into explicit markers across the seven static pages. Historical changelog sections, previous-release notes, screenshots, and manual release-note prose remain untouched. No dependencies or build step are required; Node.js 24 built-ins are sufficient.

```bash
# Safe offline checks (read-only; no network)
node scripts/sync-release.mjs --check
node scripts/validate-release.mjs

# Read-only remote verification against dharunram-lgtm/Echo_Knowledge
# Exit 0 = synchronized, exit 2 = verified update available, exit 1 = error
node scripts/sync-release.mjs --check-remote

# Generate a verified candidate outside the repository, then apply explicitly
node scripts/sync-release.mjs --candidate --out /tmp/erse-candidate/release.json
node scripts/sync-release.mjs --apply /tmp/erse-candidate/release.json

# Dry-run PR delivery plan outside the repository (zero remote mutations)
node scripts/sync-release.mjs --plan --out /tmp/erse-plan

# Run ERSE tests
node --test tests/release-sync/*.test.mjs
```

The workflow `.github/workflows/sync-release.yml` runs on `repository_dispatch` (`echo-release-published`), a schedule, and manual dispatch. A read-only `plan` job (`contents: read`) runs tests/validation, verifies the official release, and uploads plan artifacts. A separate `deliver` job (`contents: write`, `pull-requests: write`) runs only for a verified update and creates or updates one deterministic branch `automation/echo-release-v<version>` plus one pull request `chore(release): sync ECHO Knowledge v<tag>`. It never pushes to `main`, force-pushes, merges, deploys, or uploads installers; human review and merge remain required, after which the existing `Deploy GitHub Pages` workflow deploys. See [`docs/RELEASE_SYNC.md`](docs/RELEASE_SYNC.md) for architecture, manifest schema, verification details, dry-run mode, delivery protocol, cross-repository dispatch guidance, and the runbook.

---

## Deployment via GitHub Pages

This repository is configured for automated deployment via GitHub Actions (`.github/workflows/deploy-pages.yml`):

1. **Repository Settings**: In GitHub, navigate to **Settings → Pages**.
2. **Build and Deployment**: Under **Source**, select **GitHub Actions**.
3. **Trigger**: Any push to the `main` branch automatically deploys the repository root files to GitHub Pages. Manual triggering is also available via `workflow_dispatch`.

---

## License

The ECHO Knowledge website source code is released under the [MIT License](https://github.com/dharunram-lgtm/Echo_Knowledge/blob/main/LICENSE).
