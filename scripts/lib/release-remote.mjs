/**
 * ERSE — read-only GitHub release discovery and installer integrity verification.
 *
 * Uses only Node.js built-ins and the official GitHub REST API. Never uploads
 * installers, never stores credentials, and never trusts event payloads or
 * remote-provided URLs for installer downloads.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXPECTED_ARCHITECTURE,
  EXPECTED_REPOSITORY,
  MAX_INSTALLER_BYTES,
  PRODUCT_NAME,
  ReleaseSyncError,
  SCHEMA_VERSION,
  CHANNEL,
  assertValidManifest,
  compareVersions,
  expectedInstallerFilename,
  getRepoRoot,
  isValidIsoTimestamp,
  parseStableTag,
} from './release-core.mjs';

export const API_BASE = 'https://api.github.com';
export const RELEASES_API_URL = `${API_BASE}/repos/${EXPECTED_REPOSITORY}/releases`;
export const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const USER_AGENT = 'echo-release-sync-engine/1.0';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_REDIRECTS = 5;
const API_ACCEPT = 'application/vnd.github+json';
const API_VERSION = '2022-11-28';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Read optional GitHub auth from the environment without exposing its value. */
export function getGitHubToken(env = process.env) {
  const raw = env.GITHUB_TOKEN || env.GITHUB_API_TOKEN;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.trim() === '' || /[\r\n]/.test(raw)) {
    throw new ReleaseSyncError('GitHub token environment variable is invalid (empty or contains line breaks).');
  }
  return raw.trim();
}

function apiHeaders(token) {
  const headers = {
    Accept: API_ACCEPT,
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': USER_AGENT,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function rateLimitMessage(response) {
  const remaining = response.headers.get('x-ratelimit-remaining');
  const reset = response.headers.get('x-ratelimit-reset');
  const retryAfter = response.headers.get('retry-after');
  if (remaining === '0') {
    const resetTime = reset && /^\d+$/.test(reset) ? new Date(Number(reset) * 1000).toISOString() : 'unknown';
    return `GitHub API rate limit exceeded (resets at ${resetTime})`;
  }
  if (retryAfter && /^\d+$/.test(retryAfter)) {
    return `GitHub API rate limited (retry after ${retryAfter}s)`;
  }
  return null;
}

async function apiGetJson(url, { token, fetchImpl, timeoutMs, pathPrefix = `/repos/${EXPECTED_REPOSITORY}/releases` }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ReleaseSyncError('Invalid GitHub API URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.github.com' || parsed.port !== ''
    || parsed.username !== '' || parsed.password !== '') {
    throw new ReleaseSyncError('Refusing non-official GitHub API URL.');
  }
  if (!parsed.pathname.startsWith(pathPrefix)) {
    throw new ReleaseSyncError('Refusing GitHub API URL outside the expected repository.');
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  // One try/finally for the whole request so the timer is always cleared,
  // including when fetch itself rejects. The timer stays armed while the
  // response body is read, so body-read aborts still report a timeout.
  try {
    let response;
    try {
      response = await fetchImpl(parsed.href, {
        method: 'GET',
        headers: apiHeaders(token),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        if (timedOut) throw new ReleaseSyncError(`GitHub API request timed out after ${timeoutMs} ms.`);
        throw new ReleaseSyncError(`GitHub API request failed: ${error?.message || 'network error'}`);
      }
      throw new ReleaseSyncError(`GitHub API request failed: ${error?.message || 'network error'}`);
    }

    if (response.status >= 300 && response.status < 400) {
      throw new ReleaseSyncError(`GitHub API returned unexpected redirect HTTP ${response.status}.`);
    }
    if (response.status === 401) {
      throw new ReleaseSyncError('GitHub API authentication failed (HTTP 401). Check GITHUB_TOKEN / GITHUB_API_TOKEN.');
    }
    if (response.status === 403 || response.status === 429) {
      const limit = rateLimitMessage(response);
      if (limit) throw new ReleaseSyncError(`${limit}.`);
      throw new ReleaseSyncError(`GitHub API request was refused (HTTP ${response.status}).`);
    }
    if (response.status === 404) {
      throw new ReleaseSyncError(`GitHub repository or releases not found (HTTP 404) for ${EXPECTED_REPOSITORY}.`);
    }
    if (response.status !== 200) {
      throw new ReleaseSyncError(`GitHub API returned HTTP ${response.status}.`);
    }
    let text;
    try {
      text = await response.text();
    } catch (error) {
      if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new ReleaseSyncError(`GitHub API request timed out after ${timeoutMs} ms.`);
      }
      throw new ReleaseSyncError(`Failed to read GitHub API response: ${error?.message || 'stream error'}`);
    }
    try {
      return { data: JSON.parse(text), headers: response.headers };
    } catch (error) {
      throw new ReleaseSyncError(`GitHub API returned invalid JSON: ${error.message}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim());
    if (match) return match[1];
  }
  return null;
}

function validateNextLink(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    throw new ReleaseSyncError('GitHub API pagination link is invalid.');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.github.com' || url.port !== ''
    || url.username !== '' || url.password !== ''
    || url.pathname !== `/repos/${EXPECTED_REPOSITORY}/releases`) {
    throw new ReleaseSyncError('GitHub API pagination link points outside the expected repository.');
  }
  const allowedParams = new Set(['per_page', 'page']);
  for (const key of url.searchParams.keys()) {
    if (!allowedParams.has(key)) {
      throw new ReleaseSyncError(`GitHub API pagination link contains unexpected parameter "${key}".`);
    }
  }
  return url.href;
}

/**
 * Enumerate every release through complete pagination and select the highest
 * published, non-draft, non-prerelease stable semantic version deterministically.
 */
export async function discoverLatestStableRelease({
  token = null,
  fetchImpl = globalThis.fetch,
  apiTimeoutMs = 20000,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new ReleaseSyncError('No fetch implementation available.');
  const all = [];
  const seenIds = new Set();
  const seenTags = new Set();
  const visitedUrls = new Set();
  let nextUrl = `${RELEASES_API_URL}?per_page=${PAGE_SIZE}&page=1`;
  let pagesScanned = 0;

  while (nextUrl) {
    if (visitedUrls.has(nextUrl)) {
      throw new ReleaseSyncError('GitHub API pagination loop detected.');
    }
    visitedUrls.add(nextUrl);
    pagesScanned += 1;
    if (pagesScanned > MAX_PAGES) {
      throw new ReleaseSyncError(`Release discovery exceeded the ${MAX_PAGES}-page safety limit; pagination may be incomplete.`);
    }
    const { data, headers } = await apiGetJson(nextUrl, { token, fetchImpl, timeoutMs: apiTimeoutMs });
    if (!Array.isArray(data)) {
      throw new ReleaseSyncError('GitHub releases response must be a JSON array.');
    }

    for (const release of data) {
      if (!isPlainObject(release) || !isPositiveInteger(release.id)
        || typeof release.tag_name !== 'string' || release.tag_name === ''
        || typeof release.draft !== 'boolean' || typeof release.prerelease !== 'boolean') {
        throw new ReleaseSyncError('GitHub releases response contains an incomplete or malformed release entry.');
      }
      if (seenIds.has(release.id)) {
        throw new ReleaseSyncError(`Duplicate release id ${release.id} encountered during pagination.`);
      }
      if (seenTags.has(release.tag_name)) {
        throw new ReleaseSyncError(`Duplicate release tag "${release.tag_name}" encountered during pagination.`);
      }
      seenIds.add(release.id);
      seenTags.add(release.tag_name);
      all.push(release);
    }

    const nextLink = parseNextLink(headers.get('link'));
    if (nextLink) {
      nextUrl = validateNextLink(nextLink);
    } else if (data.length === PAGE_SIZE) {
      throw new ReleaseSyncError('Release discovery pagination appears incomplete (full page without a next link).');
    } else {
      nextUrl = null;
    }
  }

  const stable = [];
  const seenVersions = new Set();
  for (const release of all) {
    if (release.draft || release.prerelease) continue;
    const parsed = parseStableTag(release.tag_name);
    if (!parsed) {
      throw new ReleaseSyncError(`Invalid stable release tag ${JSON.stringify(release.tag_name)} (release id ${release.id}).`);
    }
    if (seenVersions.has(parsed.version)) {
      throw new ReleaseSyncError(`Duplicate stable version ${parsed.version} across published releases.`);
    }
    seenVersions.add(parsed.version);
    stable.push({ release, parsed });
  }
  if (stable.length === 0) {
    throw new ReleaseSyncError('No published stable releases were found.');
  }
  stable.sort((a, b) => compareVersions(b.parsed.version, a.parsed.version));
  const latest = stable[0];

  return {
    latestRelease: latest.release,
    latestParsed: latest.parsed,
    stableCount: stable.length,
    releasesScanned: all.length,
    pagesScanned,
  };
}

/** Derive the human-readable release title from the GitHub release name. */
export function parseReleaseTitle(release) {
  if (!isPlainObject(release) || typeof release.name !== 'string' || release.name.trim() === '') {
    throw new ReleaseSyncError('Release name is missing; cannot derive a release title.');
  }
  const name = release.name.trim();
  const tag = release.tag_name;
  const parsed = parseStableTag(tag);
  const candidates = [String(tag)];
  if (parsed && `v${parsed.version}` !== tag) candidates.push(`v${parsed.version}`);
  const escapedPattern = candidates.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const match = new RegExp(`^(?:ECHO(?:\\s+Knowledge)?\\s+)?(?:${escapedPattern})\\s+[—–-]\\s+(.+)$`).exec(name);
  if (!match) {
    throw new ReleaseSyncError(`Cannot derive a release title from GitHub release name ${JSON.stringify(name)}.`);
  }
  const title = match[1].trim();
  if (title === '' || title.length > 120 || /[\u0000-\u001f\u007f<>]/.test(title)) {
    throw new ReleaseSyncError('Derived release title is invalid or contains unsupported characters.');
  }
  return title;
}

/**
 * Validate the latest stable release and select exactly one official installer
 * asset. URLs are constructed from canonical constants rather than trusted
 * response fields; response URLs are only checked for consistency.
 */
export function validateReleaseForCandidate(release) {
  if (!isPlainObject(release)) throw new ReleaseSyncError('Release entry must be an object.');
  if (release.draft !== false || release.prerelease !== false) {
    throw new ReleaseSyncError('Candidate release must be published and neither draft nor prerelease.');
  }
  if (!isPositiveInteger(release.id)) throw new ReleaseSyncError('Release id must be a positive integer.');
  if (typeof release.tag_name !== 'string') throw new ReleaseSyncError('Release tag is missing.');
  const parsed = parseStableTag(release.tag_name);
  if (!parsed) throw new ReleaseSyncError(`Release tag ${JSON.stringify(release.tag_name)} is not a stable semantic version.`);
  const tag = parsed.tag;
  const version = parsed.version;

  if (!isValidIsoTimestamp(release.published_at)) {
    throw new ReleaseSyncError(`Release published_at is missing or invalid: ${JSON.stringify(release.published_at)}`);
  }
  const expectedReleaseUrl = `https://github.com/${EXPECTED_REPOSITORY}/releases/tag/${tag}`;
  if (release.html_url !== undefined && release.html_url !== expectedReleaseUrl) {
    throw new ReleaseSyncError(`Release html_url ${JSON.stringify(release.html_url)} does not match the expected official URL.`);
  }
  if (release.repository_url !== undefined && release.repository_url !== `${API_BASE}/repos/${EXPECTED_REPOSITORY}`) {
    throw new ReleaseSyncError('Release repository_url does not match the expected repository.');
  }
  if (release.url !== undefined && release.url !== `${API_BASE}/repos/${EXPECTED_REPOSITORY}/releases/${release.id}`) {
    throw new ReleaseSyncError('Release API URL does not match the expected repository.');
  }
  const title = parseReleaseTitle({ ...release, tag_name: tag });
  const filename = expectedInstallerFilename(version);
  const canonicalDownloadUrl = `https://github.com/${EXPECTED_REPOSITORY}/releases/download/${tag}/${filename}`;

  if (!Array.isArray(release.assets)) {
    throw new ReleaseSyncError('Release assets list is missing.');
  }
  const matches = release.assets.filter((asset) => isPlainObject(asset) && asset.name === filename);
  if (matches.length === 0) {
    throw new ReleaseSyncError(`Official installer asset "${filename}" was not found in release ${tag}.`);
  }
  if (matches.length > 1) {
    throw new ReleaseSyncError(`Multiple official installer assets named "${filename}" were found in release ${tag}.`);
  }
  const asset = matches[0];
  if (!isPositiveInteger(asset.id)) throw new ReleaseSyncError('Installer asset id is missing or invalid.');
  if (asset.state !== 'uploaded') {
    throw new ReleaseSyncError(`Installer asset is not in the uploaded state (state: ${JSON.stringify(asset.state)}).`);
  }
  if (!isPositiveInteger(asset.size) || asset.size > MAX_INSTALLER_BYTES) {
    throw new ReleaseSyncError(`Installer asset size is missing or exceeds the safety limit: ${JSON.stringify(asset.size)}`);
  }
  if (asset.browser_download_url !== undefined && asset.browser_download_url !== canonicalDownloadUrl) {
    throw new ReleaseSyncError('Installer browser_download_url does not match the canonical official download URL.');
  }
  if (asset.url !== undefined && asset.url !== `${API_BASE}/repos/${EXPECTED_REPOSITORY}/releases/assets/${asset.id}`) {
    throw new ReleaseSyncError('Installer asset API URL does not match the expected repository.');
  }
  let digest = null;
  if (asset.digest !== undefined && asset.digest !== null && asset.digest !== '') {
    if (typeof asset.digest !== 'string' || !/^sha256:[0-9a-fA-F]{64}$/.test(asset.digest)) {
      throw new ReleaseSyncError('Installer asset digest is malformed; expected "sha256:<64 hex>".');
    }
    digest = asset.digest.slice('sha256:'.length).toUpperCase();
  }

  return {
    tag,
    version,
    title,
    filename,
    expectedSize: asset.size,
    expectedDigest: digest,
    asset,
    release,
    canonicalDownloadUrl,
  };
}

function validateDownloadUrl(url) {
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== ''
    || !ALLOWED_DOWNLOAD_HOSTS.has(url.hostname)) {
    throw new ReleaseSyncError(`Refusing installer download/redirect to untrusted host or scheme: ${url.origin}`);
  }
}

/**
 * Download the official installer into a fresh temporary directory outside the
 * repository, stream-hash SHA-256, verify actual bytes/size and the official
 * GitHub digest when provided, then remove all temporary files.
 */
export async function downloadAndVerifyInstaller({
  tag,
  version,
  filename,
  expectedSize,
  expectedDigest = null,
  downloadUrl,
  fetchImpl = globalThis.fetch,
  downloadTimeoutMs = 180000,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new ReleaseSyncError('No fetch implementation available.');
  if (typeof tag !== 'string' || !parseStableTag(tag)) throw new ReleaseSyncError('Invalid release tag for download.');
  if (typeof version !== 'string' || filename !== expectedInstallerFilename(version)) {
    throw new ReleaseSyncError('Invalid installer filename for version.');
  }
  if (!isPositiveInteger(expectedSize) || expectedSize > MAX_INSTALLER_BYTES) {
    throw new ReleaseSyncError('Invalid expected installer size.');
  }
  const canonical = `https://github.com/${EXPECTED_REPOSITORY}/releases/download/${tag}/${filename}`;
  if (downloadUrl !== undefined && downloadUrl !== canonical) {
    throw new ReleaseSyncError('Refusing installer download URL that is not the canonical official URL.');
  }
  const initialUrl = new URL(canonical);
  validateDownloadUrl(initialUrl);

  const repoRoot = getRepoRoot();
  const tempBase = path.resolve(os.tmpdir());
  if (isInside(repoRoot, tempBase)) {
    throw new ReleaseSyncError('System temporary directory is inside the repository; refusing to download installer.');
  }
  const tempDir = fs.mkdtempSync(path.join(tempBase, 'erse-installer-'));
  if (isInside(repoRoot, path.resolve(tempDir))) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw new ReleaseSyncError('Temporary download directory resolved inside the repository; refusing to continue.');
  }
  const targetPath = path.join(tempDir, filename);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, downloadTimeoutMs);

  try {
    let current = initialUrl;
    let finalResponse = null;
    for (let redirects = 0; ; redirects += 1) {
      let response;
      try {
        response = await fetchImpl(current.href, {
          method: 'GET',
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' },
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new ReleaseSyncError(`Installer download timed out after ${downloadTimeoutMs} ms.`);
        }
        throw new ReleaseSyncError(`Installer download failed: ${error?.message || 'network error'}`);
      }

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        try { await response.body?.cancel?.(); } catch (_) { /* ignore */ }
        if (redirects >= MAX_REDIRECTS) {
          throw new ReleaseSyncError(`Installer download exceeded ${MAX_REDIRECTS} redirects.`);
        }
        const location = response.headers.get('location');
        if (!location) throw new ReleaseSyncError('Installer redirect is missing a Location header.');
        let next;
        try {
          next = new URL(location, current);
        } catch {
          throw new ReleaseSyncError('Installer redirect Location is invalid.');
        }
        validateDownloadUrl(next);
        current = next;
        continue;
      }
      if (response.status !== 200) {
        try { await response.body?.cancel?.(); } catch (_) { /* ignore */ }
        if (response.status === 403 || response.status === 429) {
          const limit = rateLimitMessage(response);
          if (limit) throw new ReleaseSyncError(`${limit}.`);
        }
        throw new ReleaseSyncError(`Installer download failed with HTTP ${response.status}.`);
      }
      finalResponse = response;
      break;
    }

    const contentLength = finalResponse.headers.get('content-length');
    if (contentLength !== null && contentLength !== undefined) {
      if (!/^\d+$/.test(contentLength.trim())) {
        throw new ReleaseSyncError('Installer response Content-Length header is invalid.');
      }
      if (Number(contentLength) !== expectedSize) {
        throw new ReleaseSyncError(`Installer Content-Length ${contentLength} does not match expected size ${expectedSize}.`);
      }
    }
    if (!finalResponse.body) {
      throw new ReleaseSyncError('Installer response body is empty.');
    }

    const hash = crypto.createHash('sha256');
    let total = 0;
    const fd = fs.openSync(targetPath, 'wx');
    try {
      try {
        for await (const chunk of finalResponse.body) {
          const buffer = Buffer.from(chunk);
          total += buffer.length;
          if (total > expectedSize || total > MAX_INSTALLER_BYTES) {
            try { await finalResponse.body.cancel?.(); } catch (_) { /* ignore */ }
            throw new ReleaseSyncError(`Installer download exceeded expected size (${expectedSize} bytes).`);
          }
          hash.update(buffer);
          fs.writeSync(fd, buffer);
        }
      } catch (error) {
        if (error instanceof ReleaseSyncError) throw error;
        if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new ReleaseSyncError(`Installer download timed out after ${downloadTimeoutMs} ms.`);
        }
        throw new ReleaseSyncError(`Installer download stream failed: ${error?.message || 'stream error'}`);
      }
    } finally {
      fs.closeSync(fd);
    }

    if (total !== expectedSize) {
      throw new ReleaseSyncError(`Downloaded installer size ${total} bytes does not match expected size ${expectedSize} bytes.`);
    }
    const stat = fs.statSync(targetPath);
    if (stat.size !== total) {
      throw new ReleaseSyncError(`Temporary installer file size ${stat.size} does not match streamed bytes ${total}.`);
    }
    const computed = hash.digest('hex').toUpperCase();
    if (expectedDigest !== null && expectedDigest !== undefined) {
      if (typeof expectedDigest !== 'string' || !/^[0-9A-F]{64}$/.test(expectedDigest.toUpperCase())) {
        throw new ReleaseSyncError('Expected installer digest is malformed.');
      }
      if (computed !== expectedDigest.toUpperCase()) {
        throw new ReleaseSyncError(`Installer SHA-256 mismatch: downloaded ${computed}, official GitHub digest is ${expectedDigest.toUpperCase()}.`);
      }
    }
    return {
      bytes: total,
      sha256: computed,
      digestChecked: expectedDigest !== null && expectedDigest !== undefined,
      downloadUrl: canonical,
      tempCleaned: true,
    };
  } finally {
    clearTimeout(timer);
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch (_) {
      // If cleanup fails the directory remains outside the repository; the
      // install verification result must still never leave the repo dirty.
    }
  }
}

export function buildCandidateManifest(validated, verification) {
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    product: PRODUCT_NAME,
    channel: CHANNEL,
    source: { repository: EXPECTED_REPOSITORY },
    release: {
      id: validated.release.id,
      tag: validated.tag,
      version: validated.version,
      title: validated.title,
      publishedAt: validated.release.published_at,
      releaseUrl: `https://github.com/${EXPECTED_REPOSITORY}/releases/tag/${validated.tag}`,
      releaseNotesUrl: `https://github.com/${EXPECTED_REPOSITORY}/releases/tag/${validated.tag}`,
    },
    installer: {
      assetId: validated.asset.id,
      filename: validated.filename,
      architecture: EXPECTED_ARCHITECTURE,
      sizeBytes: verification.bytes,
      sha256: verification.sha256,
      downloadUrl: validationDownloadUrl(validated.tag, validated.filename),
    },
  };
  return assertValidManifest(manifest);
}

function validationDownloadUrl(tag, filename) {
  return `https://github.com/${EXPECTED_REPOSITORY}/releases/download/${tag}/${filename}`;
}

/**
 * Resolve the commit SHA pointed to by a release tag, following annotated tags.
 */
export async function resolveTagCommit({ tag, token = null, fetchImpl = globalThis.fetch, apiTimeoutMs = 20000 } = {}) {
  if (typeof tag !== 'string' || !tag) throw new ReleaseSyncError('Invalid release tag for tag commit resolution.');
  if (typeof fetchImpl !== 'function') throw new ReleaseSyncError('No fetch implementation available.');
  const refUrl = `${API_BASE}/repos/${EXPECTED_REPOSITORY}/git/ref/tags/${encodeURIComponent(tag)}`;
  const refResult = await apiGetJson(refUrl, { token, fetchImpl, timeoutMs: apiTimeoutMs, pathPrefix: `/repos/${EXPECTED_REPOSITORY}/git` });
  const refData = refResult.data;
  let objectSha = refData?.object?.sha;
  let objectType = refData?.object?.type;
  if (objectType === 'tag') {
    const tagResult = await apiGetJson(`${API_BASE}/repos/${EXPECTED_REPOSITORY}/git/tags/${encodeURIComponent(objectSha)}`, {
      token, fetchImpl, timeoutMs: apiTimeoutMs, pathPrefix: `/repos/${EXPECTED_REPOSITORY}/git`,
    });
    objectSha = tagResult.data?.object?.sha;
    objectType = tagResult.data?.object?.type;
  }
  if (objectType !== 'commit' || !/^[0-9a-f]{40}$/.test(String(objectSha || ''))) {
    throw new ReleaseSyncError(`Release tag ${JSON.stringify(tag)} does not resolve to a commit.`);
  }
  return objectSha;
}

/** Discover, validate, download, and verify the latest stable release. */
export async function discoverAndVerifyCandidate({
  token = null,
  fetchImpl = globalThis.fetch,
  apiTimeoutMs = 20000,
  downloadTimeoutMs = 180000,
} = {}) {
  const discovery = await discoverLatestStableRelease({ token, fetchImpl, apiTimeoutMs });
  const validated = validateReleaseForCandidate(discovery.latestRelease);
  const tagCommit = await resolveTagCommit({ tag: validated.tag, token, fetchImpl, apiTimeoutMs });
  const verification = await downloadAndVerifyInstaller({
    tag: validated.tag,
    version: validated.version,
    filename: validated.filename,
    expectedSize: validated.expectedSize,
    expectedDigest: validated.expectedDigest,
    downloadUrl: validated.canonicalDownloadUrl,
    fetchImpl,
    downloadTimeoutMs,
  });
  const candidate = buildCandidateManifest(validated, verification);
  return {
    candidate,
    verification,
    releaseNotes: typeof validated.release?.body === 'string' ? validated.release.body : '',
    tagCommit,
    discovery: {
      pagesScanned: discovery.pagesScanned,
      releasesScanned: discovery.releasesScanned,
      stableCount: discovery.stableCount,
      latestTag: validated.tag,
    },
  };
}

/** Deterministic structured comparison between two manifests. */
export function compareManifests(local, remote) {
  const differences = [];
  const walk = (left, right, prefix) => {
    if (isPlainObject(left) && isPlainObject(right)) {
      const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const key of keys) {
        walk(left[key], right[key], prefix ? `${prefix}.${key}` : key);
      }
      return;
    }
    if (left !== right) {
      differences.push({
        path: prefix || '(root)',
        local: left === undefined ? '(missing)' : left,
        remote: right === undefined ? '(missing)' : right,
      });
    }
  };
  walk(local, remote, '');
  return { equal: differences.length === 0, differences };
}
