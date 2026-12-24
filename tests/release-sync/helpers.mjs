import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BASELINE_MANIFEST_PATH = path.join(REPO_ROOT, 'data', 'release.json');

export const PAGE_PATHS = [
  'index.html',
  'documentation/index.html',
  'privacy/index.html',
  'changelog/index.html',
  'features/knowledge-graph/index.html',
  'features/local-knowledge-management/index.html',
  'features/web-clipper/index.html',
];

export const CANDIDATE_V140 = {
  schemaVersion: 1,
  product: 'ECHO Knowledge',
  channel: 'stable',
  source: { repository: 'dharunram-lgtm/Echo_Knowledge' },
  release: {
    id: 463425207,
    tag: 'v1.4.0',
    version: '1.4.0',
    title: 'DOCX Support',
    publishedAt: '2026-11-30T13:40:36Z',
    releaseUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.4.0',
    releaseNotesUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.4.0',
  },
  installer: {
    assetId: 812845006,
    filename: 'ECHO.Knowledge_1.4.0_x64-setup.exe',
    architecture: 'Windows x64',
    sizeBytes: 4076148,
    sha256: '6D3070F3B703A6C38FFE83DFF1BE0A85C4A717FD77308786434DAC230C95A4EB',
    downloadUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/v1.4.0/ECHO.Knowledge_1.4.0_x64-setup.exe',
  },
};

export function readBaseline() {
  return JSON.parse(fs.readFileSync(BASELINE_MANIFEST_PATH, 'utf8'));
}

/** Copy the seven static pages (no assets) into a fresh temp site root. */
export function copyPagesToTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erse-site-test-'));
  for (const rel of PAGE_PATHS) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), dest);
  }
  return dir;
}

export function snapshotPages(root) {
  const snapshot = {};
  for (const rel of PAGE_PATHS) snapshot[rel] = fs.readFileSync(path.join(root, rel), 'utf8');
  return snapshot;
}

export const TAG_COMMIT_V140 = 'd04373d5aff234cf681e1868e6149d3cca97bc66';
export const RELEASE_NOTES_V140 = `## ECHO Knowledge v1.4.0 — DOCX Support

### Highlights
- **Native Word (\`.docx\`) Support:** Pure-Rust ZIP + WordprocessingML extraction with full inline formatting.
- **Full Pipeline Integration:** DOCX files are processed through the same ingestion, chunking, and indexing pipeline.
- **Knowledge Processing Indicator:** Real-time progress for uploaded files.
- **Automatic Retry Test Coverage:** Automated retry logic for failed uploads.

### Windows x64 Installer
- **File:** \`ECHO Knowledge_1.4.0_x64-setup.exe\` (4,076,148 bytes / 3.89 MiB)
- **SHA-256:** \`6D3070F3B703A6C38FFE83DFF1BE0A85C4A717FD77308786434DAC230C95A4EB\`

### Known Limitations
- Extracts main document body only; headers, footers, footnotes, and comments are not included.
- Legacy \`.doc\` format is not supported.
`;

export const CANDIDATE_V150 = {
  schemaVersion: 1,
  product: 'ECHO Knowledge',
  channel: 'stable',
  source: { repository: 'dharunram-lgtm/Echo_Knowledge' },
  release: {
    id: 463425208,
    tag: 'v1.5.0',
    version: '1.5.0',
    title: 'Next Release',
    publishedAt: '2026-12-01T12:00:00Z',
    releaseUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.5.0',
    releaseNotesUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.5.0',
  },
  installer: {
    assetId: 812845007,
    filename: 'ECHO.Knowledge_1.5.0_x64-setup.exe',
    architecture: 'Windows x64',
    sizeBytes: 4080000,
    sha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    downloadUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/v1.5.0/ECHO.Knowledge_1.5.0_x64-setup.exe',
  },
};

export const TAG_COMMIT_V150 = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
export const RELEASE_NOTES_V150 = `## ECHO Knowledge v1.5.0 — Next Release

### Highlights
- **New Feature:** A brand new feature.
- **Performance:** Faster processing.

### Known Limitations
- None.
`;

export function removeTempDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}
