/**
 * ERSE — ECHO Release Sync Engine shared core.
 *
 * Pure Node.js built-ins only. No network access, no dependencies.
 * Provides semantic-version handling, manifest validation, deterministic
 * static HTML rendering for explicit release markers, JSON-LD synchronization,
 * and release-consistency validation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = 1;
export const PRODUCT_NAME = 'ECHO Knowledge';
export const CHANNEL = 'stable';
export const EXPECTED_REPOSITORY = 'dharunram-lgtm/Echo_Knowledge';
export const EXPECTED_ARCHITECTURE = 'Windows x64';
export const MAX_INSTALLER_BYTES = 512 * 1024 * 1024;
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export class ReleaseSyncError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ReleaseSyncError';
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Semantic versions
// ---------------------------------------------------------------------------

const NUMERIC_ID = '(?:0|[1-9]\\d*)';
const VERSION_RE = new RegExp(`^(${NUMERIC_ID})\\.(${NUMERIC_ID})\\.(${NUMERIC_ID})$`);
const TAG_RE = new RegExp(`^v(${NUMERIC_ID})\\.(${NUMERIC_ID})\\.(${NUMERIC_ID})(?:-([A-Za-z][A-Za-z0-9]*))?$`);
const PRERELEASE_SUFFIX_RE = /^(?:alpha|beta|rc|pre|prerelease|preview|dev|nightly|snapshot|canary|wip|draft)(?:\d|$)/i;

function parseParts(match, tag) {
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  if (match[4] && PRERELEASE_SUFFIX_RE.test(match[4])) return null;
  return {
    tag: tag === undefined ? `v${major}.${minor}.${patch}` : tag,
    version: `${major}.${minor}.${patch}`,
    major,
    minor,
    patch,
  };
}

/** Parse a bare stable semantic version ("1.3.0"). Rejects prerelease/build metadata. */
export function parseStableVersion(version) {
  if (typeof version !== 'string') return null;
  const match = VERSION_RE.exec(version);
  return match ? parseParts(match) : null;
}

/** Parse a stable product tag ("v1.3.0"). The product uses a leading "v" convention. */
export function parseStableTag(tag) {
  if (typeof tag !== 'string') return null;
  const match = TAG_RE.exec(tag);
  return match ? parseParts(match, tag) : null;
}

/** Deterministic semantic-version comparison. Returns -1, 0, or 1. */
export function compareVersions(a, b) {
  const left = typeof a === 'string' ? (parseStableTag(a) || parseStableVersion(a)) : a;
  const right = typeof b === 'string' ? (parseStableTag(b) || parseStableVersion(b)) : b;
  if (!left || !right) {
    throw new ReleaseSyncError('Cannot compare invalid stable semantic versions.');
  }
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] < right[key]) return -1;
    if (left[key] > right[key]) return 1;
  }
  return 0;
}

export function expectedInstallerFilename(version) {
  return `ECHO.Knowledge_${version}_x64-setup.exe`;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const DATE_HEADER_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_RE.test(value)) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  const canonical = new Date(time).toISOString();
  // Accept second precision (GitHub API default) or millisecond precision.
  const normalized = value.includes('.') ? canonical : `${canonical.slice(0, 19)}Z`;
  return normalized === value;
}

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !DATE_HEADER_RE.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

const humanDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatHumanDate(isoTimestamp) {
  if (!isValidIsoTimestamp(isoTimestamp)) {
    throw new ReleaseSyncError(`Invalid ISO timestamp: ${String(isoTimestamp)}`);
  }
  return humanDateFormatter.format(new Date(isoTimestamp));
}

export function formatIsoDate(isoTimestamp) {
  if (!isValidIsoTimestamp(isoTimestamp)) {
    throw new ReleaseSyncError(`Invalid ISO timestamp: ${String(isoTimestamp)}`);
  }
  return new Date(Date.parse(isoTimestamp)).toISOString().slice(0, 10);
}

const numberFormatter = new Intl.NumberFormat('en-US');

export function formatBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new ReleaseSyncError(`Invalid installer size: ${String(bytes)}`);
  }
  return `${numberFormatter.format(bytes)} bytes`;
}

export function formatSizeDetailed(bytes) {
  return `${formatBytes(bytes)} (${(bytes / (1024 * 1024)).toFixed(2)} MiB)`;
}

// ---------------------------------------------------------------------------
// Manifest schema validation
// ---------------------------------------------------------------------------

const SHA256_RE = /^[0-9A-F]{64}$/;
const REPOSITORY_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function checkString(errors, value, label, { maxLength = 300, forbidMarkup = false } = {}) {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${label}: must be a non-empty string`);
    return false;
  }
  if (value.length > maxLength || CONTROL_CHAR_RE.test(value)) {
    errors.push(`${label}: contains control characters or exceeds ${maxLength} characters`);
    return false;
  }
  if (forbidMarkup && /[<>]/.test(value)) {
    errors.push(`${label}: must not contain markup characters`);
    return false;
  }
  return true;
}

function checkKeys(errors, object, label, allowed) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      errors.push(`${label}: unexpected field "${key}"`);
    }
  }
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) {
      errors.push(`${label}: missing required field "${key}"`);
    }
  }
}

/**
 * Validate a release manifest. Returns an array of clear error messages.
 * Never throws for invalid data.
 */
export function validateManifest(manifest) {
  const errors = [];
  if (!isPlainObject(manifest)) {
    return ['manifest: must be a JSON object'];
  }

  checkKeys(errors, manifest, 'manifest', ['schemaVersion', 'product', 'channel', 'source', 'release', 'installer']);

  if (manifest.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion: expected ${SCHEMA_VERSION}, got ${JSON.stringify(manifest.schemaVersion)}`);
  }
  if (manifest.product !== PRODUCT_NAME) {
    errors.push(`product: expected "${PRODUCT_NAME}", got ${JSON.stringify(manifest.product)}`);
  }
  if (manifest.channel !== CHANNEL) {
    errors.push(`channel: expected "${CHANNEL}", got ${JSON.stringify(manifest.channel)}`);
  }

  let repository = null;
  if (!isPlainObject(manifest.source)) {
    errors.push('source: must be an object');
  } else {
    checkKeys(errors, manifest.source, 'source', ['repository']);
    if (checkString(errors, manifest.source.repository, 'source.repository', { maxLength: 140 })) {
      if (!REPOSITORY_RE.test(manifest.source.repository)) {
        errors.push(`source.repository: invalid repository identifier ${JSON.stringify(manifest.source.repository)}`);
      } else {
        repository = manifest.source.repository;
        if (repository !== EXPECTED_REPOSITORY) {
          errors.push(`source.repository: expected "${EXPECTED_REPOSITORY}", got "${repository}"`);
        }
      }
    }
  }

  let tag = null;
  let version = null;
  let parsedVersion = null;
  if (!isPlainObject(manifest.release)) {
    errors.push('release: must be an object');
  } else {
    const r = manifest.release;
    checkKeys(errors, r, 'release', ['id', 'tag', 'version', 'title', 'publishedAt', 'releaseUrl', 'releaseNotesUrl']);
    if (!isPositiveInteger(r.id)) {
      errors.push(`release.id: must be a positive integer, got ${JSON.stringify(r.id)}`);
    }
    const parsedTag = parseStableTag(r.tag);
    if (!parsedTag) {
      errors.push(`release.tag: must be a stable tag like v1.3.0, got ${JSON.stringify(r.tag)}`);
    } else {
      tag = parsedTag.tag;
      version = parsedTag.version;
      parsedVersion = parsedTag;
    }
    const parsedBare = parseStableVersion(r.version);
    if (!parsedBare) {
      errors.push(`release.version: must be a stable semantic version, got ${JSON.stringify(r.version)}`);
    } else if (parsedVersion && parsedBare.version !== version) {
      errors.push(`release.version: tag/version mismatch (tag ${JSON.stringify(r.tag)} vs version ${JSON.stringify(r.version)})`);
    }
    if (checkString(errors, r.title, 'release.title', { maxLength: 120, forbidMarkup: true })
      && r.title !== r.title.trim()) {
      errors.push('release.title: must not have leading or trailing whitespace');
    }
    if (!isValidIsoTimestamp(r.publishedAt)) {
      errors.push(`release.publishedAt: must be a valid ISO 8601 UTC timestamp, got ${JSON.stringify(r.publishedAt)}`);
    }
    if (checkString(errors, r.releaseUrl, 'release.releaseUrl', { maxLength: 500 }) && repository && tag) {
      const expected = `https://github.com/${repository}/releases/tag/${tag}`;
      if (r.releaseUrl !== expected) {
        errors.push(`release.releaseUrl: expected "${expected}", got "${r.releaseUrl}"`);
      }
    }
    if (checkString(errors, r.releaseNotesUrl, 'release.releaseNotesUrl', { maxLength: 500 }) && repository && tag) {
      const expected = `https://github.com/${repository}/releases/tag/${tag}`;
      if (r.releaseNotesUrl !== expected) {
        errors.push(`release.releaseNotesUrl: expected "${expected}", got "${r.releaseNotesUrl}"`);
      }
    }
  }

  if (!isPlainObject(manifest.installer)) {
    errors.push('installer: must be an object');
  } else {
    const i = manifest.installer;
    checkKeys(errors, i, 'installer', ['assetId', 'filename', 'architecture', 'sizeBytes', 'sha256', 'downloadUrl']);
    if (!isPositiveInteger(i.assetId)) {
      errors.push(`installer.assetId: must be a positive integer, got ${JSON.stringify(i.assetId)}`);
    }
    let filenameOk = false;
    if (checkString(errors, i.filename, 'installer.filename', { maxLength: 200 })) {
      if (version && i.filename !== expectedInstallerFilename(version)) {
        errors.push(`installer.filename: expected "${expectedInstallerFilename(version)}" for version ${version}, got "${i.filename}"`);
      } else if (/[\\/]/.test(i.filename) || i.filename.includes('..')) {
        errors.push('installer.filename: must not contain path separators or traversal sequences');
      } else {
        filenameOk = true;
      }
    }
    if (i.architecture !== EXPECTED_ARCHITECTURE) {
      errors.push(`installer.architecture: expected "${EXPECTED_ARCHITECTURE}", got ${JSON.stringify(i.architecture)}`);
    }
    if (!isPositiveInteger(i.sizeBytes)) {
      errors.push(`installer.sizeBytes: must be a positive integer, got ${JSON.stringify(i.sizeBytes)}`);
    } else if (i.sizeBytes > MAX_INSTALLER_BYTES) {
      errors.push(`installer.sizeBytes: exceeds maximum allowed size of ${MAX_INSTALLER_BYTES} bytes`);
    }
    if (typeof i.sha256 !== 'string' || !SHA256_RE.test(i.sha256)) {
      errors.push('installer.sha256: must be exactly 64 uppercase hexadecimal characters');
    }
    if (checkString(errors, i.downloadUrl, 'installer.downloadUrl', { maxLength: 600 }) && repository && tag && filenameOk) {
      const expected = `https://github.com/${repository}/releases/download/${tag}/${i.filename}`;
      if (i.downloadUrl !== expected) {
        errors.push(`installer.downloadUrl: expected "${expected}", got "${i.downloadUrl}"`);
      }
    }
  }

  return errors;
}

export function assertValidManifest(manifest) {
  const errors = validateManifest(manifest);
  if (errors.length > 0) {
    throw new ReleaseSyncError(`Invalid release manifest:\n - ${errors.join('\n - ')}`, errors);
  }
  return manifest;
}

export function readManifestFile(manifestPath) {
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    throw new ReleaseSyncError(`Cannot read manifest ${manifestPath}: ${error.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new ReleaseSyncError(`Manifest ${manifestPath} is not valid JSON: ${error.message}`);
  }
  assertValidManifest(data);
  return data;
}

export function serializeManifest(manifest) {
  assertValidManifest(manifest);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Static page release-field contract
// ---------------------------------------------------------------------------

export const PAGES = [
  'index.html',
  'documentation/index.html',
  'privacy/index.html',
  'changelog/index.html',
  'features/knowledge-graph/index.html',
  'features/local-knowledge-management/index.html',
  'features/web-clipper/index.html',
];

export const PAGE_CONTRACT = {
  'index.html': {
    version: 21,
    'release-date': 2,
    'installer-filename': 1,
    'installer-architecture': 1,
    'installer-size-detailed': 1,
    sha256: 1,
    'installer-download': 1,
    'release-url': 2,
    'release-notes-url': 1,
    'sha256-copy': 1,
  },
  'documentation/index.html': {
    version: 23,
    'release-date': 1,
    'installer-filename': 2,
    'installer-size': 2,
    sha256: 1,
    'installer-download': 2,
    'release-url': 2,
    'release-notes-url': 1,
  },
  'privacy/index.html': {
    version: 14,
    'release-date': 1,
    'installer-download': 1,
    'release-url': 1,
  },
  'changelog/index.html': {
    version: 9,
    'release-date': 2,
    'installer-filename': 1,
    'installer-size': 1,
    'installer-download': 1,
    'release-url': 2,
  },
  'features/knowledge-graph/index.html': {
    version: 9,
    'release-url': 1,
  },
  'features/local-knowledge-management/index.html': {
    version: 8,
    'release-url': 1,
  },
  'features/web-clipper/index.html': {
    version: 9,
    'release-url': 1,
  },
};

const TEXT_FIELDS = new Set([
  'version',
  'version-number',
  'release-date',
  'installer-filename',
  'installer-architecture',
  'installer-size',
  'installer-size-detailed',
  'sha256',
]);

const ATTRIBUTE_FIELDS = {
  'installer-download': { tag: 'a', attr: 'href', value: (m) => m.installer.downloadUrl },
  'release-url': { tag: 'a', attr: 'href', value: (m) => m.release.releaseUrl },
  'release-notes-url': { tag: 'a', attr: 'href', value: (m) => m.release.releaseNotesUrl },
  'sha256-copy': { tag: 'button', attr: 'data-copy-text', value: (m) => m.installer.sha256 },
};

function defaultFieldText(field, manifest) {
  switch (field) {
    case 'version': return manifest.release.tag;
    case 'version-number': return manifest.release.version;
    case 'release-date': return formatHumanDate(manifest.release.publishedAt);
    case 'installer-filename': return manifest.installer.filename;
    case 'installer-architecture': return manifest.installer.architecture;
    case 'installer-size': return formatBytes(manifest.installer.sizeBytes);
    case 'installer-size-detailed': return formatSizeDetailed(manifest.installer.sizeBytes);
    case 'sha256': return manifest.installer.sha256;
    default: throw new ReleaseSyncError(`Unknown release text field: ${field}`);
  }
}

export function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function decodeBasicEntities(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

export function templateTokens(manifest) {
  return {
    tag: manifest.release.tag,
    version: manifest.release.version,
    'version-number': manifest.release.version,
    title: manifest.release.title,
    date: formatHumanDate(manifest.release.publishedAt),
    datetime: formatIsoDate(manifest.release.publishedAt),
    filename: manifest.installer.filename,
    architecture: manifest.installer.architecture,
    size: formatBytes(manifest.installer.sizeBytes),
    sizeDetailed: formatSizeDetailed(manifest.installer.sizeBytes),
    sha256: manifest.installer.sha256,
    downloadUrl: manifest.installer.downloadUrl,
    releaseUrl: manifest.release.releaseUrl,
    releaseNotesUrl: manifest.release.releaseNotesUrl,
  };
}

/**
 * Render a data-release-template string using validated manifest values.
 * Rejects markup characters, control characters and unknown placeholders.
 */
export function renderTemplate(template, manifest) {
  if (typeof template !== 'string' || template.length === 0 || template.length > 500) {
    throw new ReleaseSyncError('data-release-template must be a non-empty string of at most 500 characters');
  }
  if (CONTROL_CHAR_RE.test(template) || /[<>]/.test(template)) {
    throw new ReleaseSyncError('data-release-template must not contain markup characters or control characters');
  }
  const tokens = templateTokens(manifest);
  const rendered = template.replace(/\{([A-Za-z0-9-]+)\}/g, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(tokens, name)) {
      throw new ReleaseSyncError(`Unknown template token ${whole}`);
    }
    return tokens[name];
  });
  if (/[{}]/.test(rendered)) {
    throw new ReleaseSyncError('data-release-template contains an unmatched brace');
  }
  return rendered;
}

function extractAttribute(openingTag, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`\\s${escaped}="([^"]*)"`).exec(openingTag);
  return match ? decodeBasicEntities(match[1]) : null;
}

function setAttribute(openingTag, name, value) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(\\s${escaped}=")[^"]*(")`);
  const safeValue = escapeHtml(value);
  if (pattern.test(openingTag)) {
    return openingTag.replace(pattern, `$1${safeValue}$2`);
  }
  return openingTag.replace(/\s*>$/, ` ${name}="${safeValue}">`);
}

function getOpeningTagAt(html, index) {
  const openStart = html.lastIndexOf('<', index);
  const openEnd = html.indexOf('>', index);
  if (openStart < 0 || openEnd < 0 || openEnd < index) return null;
  const openingTag = html.slice(openStart, openEnd + 1);
  if (/^<\//.test(openingTag) || /^<[!?]/.test(openingTag)) return null;
  const nameMatch = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(openingTag);
  if (!nameMatch) return null;
  const markerCount = (openingTag.match(/\sdata-release-field="/g) || []).length;
  return { openStart, openEnd, openingTag, tag: nameMatch[1].toLowerCase(), markerCount };
}

function rawAttribute(openingTag, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`\\s${escaped}="([^"]*)"`).exec(openingTag);
  return match ? { raw: match[1], decoded: decodeBasicEntities(match[1]) } : null;
}

function makeDesired(field, template, attrOverride, tagName, manifest) {
  if (Object.prototype.hasOwnProperty.call(ATTRIBUTE_FIELDS, field)) {
    const spec = ATTRIBUTE_FIELDS[field];
    if (template !== null || attrOverride !== null) {
      throw new ReleaseSyncError(`Attribute field "${field}" must not define data-release-template or data-release-attr`);
    }
    if (tagName !== spec.tag) {
      throw new ReleaseSyncError(`field="${field}" must be placed on <${spec.tag}>, found <${tagName}>`);
    }
    return { kind: 'attribute', attr: spec.attr, value: spec.value(manifest) };
  }
  if (!TEXT_FIELDS.has(field)) {
    throw new ReleaseSyncError(`Unknown data-release-field "${field}"`);
  }
  if (attrOverride !== null) {
    if (!['content', 'alt', 'title', 'aria-label'].includes(attrOverride)) {
      throw new ReleaseSyncError(`data-release-attr must be one of content, alt, title, aria-label; got ${JSON.stringify(attrOverride)}`);
    }
    if (field === 'release-date') {
      throw new ReleaseSyncError('Field "release-date" must be rendered as <time> text, not an attribute override');
    }
    if (template === null) {
      throw new ReleaseSyncError(`field="${field}" with data-release-attr must define data-release-template`);
    }
    return { kind: 'attribute', attr: attrOverride, value: renderTemplate(template, manifest) };
  }
  if (field === 'release-date') {
    if (template !== null) {
      throw new ReleaseSyncError('Field "release-date" must not define data-release-template');
    }
    if (tagName !== 'time') {
      throw new ReleaseSyncError(`field="release-date" must be placed on <time>, found <${tagName}>`);
    }
    return { kind: 'text', text: formatHumanDate(manifest.release.publishedAt), datetime: formatIsoDate(manifest.release.publishedAt) };
  }
  const text = template === null ? defaultFieldText(field, manifest) : renderTemplate(template, manifest);
  return { kind: 'text', text };
}

// ---------------------------------------------------------------------------
// JSON-LD synchronization
// ---------------------------------------------------------------------------

const JSONLD_RULES = {
  'index.html': {
    nodeType: 'SoftwareApplication',
    fields: {
      softwareVersion: (m) => m.release.version,
      datePublished: (m) => formatIsoDate(m.release.publishedAt),
      downloadUrl: (m) => m.installer.downloadUrl,
      installUrl: (m) => m.release.releaseUrl,
    },
  },
  'documentation/index.html': {
    nodeType: 'TechArticle',
    fields: {
      dateModified: (m) => formatIsoDate(m.release.publishedAt),
      headline: 'Getting started with ECHO Knowledge {tag}',
      description: 'Install ECHO Knowledge {tag} on Windows 10 or 11, configure Normal and Developer modes, import PDF/MD/TXT files, set up the bundled Chromium Web Clipper, and configure Gemini or Groq.',
    },
  },
  'privacy/index.html': {
    nodeType: 'WebPage',
    fields: {
      dateModified: (m) => formatIsoDate(m.release.publishedAt),
      name: 'Privacy & Security ({tag}) — ECHO Knowledge for Windows',
      description: 'A transparent guide to ECHO Knowledge {tag} data handling: local SQLite storage, Windows Credential Manager, loopback Web Clipper bridge, zero telemetry, and direct-to-provider AI requests.',
    },
  },
  'changelog/index.html': {
    nodeType: 'WebPage',
    fields: {
      dateModified: (m) => formatIsoDate(m.release.publishedAt),
      description: 'Release history and changelog for ECHO Knowledge on Windows, including the latest release and all historical versions.',
    },
  },
  'features/knowledge-graph/index.html': {
    nodeType: 'WebPage',
    fields: {
      dateModified: (m) => formatIsoDate(m.release.publishedAt),
    },
  },
  'features/local-knowledge-management/index.html': {
    nodeType: 'WebPage',
    fields: {
      dateModified: (m) => formatIsoDate(m.release.publishedAt),
    },
  },
  'features/web-clipper/index.html': {
    nodeType: 'WebPage',
    fields: {
      dateModified: (m) => formatIsoDate(m.release.publishedAt),
    },
  },
};

function jsonldExpected(spec, manifest) {
  return typeof spec === 'function' ? spec(manifest) : renderTemplate(spec, manifest);
}

function updateJsonLd(html, manifest, label) {
  const rule = JSONLD_RULES[label] || null;
  const errors = [];
  const mismatches = [];
  let changed = false;
  let matchedNodes = 0;
  const scriptRe = /(<script\s+type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g;

  const output = html.replace(scriptRe, (whole, open, body, close) => {
    let data;
    try {
      data = JSON.parse(body);
    } catch (error) {
      errors.push(`${label}: JSON-LD block is not valid JSON: ${error.message}`);
      return whole;
    }
    if (!rule) return whole;
    const nodes = Array.isArray(data?.['@graph']) ? data['@graph'] : [data];
    const changes = [];
    for (const node of nodes) {
      if (!isPlainObject(node) || node['@type'] !== rule.nodeType) continue;
      matchedNodes += 1;
      for (const [key, spec] of Object.entries(rule.fields)) {
        const expected = jsonldExpected(spec, manifest);
        if (node[key] !== expected) {
          mismatches.push({
            field: `JSON-LD ${rule.nodeType}.${key}`,
            expected,
            actual: node[key] === undefined ? '(missing)' : String(node[key]),
          });
          changes.push({ key, oldValue: node[key], expected });
          node[key] = expected;
        }
      }
    }
    if (changes.length === 0) return whole;

    // Prefer targeted literal replacements so unrelated JSON-LD formatting is
    // preserved byte-for-byte. Fall back to deterministic reserialization only
    // when a value is missing or the literal is ambiguous in this block.
    let targeted = body;
    let targetedOk = true;
    for (const change of changes) {
      if (change.oldValue === undefined) { targetedOk = false; break; }
      const oldLiteral = JSON.stringify(change.oldValue);
      const newLiteral = JSON.stringify(change.expected);
      const first = targeted.indexOf(oldLiteral);
      if (first < 0 || targeted.indexOf(oldLiteral, first + oldLiteral.length) >= 0) {
        targetedOk = false;
        break;
      }
      targeted = targeted.slice(0, first) + newLiteral + targeted.slice(first + oldLiteral.length);
    }
    if (targetedOk) {
      try {
        const reparsed = JSON.parse(targeted);
        const reparsedNodes = Array.isArray(reparsed?.['@graph']) ? reparsed['@graph'] : [reparsed];
        const matchingAfter = reparsedNodes.filter((node) => isPlainObject(node) && node['@type'] === rule.nodeType);
        if (matchingAfter.length !== matchedNodes
          || changes.some((change) => !matchingAfter.every((node) => node[change.key] === change.expected))) {
          targetedOk = false;
        }
      } catch {
        targetedOk = false;
      }
    }
    if (targetedOk) {
      changed = true;
      return `${open}${targeted}${close}`;
    }

    changed = true;
    const serialized = JSON.stringify(data, null, 2)
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
    return `${open}\n${serialized}\n  ${close}`;
  });

  return { output, errors, mismatches, changed, matchedNodes, configured: Boolean(rule) };
}

// ---------------------------------------------------------------------------
// HTML rendering
// ---------------------------------------------------------------------------

/**
 * Render explicit release markers and current-release JSON-LD in one HTML file.
 * Does not throw for marker value mismatches; returns structured mismatch data.
 * Throws only when the manifest itself is invalid.
 */
export function renderHtml(html, manifest, label = 'html') {
  assertValidManifest(manifest);
  const markerRe = /data-release-field="([^"]*)"/g;
  const matches = [...html.matchAll(markerRe)];
  const errors = [];
  const replacements = [];
  const markers = [];
  const counts = {};

  for (const match of matches) {
    const field = match[1];
    counts[field] = (counts[field] || 0) + 1;
    const loc = getOpeningTagAt(html, match.index);
    if (!loc) {
      errors.push(`${label}: data-release-field="${field}" is not inside a valid opening tag`);
      continue;
    }
    if (loc.markerCount !== 1) {
      errors.push(`${label}: multiple data-release-field attributes on one <${loc.tag}> element`);
      continue;
    }
    const templateAttr = rawAttribute(loc.openingTag, 'data-release-template');
    const attrAttr = rawAttribute(loc.openingTag, 'data-release-attr');
    const template = templateAttr ? templateAttr.decoded : null;
    const attrOverride = attrAttr ? attrAttr.decoded : null;

    let desired;
    try {
      desired = makeDesired(field, template, attrOverride, loc.tag, manifest);
    } catch (error) {
      errors.push(`${label}: ${error.message}`);
      continue;
    }

    if (desired.kind === 'attribute') {
      const actualRaw = rawAttribute(loc.openingTag, desired.attr);
      if (!actualRaw) {
        errors.push(`${label}: field="${field}" expected attribute ${desired.attr} on <${loc.tag}> but it is missing`);
        continue;
      }
      const actual = actualRaw.decoded;
      const matchesValue = actual === desired.value;
      if (!matchesValue) {
        replacements.push({ start: loc.openStart, end: loc.openEnd + 1, text: setAttribute(loc.openingTag, desired.attr, desired.value) });
      }
      markers.push({
        field, kind: 'attribute', tag: loc.tag, attr: desired.attr,
        actual, expected: desired.value, matches: matchesValue,
        datetimeMismatch: null,
      });
      continue;
    }

    // Text field: must be a plain-text element with a matching closing tag.
    if (/\/>$/.test(loc.openingTag)) {
      errors.push(`${label}: text field="${field}" cannot be placed on a self-closing element`);
      continue;
    }
    const closeRe = new RegExp(`</${loc.tag}\\s*>`, 'i');
    const rest = html.slice(loc.openEnd + 1);
    const closeMatch = closeRe.exec(rest);
    if (!closeMatch) {
      errors.push(`${label}: text field="${field}" on <${loc.tag}> has no closing tag`);
      continue;
    }
    const contentStart = loc.openEnd + 1;
    const contentEnd = contentStart + closeMatch.index;
    const rawContent = html.slice(contentStart, contentEnd);
    if (/[<>]/.test(rawContent)) {
      errors.push(`${label}: text field="${field}" on <${loc.tag}> contains nested markup; only plain text is supported`);
      continue;
    }
    const expectedRendered = escapeHtml(desired.text);
    const actualText = decodeBasicEntities(rawContent);
    let newOpeningTag = loc.openingTag;
    let textMatches = rawContent === expectedRendered;
    let datetimeMismatch = null;
    if (field === 'release-date') {
      const actualDatetime = extractAttribute(loc.openingTag, 'datetime');
      if (actualDatetime !== desired.datetime) {
        datetimeMismatch = { field: 'release-date datetime', expected: desired.datetime, actual: actualDatetime === null ? '(missing)' : actualDatetime };
        textMatches = false;
      }
      newOpeningTag = setAttribute(loc.openingTag, 'datetime', desired.datetime);
    }
    if (!textMatches) {
      replacements.push({
        start: loc.openStart,
        end: contentEnd + closeMatch[0].length,
        text: `${newOpeningTag}${expectedRendered}</${loc.tag}>`,
      });
    }
    markers.push({
      field, kind: 'text', tag: loc.tag, attr: null,
      actual: actualText, expected: desired.text, matches: textMatches,
      datetimeMismatch,
    });
  }

  // Detect overlapping edits (e.g., nested text markers), which are not supported.
  replacements.sort((a, b) => a.start - b.start);
  for (let i = 1; i < replacements.length; i += 1) {
    if (replacements[i].start < replacements[i - 1].end) {
      errors.push(`${label}: overlapping data-release-field edits detected`);
      break;
    }
  }

  let output = html;
  if (errors.length === 0 && replacements.length > 0) {
    for (let i = replacements.length - 1; i >= 0; i -= 1) {
      const edit = replacements[i];
      output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    }
  }

  const jsonLdResult = updateJsonLd(output, manifest, label);
  const mismatchList = markers
    .filter((m) => !m.matches && m.datetimeMismatch === null)
    .map((m) => ({ field: m.field, kind: m.kind, attr: m.attr, expected: m.expected, actual: m.actual }));
  for (const m of markers) {
    if (m.datetimeMismatch) mismatchList.push({ ...m.datetimeMismatch, kind: 'attribute', attr: 'datetime', fromField: m.field });
  }
  errors.push(...jsonLdResult.errors);
  // If marker edits were computed but JSON-LD failed, do not pretend output is valid.
  if (jsonLdResult.errors.length === 0 && errors.length === 0) output = jsonLdResult.output;

  return {
    output,
    errors,
    markers,
    markerCounts: counts,
    mismatches: mismatchList,
    jsonldMismatches: jsonLdResult.mismatches,
    matchedJsonLdNodes: jsonLdResult.matchedNodes,
    jsonLdConfigured: jsonLdResult.configured,
    softwareAppsFound: label === 'index.html' ? jsonLdResult.matchedNodes : 0,
    changed: replacements.length > 0 || jsonLdResult.changed,
  };
}

// ---------------------------------------------------------------------------
// Site rendering and validation
// ---------------------------------------------------------------------------

function resolveSiteRoot(root) {
  return path.resolve(root || REPO_ROOT);
}

/**
 * Validate all site pages against a manifest. Optional `contents` overrides
 * file reads (used to validate a proposed rendered site before writing).
 */
export function validateSite(root, manifest, { contents = null, changelogEntry = null } = {}) {
  const manifestErrors = validateManifest(manifest);
  if (manifestErrors.length > 0) {
    return { ok: false, errors: manifestErrors.map((e) => `manifest: ${e}`), pages: 0 };
  }
  const entry = changelogEntry
    ? buildChangelogEntry(manifest, changelogEntry.releaseNotes, changelogEntry.tagCommit)
    : null;
  const siteRoot = resolveSiteRoot(root);
  const errors = [];
  let pagesChecked = 0;

  for (const rel of PAGES) {
    const contract = PAGE_CONTRACT[rel];
    let html;
    if (contents && Object.prototype.hasOwnProperty.call(contents, rel)) {
      html = contents[rel];
    } else {
      try {
        html = fs.readFileSync(path.join(siteRoot, rel), 'utf8');
      } catch (error) {
        errors.push(`${rel}: missing or unreadable page: ${error.message}`);
        continue;
      }
    }
    pagesChecked += 1;

    let result;
    try {
      result = renderHtml(html, manifest, rel);
    } catch (error) {
      errors.push(`${rel}: ${error.message}`);
      continue;
    }
    errors.push(...result.errors);

    for (const [field, expectedCount] of Object.entries(contract)) {
      const actualCount = result.markerCounts[field] || 0;
      if (actualCount !== expectedCount) {
        errors.push(`${rel}: field="${field}" expected ${expectedCount} marker(s), found ${actualCount}`);
      }
    }
    for (const field of Object.keys(result.markerCounts)) {
      if (!Object.prototype.hasOwnProperty.call(contract, field)) {
        errors.push(`${rel}: unexpected release field marker "${field}"`);
      }
    }
    for (const mismatch of result.mismatches) {
      if (mismatch.kind === 'attribute') {
        errors.push(`${rel}: field="${mismatch.field}" attribute="${mismatch.attr}" expected "${mismatch.expected}", actual "${mismatch.actual}"`);
      } else {
        errors.push(`${rel}: field="${mismatch.field}" expected "${mismatch.expected}", actual "${mismatch.actual}"`);
      }
    }
    for (const mismatch of result.jsonldMismatches) {
      errors.push(`${rel}: ${mismatch.field} expected "${mismatch.expected}", actual "${mismatch.actual}"`);
    }
    if (result.jsonLdConfigured && result.matchedJsonLdNodes === 0) {
      errors.push(`${rel}: no JSON-LD node found for configured current-release synchronization`);
    }
    if (result.changed || result.mismatches.length > 0 || result.jsonldMismatches.length > 0) {
      errors.push(`${rel}: page is out of sync with the manifest (run --apply to render explicitly marked targets)`);
    }

    // Checksum copy button must point at the displayed checksum element.
    for (const marker of result.markers) {
      if (marker.field !== 'sha256-copy') continue;
      const loc = getOpeningTagAt(html, html.indexOf('data-release-field="sha256-copy"'));
      const targetId = loc ? extractAttribute(loc.openingTag, 'data-copy-target') : null;
      if (!targetId) {
        errors.push(`${rel}: sha256-copy button is missing data-copy-target`);
        continue;
      }
      const targetRe = new RegExp(`id="${targetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>([^<]*)<`);
      const targetMatch = targetRe.exec(html);
      if (!targetMatch) {
        errors.push(`${rel}: sha256 copy target id="${targetId}" does not exist`);
        continue;
      }
      const displayed = decodeBasicEntities(targetMatch[1]).trim();
      if (displayed !== manifest.installer.sha256) {
        errors.push(`${rel}: displayed checksum at #${targetId} does not match manifest installer.sha256`);
      }
    }

    // Changelog generation validation (when an entry is supplied).
    if (entry) {
      if (rel === 'changelog/index.html') {
        errors.push(...validateChangelogPage(html, entry));
      } else if (rel === 'index.html') {
        errors.push(...validateHomepageChangelog(html, entry));
      }
    }

    // Historical content preservation checks.
    if (rel === 'documentation/index.html') {
      if (!/"@type"\s*:\s*"TechArticle"/.test(html) || !/"datePublished"\s*:\s*"2026-11-13"/.test(html)) {
        errors.push(`${rel}: historical TechArticle datePublished "2026-11-13" must be preserved`);
      }
    }
    if (rel === 'changelog/index.html') {
      for (const historical of [
        { id: 'v1-2-1', version: 'v1.2.1' },
        { id: 'v1-2-0', version: 'v1.2.0' },
      ]) {
        const start = html.indexOf(`<section id="${historical.id}"`);
        if (start < 0) {
          errors.push(`${rel}: historical section id="${historical.id}" is missing`);
          continue;
        }
        const end = html.indexOf('</section>', start);
        const block = end < 0 ? '' : html.slice(start, end);
        if (!block.includes(`releases/tag/${historical.version}`)) {
          errors.push(`${rel}: historical section "${historical.id}" lost its ${historical.version} release link`);
        }
        if (block.includes('data-release-field=')) {
          errors.push(`${rel}: historical section "${historical.id}" must not be modified by release markers`);
        }
      }
    }
    if (rel === 'index.html' && !html.includes('releases/tag/v1.2.1')) {
      errors.push(`${rel}: previous-release archive reference (v1.2.1) is missing`);
    }
  }

  return { ok: errors.length === 0, errors, pages: pagesChecked };
}

function writeFilesAtomically(root, files) {
  const staged = [];
  const written = [];
  try {
    for (const { rel, content } of files) {
      const filePath = path.join(root, rel);
      const dir = path.dirname(filePath);
      const base = path.basename(filePath);
      const tempPath = path.join(dir, `.${base}.erse-tmp-${process.pid}-${Date.now()}-${staged.length}`);
      fs.writeFileSync(tempPath, content, 'utf8');
      staged.push({ rel, filePath, tempPath });
    }
  } catch (error) {
    for (const item of staged) {
      try { fs.unlinkSync(item.tempPath); } catch (_) { /* best-effort cleanup */ }
    }
    throw error;
  }
  try {
    for (const item of staged) {
      const original = fs.readFileSync(item.filePath);
      fs.renameSync(item.tempPath, item.filePath);
      written.push({ ...item, original });
    }
  } catch (error) {
    // Roll back files already replaced, then remove remaining staging files.
    for (const item of written.reverse()) {
      try { fs.writeFileSync(item.filePath, item.original); } catch (_) { /* best-effort rollback */ }
    }
    for (const item of staged) {
      try { fs.unlinkSync(item.tempPath); } catch (_) { /* best-effort cleanup */ }
    }
    throw error;
  }
}

/**
 * Render all site pages in memory, validate the proposed output, then
 * atomically write only changed files when write=true.
 */
export function renderSite(root, manifest, { write = false, changelogEntry = null } = {}) {
  assertValidManifest(manifest);
  const siteRoot = resolveSiteRoot(root);
  const proposed = {};
  const changedFiles = [];
  const errors = [];
  const entry = changelogEntry
    ? buildChangelogEntry(manifest, changelogEntry.releaseNotes, changelogEntry.tagCommit)
    : null;

  for (const rel of PAGES) {
    const filePath = path.join(siteRoot, rel);
    let html;
    try {
      html = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      errors.push(`${rel}: missing or unreadable page: ${error.message}`);
      continue;
    }
    let result;
    try {
      // Changelog generation runs on the original page content, before release
      // markers are rendered. The demoted previous-release section must keep its
      // own release values instead of inheriting the new release's marker values.
      let source = html;
      if (entry && rel === 'changelog/index.html') source = updateChangelogPage(source, entry);
      else if (entry && rel === 'index.html') source = updateHomepageChangelog(source, entry);
      result = renderHtml(source, manifest, rel);
    } catch (error) {
      errors.push(`${rel}: ${error.message}`);
      continue;
    }
    if (result.errors.length > 0) {
      errors.push(...result.errors);
      continue;
    }
    proposed[rel] = result.output;
    if (result.output !== html) changedFiles.push(rel);
  }

  if (errors.length > 0) {
    throw new ReleaseSyncError(`Refusing to render site:\n - ${errors.join('\n - ')}`, errors);
  }

  // Validate the full proposed output before touching any file.
  const validation = validateSite(siteRoot, manifest, { contents: proposed, changelogEntry });
  if (!validation.ok) {
    throw new ReleaseSyncError(`Rendered output failed validation:\n - ${validation.errors.join('\n - ')}`, validation.errors);
  }

  if (write && changedFiles.length > 0) {
    writeFilesAtomically(siteRoot, changedFiles.map((rel) => ({ rel, content: proposed[rel] })));
  }

  return { changedFiles, pages: PAGES.length, written: write && changedFiles.length > 0 };
}

// ---------------------------------------------------------------------------
// Changelog generation (ERSE)
// ---------------------------------------------------------------------------

function removeReleaseMarkers(text) {
  return String(text)
    .replace(/\sdata-release-field="[^"]*"/g, '')
    .replace(/\sdata-release-template="[^"]*"/g, '');
}

function inlineMarkdownToHtml(text) {
  const escaped = escapeHtml(text);
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

export function parseReleaseNotes(body) {
  const sections = {};
  const h2Order = [];
  let current = null;
  for (const line of String(body || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    const h3 = /^###\s+(.+)$/.exec(trimmed);
    if (h3) {
      current = h3[1].trim();
      sections[current] = [];
      continue;
    }
    const h2 = /^##\s+(.+)$/.exec(trimmed);
    if (h2) {
      const heading = h2[1].trim();
      if (/^ECHO(?:\s+Knowledge)?\s+v\d+/i.test(heading)) {
        current = null;
      } else {
        current = heading;
        sections[current] = [];
        h2Order.push(current);
      }
      continue;
    }
    if (current && /^\s*[-*]\s+/.test(line)) {
      const text = line.replace(/^\s*[-*]\s+/, '').trim();
      if (text) sections[current].push(text);
    }
  }
  const find = (name) => {
    const key = Object.keys(sections).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? sections[key] : [];
  };
  let highlights = find('Highlights');
  if (highlights.length === 0) {
    const skip = /^(?:windows x64 installer|installer|known limitations|checksum|verification notes|compatibility|downloads|notes)\b/i;
    const fallbackKey = h2Order.find((k) => !skip.test(k) && sections[k].length > 0);
    if (fallbackKey) highlights = sections[fallbackKey];
  }
  return {
    highlights,
    installer: find('Windows x64 Installer').length ? find('Windows x64 Installer') : find('Installer'),
    limitations: find('Known Limitations').length ? find('Known Limitations') : find('Known limitations'),
  };
}

export function buildChangelogEntry(manifest, releaseNotes, tagCommit) {
  assertValidManifest(manifest);
  if (typeof tagCommit !== 'string' || !/^[0-9a-f]{40}$/.test(tagCommit)) {
    throw new ReleaseSyncError('Invalid changelog tag commit; expected 40 hex characters.');
  }
  const notes = parseReleaseNotes(releaseNotes);
  if (notes.highlights.length === 0) {
    throw new ReleaseSyncError('Official release notes contain no parseable "### Highlights" bullets; refusing to generate changelog content.');
  }
  const plain = (text) => text.replace(/\*\*/g, '').replace(/`/g, '');
  const highlightsHtml = notes.highlights.map((b) => `            <li>${inlineMarkdownToHtml(b)}</li>`).join('\n');
  const limitationsHtml = notes.limitations.map((b) => `            <li>${inlineMarkdownToHtml(b)}</li>`).join('\n');
  const labels = notes.highlights
    .map((b) => {
      const m = b.match(/^\*\*([^*]+)\*\*/);
      return m ? plain(m[1]).replace(/:$/, '').trim() : '';
    })
    .filter(Boolean);
  const summary = labels.length
    ? `Highlights include ${labels.slice(0, -1).join(', ')}${labels.length > 1 ? ' and ' : ''}${labels[labels.length - 1]}.`
    : `Highlights and details for ${manifest.release.title}.`;
  const homepageBullets = labels.length ? labels : notes.highlights.map((b) => plain(b).slice(0, 80));
  return {
    id: `v${manifest.release.version.replace(/\./g, '-')}`,
    tag: manifest.release.tag,
    version: manifest.release.version,
    title: manifest.release.title,
    publishedAt: manifest.release.publishedAt,
    dateHuman: formatHumanDate(manifest.release.publishedAt),
    datetime: formatIsoDate(manifest.release.publishedAt),
    commit: tagCommit,
    releaseUrl: manifest.release.releaseUrl,
    downloadUrl: manifest.installer.downloadUrl,
    filename: manifest.installer.filename,
    sizeBytes: manifest.installer.sizeBytes,
    sha256: manifest.installer.sha256,
    highlights: notes.highlights,
    limitations: notes.limitations,
    highlightsHtml,
    limitationsHtml,
    summary,
    homepageBullets,
  };
}

function findLatestChangelogSection(html) {
  const marker = '<!-- Release ';
  const latestMarker = ' (Latest) -->';
  let start = html.indexOf(marker);
  while (start !== -1) {
    const endMarker = html.indexOf(latestMarker, start);
    if (endMarker !== -1) {
      const commentEnd = endMarker + latestMarker.length;
      const sectionStart = html.indexOf('<section', commentEnd);
      const sectionEnd = html.indexOf('</section>', sectionStart);
      if (sectionStart !== -1 && sectionEnd !== -1) {
        return {
          commentStart: start,
          commentEnd,
          sectionStart,
          sectionEnd: sectionEnd + '</section>'.length,
          comment: html.slice(start, commentEnd),
          section: html.slice(sectionStart, sectionEnd + '</section>'.length),
        };
      }
    }
    start = html.indexOf(marker, start + 1);
  }
  return null;
}

function findSectionById(html, id) {
  const start = html.indexOf(`<section id="${id}"`);
  if (start === -1) return null;
  const end = html.indexOf('</section>', start);
  if (end === -1) return null;
  return { start, end: end + '</section>'.length, section: html.slice(start, end + '</section>'.length) };
}

function buildChangelogSection(entry) {
  const limitationsBlock = entry.limitationsHtml
    ? `          <h3>Known Limitations</h3>\n          <ul>\n${entry.limitationsHtml}\n          </ul>\n`
    : '';
  return `        <section id="${entry.id}" class="changelog-item glass-elevated" style="margin-bottom: 2rem;">
          <div class="changelog-header">
            <span class="changelog-version">
              <span data-release-field="version" data-release-template="{tag} — {title}">${entry.tag} — ${escapeHtml(entry.title)}</span>
              <span class="brand-badge">Latest Release</span>
            </span>
            <span class="changelog-date"><time data-release-field="release-date" datetime="${entry.datetime}">${entry.dateHuman}</time> · Commit ${entry.commit}</span>
          </div>
          <p>${escapeHtml(entry.summary)}</p>
          <ul>
${entry.highlightsHtml}
          </ul>
${limitationsBlock}          <p style="margin-bottom: 0;">
            <strong>Installer:</strong> <code data-release-field="installer-filename">${entry.filename}</code> (<span data-release-field="installer-size">${formatBytes(entry.sizeBytes)}</span>) ·
            <a href="${entry.downloadUrl}" data-release-field="installer-download">Download Installer</a> ·
            <a href="${entry.releaseUrl}" target="_blank" rel="noopener noreferrer" data-release-field="release-url"><span data-release-field="version" data-release-template="GitHub Release {tag} →">GitHub Release ${entry.tag} →</span></a>
          </p>
        </section>`;
}

function lineStartAt(html, index) {
  return html.lastIndexOf('\n', index - 1) + 1;
}

function lineEndAt(html, index) {
  const end = html.indexOf('\n', index);
  return end === -1 ? html.length : end;
}

export function updateChangelogPage(html, entry) {
  if (!entry || !entry.id) throw new ReleaseSyncError('Invalid changelog entry');
  const newSection = buildChangelogSection(entry);
  let output = html;
  const candidateExisting = findSectionById(output, entry.id);
  if (candidateExisting) {
    const blockStart = lineStartAt(output, candidateExisting.start);
    const blockEnd = lineEndAt(output, candidateExisting.end - 1);
    output = output.slice(0, blockStart) + newSection + output.slice(blockEnd);
  } else {
    const latest = findLatestChangelogSection(output);
    if (latest) {
      const oldId = latest.section.match(/id="(v[\d-]+)"/)?.[1];
      const staticOldSection = removeReleaseMarkers(latest.section)
        .replace(/<span class="brand-badge">Latest Release<\/span>/, '<span class="brand-badge">Previous</span>');
      const staticOldComment = latest.comment.replace(/\(Latest\)/, '(Previous)');
      output = output.slice(0, latest.commentStart)
        + `<!-- Release ${entry.tag} (Latest) -->\n${newSection}\n\n        ${staticOldComment}\n        ${staticOldSection}`
        + output.slice(latest.sectionEnd);
      if (oldId) {
        const oldTocRe = new RegExp(`<li><a href="#${oldId}">[^<]*\\(Latest\\)</a></li>`);
        const oldToc = output.match(oldTocRe)?.[0];
        if (oldToc) {
          const oldLabel = oldId.replace(/^v/, 'v').replace(/-/g, '.');
          output = output.replace(oldTocRe, `<li><a href="#${entry.id}">${entry.tag} (Latest)</a></li>\n          <li><a href="#${oldId}">${oldLabel} (Previous)</a></li>`);
        }
      }
    } else {
      const idx = output.indexOf('<section id="');
      if (idx >= 0) {
        output = output.slice(0, idx) + `<!-- Release ${entry.tag} (Latest) -->\n${newSection}\n\n        ` + output.slice(idx);
      }
    }
  }
  return output;
}

function buildHomepageChangelogItem(entry) {
  const bullets = entry.homepageBullets.map((b) => `              <li>${escapeHtml(b)}</li>`).join('\n');
  return `          <div class="changelog-item glass-surface reveal">
            <div class="changelog-header">
              <span class="changelog-version">
                <span data-release-field="version" data-release-template="{tag} — {title}">${entry.tag} — ${escapeHtml(entry.title)}</span>
                <span class="brand-badge">Latest</span>
              </span>
              <span class="changelog-date"><time data-release-field="release-date" datetime="${entry.datetime}">${entry.dateHuman}</time> · Commit ${entry.commit}</span>
            </div>
            <ul class="changelog-items">
${bullets}
            </ul>
          </div>`;
}

function findHomepageFirstItem(html, start) {
  const itemStart = html.indexOf('<div class="changelog-item', start);
  if (itemStart === -1) return null;
  const nextItemStart = html.indexOf('<div class="changelog-item', itemStart + 1);
  let firstItemEnd;
  if (nextItemStart !== -1) {
    firstItemEnd = html.lastIndexOf('</div>', nextItemStart);
    if (firstItemEnd < itemStart) return null;
    firstItemEnd += '</div>'.length;
  } else {
    const end = html.indexOf('</div>\n\n        </div>', itemStart);
    if (end === -1) return null;
    firstItemEnd = end + '</div>'.length;
  }
  return { start: itemStart, end: firstItemEnd, text: html.slice(itemStart, firstItemEnd) };
}

export function updateHomepageChangelog(html, entry) {
  if (!entry || !entry.id) throw new ReleaseSyncError('Invalid changelog entry');
  const newItem = buildHomepageChangelogItem(entry);
  const marker = '<div id="changelog" class="changelog-list">';
  const idx = html.indexOf(marker);
  if (idx === -1) return html;
  const start = idx + marker.length;
  const firstItem = findHomepageFirstItem(html, start);
  if (!firstItem) return html;
  const normalizedExisting = removeReleaseMarkers(firstItem.text);
  const normalizedNew = removeReleaseMarkers(newItem);
  if (firstItem.text.includes(entry.commit) && normalizedExisting === normalizedNew) return html;
  if (firstItem.text.includes(entry.commit)) {
    const blockStart = lineStartAt(html, firstItem.start);
    const blockEnd = lineEndAt(html, firstItem.end - 1);
    return html.slice(0, blockStart) + newItem + html.slice(blockEnd);
  }
  const staticFirst = removeReleaseMarkers(firstItem.text)
    .replace(/<span class="brand-badge">Latest<\/span>/, '<span class="brand-badge">Previous</span>');
  const lineStart = lineStartAt(html, firstItem.start);
  const indent = html.slice(lineStart, firstItem.start);
  return html.slice(0, lineStart) + newItem + '\n\n' + indent + staticFirst + html.slice(firstItem.end);
}

export function validateChangelogPage(html, entry) {
  const errors = [];
  const sectionStart = html.indexOf(`<section id="${entry.id}"`);
  if (sectionStart < 0) {
    errors.push(`changelog/index.html: latest changelog section id="${entry.id}" is missing`);
    return errors;
  }
  const sectionEnd = html.indexOf('</section>', sectionStart);
  const section = sectionEnd < 0 ? '' : html.slice(sectionStart, sectionEnd + '</section>'.length);
  if (!section.includes(entry.tag) || !section.includes(entry.commit)) {
    errors.push(`changelog/index.html: latest changelog entry does not contain ${entry.tag} or commit ${entry.commit}`);
  }
  // Ensure at least one other section with a different commit (history preserved, no silent reuse).
  const otherCommits = [...html.matchAll(/<section id="v[\d-]+"[\s\S]*?<\/section>/g)]
    .map((m) => m[0])
    .filter((s) => !s.includes(`<section id="${entry.id}"`))
    .map((s) => (s.match(/Commit ([0-9a-f]{7,40})/)?.[1] || ''))
    .filter(Boolean);
  if (entry.id !== 'v1-3-0' && !otherCommits.includes('71de783')) {
    errors.push('changelog/index.html: previous release (v1.3.0) history was not preserved');
  }
  if (otherCommits.includes(entry.commit)) {
    errors.push('changelog/index.html: latest changelog entry silently reused a previous release commit');
  }
  if (entry.id !== 'v1-3-0' && section.includes('71de783')) {
    errors.push('changelog/index.html: latest changelog entry still contains previous-release (v1.3.0) content');
  }
  const tocLatest = `<li><a href="#${entry.id}">${entry.tag} (Latest)</a></li>`;
  if (!html.includes(tocLatest)) {
    errors.push(`changelog/index.html: TOC is missing "${tocLatest}"`);
  }
  return errors;
}

export function validateHomepageChangelog(html, entry) {
  const errors = [];
  const marker = '<div id="changelog" class="changelog-list">';
  const idx = html.indexOf(marker);
  if (idx === -1) return errors;
  const firstItem = findHomepageFirstItem(html, idx + marker.length);
  if (!firstItem) {
    errors.push('index.html: changelog list is empty');
    return errors;
  }
  if (!firstItem.text.includes(entry.tag) || !firstItem.text.includes(entry.commit)) {
    errors.push(`index.html: latest changelog item does not contain ${entry.tag} or commit ${entry.commit}`);
  }
  const otherItems = html.slice(firstItem.end);
  if (entry.id !== 'v1-3-0' && !otherItems.includes('71de783')) {
    errors.push('index.html: previous release changelog item was not preserved');
  }
  if (entry.id !== 'v1-3-0' && firstItem.text.includes('71de783')) {
    errors.push('index.html: latest changelog item still contains previous-release (v1.3.0) content');
  }
  return errors;
}

export function getRepoRoot() {
  return REPO_ROOT;
}
