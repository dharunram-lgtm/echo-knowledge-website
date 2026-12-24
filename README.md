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
- **Product Truth**: Website content targets ECHO Knowledge v1.3.0. Existing screenshots predate the v1.3.0 visual refresh and updated captures are pending; see `docs/PROJECT_CONTEXT.md` for verified release facts and current limitations.

---

## Repository Structure

```text
.
├── .github/
│   └── workflows/
│       └── deploy-pages.yml     # Automated GitHub Actions workflow for GitHub Pages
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
├── docs/
│   └── PROJECT_CONTEXT.md       # Continuity context, design tokens, release state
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

## Deployment via GitHub Pages

This repository is configured for automated deployment via GitHub Actions (`.github/workflows/deploy-pages.yml`):

1. **Repository Settings**: In GitHub, navigate to **Settings → Pages**.
2. **Build and Deployment**: Under **Source**, select **GitHub Actions**.
3. **Trigger**: Any push to the `main` branch automatically deploys the repository root files to GitHub Pages. Manual triggering is also available via `workflow_dispatch`.

---

## License

The ECHO Knowledge website source code is released under the [MIT License](https://github.com/dharunram-lgtm/Echo_Knowledge/blob/main/LICENSE).
