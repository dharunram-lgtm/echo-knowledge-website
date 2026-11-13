# ECHO Knowledge — Official Website

Official website and product showcase for **ECHO Knowledge**, a local-first AI knowledge management and document intelligence desktop application for Windows 11.

- **Live Website**: [https://dharunram-lgtm.github.io/echo-knowledge-website/](https://dharunram-lgtm.github.io/echo-knowledge-website/)
- **Core Desktop Application Repository**: [https://github.com/dharunram-lgtm/Echo_Knowledge](https://github.com/dharunram-lgtm/Echo_Knowledge)
- **Windows Releases**: [https://github.com/dharunram-lgtm/Echo_Knowledge/releases](https://github.com/dharunram-lgtm/Echo_Knowledge/releases)

---

## Overview

This repository hosts the official product website for ECHO Knowledge. It is built as an independent, lightweight, zero-dependency static web project designed for fast loading, accessible navigation, and seamless automated deployment through GitHub Pages.

### Design Standards

- **Visual Identity**: Windows 11 Fluent dark aesthetics with dark charcoal surfaces (`#181819`), high-contrast headings, and subtle cyan accents (`#45BDF0`).
- **Typography**: Dual-font typography system featuring **Geist Sans** (with fallback to Segoe UI Variable Text) for legibility and **Geist Mono** for cryptographic hashes, file paths, and technical specifications.
- **Microinteractions**: Accessible keyboard-first interactions, subtle hover states, smooth anchor offset scrolling, responsive showcase tab switching, and collapsible FAQ accordions.
- **Product Truth**: Every screenshot, architecture diagram, and feature presentation is derived strictly from the verified ECHO Knowledge desktop codebase.

---

## Repository Structure

```text
.
├── .github/
│   └── workflows/
│       └── deploy-pages.yml     # Automated GitHub Actions workflow for GitHub Pages
├── assets/
│   └── images/
│       ├── dashboard.png        # Official application capture: Dashboard
│       ├── my-knowledge.png     # Official application capture: Document Library
│       ├── collections.png      # Official application capture: Collections
│       ├── knowledge-graph.png  # Official application capture: Interactive Graph
│       ├── logo.svg             # Application vector logo
│       ├── favicon.ico          # Multi-resolution favicon
│       └── favicon.png          # PNG favicon asset
├── documentation/
│   └── index.html               # Getting started, installation, and troubleshooting guide
├── privacy/
│   └── index.html               # Privacy, data-flow, and credential-protection guide
├── index.html                   # Semantic HTML5, Schema.org JSON-LD, Open Graph metadata
├── styles.css                   # Custom Fluent CSS tokens, responsive layout styles
├── script.js                    # Zero-dependency vanilla JavaScript interactions
├── robots.txt                   # Search crawler directives and sitemap declaration
├── sitemap.xml                  # Canonical XML sitemap for all public pages
├── googleee62f35bdd0a1108.html  # Google Search Console verification file
└── README.md                    # Project documentation
```

### Content Pages

- **Homepage (`/`)** — Product overview, verified features, screenshots, workflow, privacy summary, download details, and FAQ.
- **Documentation (`/documentation/`)** — Installation, document import, AI provider setup, data locations, and troubleshooting.
- **Privacy (`/privacy/`)** — Data-flow transparency, local storage paths, credential protection, offline capabilities, retention, and security boundaries.

Each page uses a self-referencing canonical URL, unique metadata, BreadcrumbList structured data, and relative asset paths that work on GitHub Pages project hosting.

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
