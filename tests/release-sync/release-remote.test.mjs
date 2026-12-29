import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_INSTALLER_BYTES,
  validateManifest,
} from '../../scripts/lib/release-core.mjs';
import {
  ALLOWED_DOWNLOAD_HOSTS,
  API_BASE,
  RELEASES_API_URL,
  buildCandidateManifest,
  compareManifests,
  discoverAndVerifyCandidate,
  discoverLatestStableRelease,
  downloadAndVerifyInstaller,
  getGitHubToken,
  parseReleaseTitle,
  validateReleaseForCandidate,
} from '../../scripts/lib/release-remote.mjs';
import { CANDIDATE_V140, CANDIDATE_V150, TAG_COMMIT_V140, readBaseline } from './helpers.mjs';

const TAG = 'v1.4.0';
const VERSION = '1.4.0';
const FILE = 'ECHO.Knowledge_1.4.0_x64-setup.exe';
const CANONICAL_DOWNLOAD = `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/${TAG}/${FILE}`;
const CANONICAL_ASSET_DIGEST = `sha256:${CANDIDATE_V140.installer.sha256.toLowerCase()}`;
const RELEASE_URL = `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/${TAG}`;

function makeAsset(overrides = {}) {
  return {
    id: 812845006,
    name: FILE,
    size: 4076148,
    state: 'uploaded',
    content_type: 'application/x-msdownload',
    browser_download_url: CANONICAL_DOWNLOAD,
    url: 'https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases/assets/812845006',
    digest: CANONICAL_ASSET_DIGEST,
    ...overrides,
  };
}

function makeRelease(overrides = {}) {
  const tag = overrides.tag_name ?? TAG;
  const release = {
    id: 463425207,
    tag_name: tag,
    name: `ECHO Knowledge ${tag} — DOCX Support`,
    draft: false,
    prerelease: false,
    published_at: '2026-11-30T13:40:36Z',
    html_url: `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/${tag}`,
    url: 'https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases/463425207',
    repository_url: 'https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge',
    assets: [makeAsset()],
    ...overrides,
  };
  return release;
}

function makeSimpleReleases(count, offset = 0, startId = 1000) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const index = offset + i;
    const tag = `v1.0.${index}`;
    list.push(makeRelease({
      id: startId + index,
      tag_name: tag,
      name: `ECHO Knowledge ${tag} — Release ${index}`,
      html_url: `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/${tag}`,
      assets: [makeAsset({
        id: startId + index + 50000,
        name: `ECHO.Knowledge_1.0.${index}_x64-setup.exe`,
        browser_download_url: `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/${tag}/ECHO.Knowledge_1.0.${index}_x64-setup.exe`,
      })],
    }));
  }
  return list;
}

function jsonResponse(data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function streamResponse(chunks, { status = 200, headers = {} } = {}) {
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      controller.close();
    },
  });
  return new Response(body, { status, headers });
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').toUpperCase();
}

function installerTempDirs() {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('erse-installer-')).sort();
}

const BYTES = Buffer.from('ERSE fake installer bytes for unit tests — not a real installer');
const BYTES_SHA = sha256Hex(BYTES);

function baseDownloadArgs(overrides = {}) {
  return {
    tag: TAG,
    version: VERSION,
    filename: FILE,
    expectedSize: BYTES.length,
    expectedDigest: BYTES_SHA,
    downloadUrl: CANONICAL_DOWNLOAD,
    ...overrides,
  };
}

test('getGitHubToken reads optional auth from the environment without exposing it', () => {
  assert.equal(getGitHubToken({}), null);
  assert.equal(getGitHubToken({ GITHUB_TOKEN: 'abc' }), 'abc');
  assert.equal(getGitHubToken({ GITHUB_API_TOKEN: 'def' }), 'def');
  assert.equal(getGitHubToken({ GITHUB_TOKEN: 'first', GITHUB_API_TOKEN: 'second' }), 'first');
  assert.equal(getGitHubToken({ GITHUB_TOKEN: '', GITHUB_API_TOKEN: 'second' }), 'second');
  assert.throws(() => getGitHubToken({ GITHUB_TOKEN: '   ' }), /invalid/);
  assert.throws(() => getGitHubToken({ GITHUB_TOKEN: 'line\nbreak' }), /line breaks/);
});

test('discovery selects the highest published stable semver deterministically', async () => {
  const releases = [
    makeRelease({ id: 1, tag_name: 'v1.2.0', name: 'ECHO Knowledge v1.2.0 — Old' }),
    makeRelease({ id: 2, tag_name: 'v1.4.0', name: 'ECHO Knowledge v1.4.0 — DOCX Support' }),
    makeRelease({ id: 3, tag_name: 'v1.3.0', name: 'ECHO Knowledge v1.3.0 — UI' }),
    makeRelease({ id: 4, tag_name: 'v9.0.0', draft: true }),
    makeRelease({ id: 5, tag_name: 'v8.0.0', prerelease: true }),
    makeRelease({ id: 6, tag_name: 'v7.0.0-rc.1', prerelease: true }),
  ];
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(releases);
  };
  const result = await discoverLatestStableRelease({ fetchImpl });
  assert.equal(result.latestRelease.id, 2);
  assert.equal(result.latestParsed.tag, 'v1.4.0');
  assert.equal(result.stableCount, 3);
  assert.equal(result.releasesScanned, 6);
  assert.equal(result.pagesScanned, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${RELEASES_API_URL}?per_page=100&page=1`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers.Accept, 'application/vnd.github+json');
  assert.equal(calls[0].init.headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.equal(calls[0].init.headers.Authorization, undefined);
});

test('discovery follows validated Link pagination and handles multiple pages', async () => {
  const page1 = makeSimpleReleases(100, 0, 1000);
  const page2 = [
    makeRelease({
      id: 9000,
      tag_name: 'v1.1.0',
      name: 'ECHO Knowledge v1.1.0 — Newer',
      html_url: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.1.0',
    }),
  ];
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (calls.length === 1) {
      return jsonResponse(page1, {
        headers: {
          link: `<https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases?per_page=100&page=2>; rel="last"`,
        },
      });
    }
    return jsonResponse(page2);
  };
  const result = await discoverLatestStableRelease({ fetchImpl });
  assert.equal(result.latestRelease.id, 9000);
  assert.equal(result.pagesScanned, 2);
  assert.equal(result.releasesScanned, 101);
  assert.equal(result.stableCount, 101);
  assert.deepEqual(calls, [
    `${RELEASES_API_URL}?per_page=100&page=1`,
    `${RELEASES_API_URL}?per_page=100&page=2`,
  ]);
});

test('discovery rejects incomplete pagination and unsafe pagination links', async () => {
  const fullPage = makeSimpleReleases(100, 0, 1000);
  const errorFor = async (fetchImpl, pattern) => {
    await assert.rejects(() => discoverLatestStableRelease({ fetchImpl }), pattern);
  };

  await errorFor(async () => jsonResponse(fullPage), /pagination appears incomplete/);
  await errorFor(
    async () => jsonResponse(fullPage, { headers: { link: '<https://evil.example/releases?page=2>; rel="next"' } }),
    /pagination link points outside the expected repository/,
  );
  await errorFor(
    async () => jsonResponse(fullPage, { headers: { link: '<https://api.github.com/repos/other/repo/releases?page=2>; rel="next"' } }),
    /pagination link points outside the expected repository/,
  );
  await errorFor(
    async () => jsonResponse(fullPage, { headers: { link: '<https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases?page=2&evil=1>; rel="next"' } }),
    /unexpected parameter "evil"/,
  );
  const selfUrl = `${RELEASES_API_URL}?per_page=100&page=1`;
  await errorFor(
    async () => jsonResponse(fullPage, { headers: { link: `<${selfUrl}>; rel="next"` } }),
    /pagination loop detected/,
  );
  let pagesRequested = 0;
  await errorFor(async (url) => {
    pagesRequested += 1;
    const page = Number(new URL(url).searchParams.get('page'));
    const list = makeSimpleReleases(100, (page - 1) * 100, 1000);
    return jsonResponse(list, {
      headers: { link: `<https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases?per_page=100&page=${page + 1}>; rel="next"` },
    });
  }, /exceeded the 20-page safety limit/);
  assert.equal(pagesRequested, 20);

  await errorFor(
    async () => jsonResponse(makeSimpleReleases(100, 0, 1000), {
      headers: { link: '<https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases?per_page=100&page=2>; rel="next"' },
    }),
    /pagination/,
  );
});

test('discovery rejects duplicate ids/tags, malformed entries, invalid stable tags, and empty stable sets', async () => {
  const errorFor = async (payload, pattern) => {
    await assert.rejects(
      () => discoverLatestStableRelease({ fetchImpl: async () => jsonResponse(payload) }),
      pattern,
    );
  };
  const duplicateId = [makeRelease({ id: 7, tag_name: 'v1.3.0' }), makeRelease({ id: 7, tag_name: 'v1.4.0' })];
  await errorFor(duplicateId, /Duplicate release id 7/);

  const duplicateTag = [makeRelease({ id: 7, tag_name: 'v1.3.0' }), makeRelease({ id: 8, tag_name: 'v1.3.0' })];
  await errorFor(duplicateTag, /Duplicate release tag "v1\.3\.0"/);

  await errorFor({ message: 'not an array' }, /must be a JSON array/);
  await errorFor([{}], /malformed release entry/);
  await errorFor([makeRelease({ id: 0 })], /malformed release entry/);
  await errorFor([makeRelease({ id: 1, tag_name: 'v1.4.0-rc.1' })], /Invalid stable release tag/);
  await errorFor([makeRelease({ id: 1, tag_name: '1.4.0' })], /Invalid stable release tag/);
  await errorFor([makeRelease({ id: 1, tag_name: 'nightly' })], /Invalid stable release tag/);
  await errorFor([makeRelease({ id: 1, draft: true }), makeRelease({ id: 2, tag_name: 'v1.3.0', prerelease: true })], /No published stable releases/);
  await errorFor([], /No published stable releases/);
});

test('discovery pagination failures distinguish duplicate ids across pages', async () => {
  const page1 = makeSimpleReleases(100, 0, 1000);
  const page2 = [makeSimpleReleases(1, 0, 1000)[0]];
  let calls = 0;
  await assert.rejects(
    () => discoverLatestStableRelease({
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(page1, {
            headers: { link: '<https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases?per_page=100&page=2>; rel="next"' },
          });
        }
        return jsonResponse(page2);
      },
    }),
    /Duplicate release id 1000/,
  );
});

test('GitHub API errors, rate limits, timeouts, and auth headers are handled safely', async () => {
  const token = 'super-secret-token-never-print';
  const headersSeen = [];
  const errorFetch = (response) => async (url, init) => {
    headersSeen.push(init.headers);
    return response;
  };

  await assert.rejects(
    () => discoverLatestStableRelease({ token, fetchImpl: errorFetch(new Response('{"message":"Bad credentials"}', { status: 401 })) }),
    (error) => /authentication failed \(HTTP 401\)/.test(error.message) && !error.message.includes(token),
  );
  assert.equal(headersSeen[0].Authorization, `Bearer ${token}`);

  const resetEpoch = 1798087779;
  await assert.rejects(
    () => discoverLatestStableRelease({
      fetchImpl: errorFetch(new Response('{}', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetEpoch) },
      })),
    }),
    (error) => /rate limit exceeded/.test(error.message) && error.message.includes(new Date(resetEpoch * 1000).toISOString()),
  );
  await assert.rejects(
    () => discoverLatestStableRelease({
      fetchImpl: errorFetch(new Response('{}', { status: 429, headers: { 'retry-after': '60' } })),
    }),
    /rate limited \(retry after 60s\)/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({ fetchImpl: errorFetch(new Response('{}', { status: 403 })) }),
    /refused \(HTTP 403\)/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({ fetchImpl: errorFetch(new Response('{}', { status: 404 })) }),
    /not found \(HTTP 404\)/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({ fetchImpl: errorFetch(new Response('{}', { status: 500 })) }),
    /HTTP 500/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({ fetchImpl: errorFetch(new Response('{}', { status: 302, headers: { location: 'https://api.github.com/' } })) }),
    /unexpected redirect HTTP 302/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({ fetchImpl: errorFetch(new Response('not json', { status: 200 })) }),
    /invalid JSON/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({ fetchImpl: async () => { throw new Error('socket exploded'); } }),
    /GitHub API request failed: socket exploded/,
  );
  await assert.rejects(
    () => discoverLatestStableRelease({
      apiTimeoutMs: 20,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    }),
    /timed out after 20 ms/,
  );
});

test('apiGetJson clears its timeout timer when fetch rejects', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const handle = { fakeTimer: true };
  let cleared = 0;
  globalThis.setTimeout = () => handle;
  globalThis.clearTimeout = (value) => {
    if (value === handle) cleared += 1;
  };
  try {
    await assert.rejects(
      () => discoverLatestStableRelease({ fetchImpl: async () => { throw new Error('connection reset'); } }),
      /GitHub API request failed: connection reset/,
    );
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
  assert.equal(cleared, 1);
});

test('validateReleaseForCandidate accepts the official shape and canonicalizes derived fields', () => {
  const release = makeRelease();
  const validated = validateReleaseForCandidate(release);
  assert.equal(validated.tag, 'v1.4.0');
  assert.equal(validated.version, '1.4.0');
  assert.equal(validated.title, 'DOCX Support');
  assert.equal(validated.filename, FILE);
  assert.equal(validated.expectedSize, 4076148);
  assert.equal(validated.expectedDigest, CANDIDATE_V140.installer.sha256);
  assert.equal(validated.canonicalDownloadUrl, CANONICAL_DOWNLOAD);

  const withoutDigest = validateReleaseForCandidate(makeRelease({ assets: [makeAsset({ digest: null })] }));
  assert.equal(withoutDigest.expectedDigest, null);
  const withoutOptionalUrls = validateReleaseForCandidate(makeRelease({
    assets: [makeAsset({ browser_download_url: undefined, url: undefined })],
  }));
  assert.equal(withoutOptionalUrls.tag, 'v1.4.0');
});

test('validateReleaseForCandidate rejects bad releases and installer assets', () => {
  const errorsFor = (overrides, pattern) => {
    const release = makeRelease(overrides);
    assert.throws(() => validateReleaseForCandidate(release), pattern);
  };
  errorsFor({ draft: true }, /neither draft nor prerelease/);
  errorsFor({ prerelease: true }, /neither draft nor prerelease/);
  errorsFor({ id: 0 }, /Release id/);
  errorsFor({ tag_name: 'v1.4.0-rc.1' }, /not a stable semantic version/);
  errorsFor({ published_at: '2026-11-30' }, /published_at/);
  errorsFor({ html_url: 'https://github.com/other/repo/releases/tag/v1.4.0' }, /html_url/);
  errorsFor({ repository_url: 'https://api.github.com/repos/other/repo' }, /repository_url/);
  errorsFor({ url: 'https://api.github.com/repos/other/repo/releases/1' }, /API URL/);
  errorsFor({ name: '' }, /Release name is missing/);
  errorsFor({ name: 'ECHO Knowledge release without version' }, /Cannot derive a release title/);
  errorsFor({ name: 'ECHO Knowledge v1.4.0 — ' }, /Cannot derive a release title/);
  errorsFor({ name: `ECHO Knowledge v1.4.0 — ${'x'.repeat(200)}` }, /Derived release title is invalid/);
  errorsFor({ assets: undefined }, /assets list is missing/);
  errorsFor({ assets: [] }, /was not found in release/);
  errorsFor({ assets: [makeAsset(), makeAsset()] }, /Multiple official installer assets/);
  errorsFor({ assets: [makeAsset({ name: 'other.exe' })] }, /was not found in release/);
  errorsFor({ assets: [makeAsset({ id: 0 })] }, /asset id/);
  errorsFor({ assets: [makeAsset({ state: 'starter' })] }, /not in the uploaded state/);
  errorsFor({ assets: [makeAsset({ size: 0 })] }, /asset size/);
  errorsFor({ assets: [makeAsset({ size: MAX_INSTALLER_BYTES + 1 })] }, /asset size/);
  errorsFor({ assets: [makeAsset({ digest: 'md5:abc' })] }, /digest is malformed/);
  errorsFor({ assets: [makeAsset({ digest: `sha256:${'a'.repeat(63)}` })] }, /digest is malformed/);
  errorsFor({ assets: [makeAsset({ browser_download_url: 'https://example.com/setup.exe' })] }, /browser_download_url/);
  errorsFor({ assets: [makeAsset({ url: 'https://api.github.com/repos/other/repo/releases/assets/1' })] }, /asset API URL/);
  assert.throws(() => validateReleaseForCandidate(null), /must be an object/);
});

test('parseReleaseTitle supports official naming variants and rejects incomplete names', () => {
  assert.equal(parseReleaseTitle({ tag_name: 'v1.4.0', name: 'ECHO Knowledge v1.4.0 — DOCX Support' }), 'DOCX Support');
  assert.equal(parseReleaseTitle({ tag_name: 'v1.3.0', name: 'ECHO Knowledge v1.3.0 - UI Improvements & Fluent Design' }), 'UI Improvements & Fluent Design');
  assert.equal(parseReleaseTitle({ tag_name: 'v1.0.0', name: 'ECHO v1.0.0 — First Stable Release' }), 'First Stable Release');
  assert.throws(() => parseReleaseTitle({ tag_name: 'v1.0.0', name: '' }), /missing/);
  assert.throws(() => parseReleaseTitle({ tag_name: 'v1.0.0', name: 'ECHO Knowledge v1.1.0 — Wrong' }), /Cannot derive/);
});

test('installer download streams to a temp directory, verifies hash/size/digest, and cleans up', async () => {
  const before = installerTempDirs();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return streamResponse([BYTES.subarray(0, 7), BYTES.subarray(7)], {
      status: 200,
      headers: { 'content-length': String(BYTES.length), 'content-type': 'application/octet-stream' },
    });
  };
  const result = await downloadAndVerifyInstaller({ ...baseDownloadArgs(), fetchImpl });
  assert.equal(result.bytes, BYTES.length);
  assert.equal(result.sha256, BYTES_SHA);
  assert.equal(result.digestChecked, true);
  assert.equal(result.downloadUrl, CANONICAL_DOWNLOAD);
  assert.equal(result.tempCleaned, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, CANONICAL_DOWNLOAD);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.deepEqual(installerTempDirs(), before);

  // Missing official digest still verifies bytes and produces a computable hash.
  const noDigest = await downloadAndVerifyInstaller({
    ...baseDownloadArgs({ expectedDigest: null }),
    fetchImpl: async () => streamResponse([BYTES], { status: 200 }),
  });
  assert.equal(noDigest.digestChecked, false);
  assert.equal(noDigest.sha256, BYTES_SHA);
  assert.deepEqual(installerTempDirs(), before);
});

test('installer download follows only official GitHub redirect hosts', async () => {
  const before = installerTempDirs();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === CANONICAL_DOWNLOAD) {
      return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/asset?token=1' } });
    }
    if (url === 'https://objects.githubusercontent.com/asset?token=1') {
      return new Response(null, { status: 307, headers: { location: 'https://release-assets.githubusercontent.com/release?token=2' } });
    }
    if (url === 'https://release-assets.githubusercontent.com/release?token=2') {
      return streamResponse([BYTES], { status: 200 });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await downloadAndVerifyInstaller({ ...baseDownloadArgs(), fetchImpl });
  assert.equal(result.sha256, BYTES_SHA);
  assert.deepEqual(calls, [
    CANONICAL_DOWNLOAD,
    'https://objects.githubusercontent.com/asset?token=1',
    'https://release-assets.githubusercontent.com/release?token=2',
  ]);
  assert.deepEqual([...ALLOWED_DOWNLOAD_HOSTS].sort(), [
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
  ]);
  assert.deepEqual(installerTempDirs(), before);

  // Relative redirects resolve against the current official host.
  const relativeUrls = [];
  const relative = await downloadAndVerifyInstaller({
    ...baseDownloadArgs(),
    fetchImpl: async (url) => {
      relativeUrls.push(url);
      if (url === CANONICAL_DOWNLOAD) {
        return new Response(null, { status: 301, headers: { location: '/other-path' } });
      }
      return streamResponse([BYTES], { status: 200 });
    },
  });
  assert.equal(relative.sha256, BYTES_SHA);
  assert.deepEqual(relativeUrls, [CANONICAL_DOWNLOAD, 'https://github.com/other-path']);
  assert.deepEqual(installerTempDirs(), before);
});

test('installer download rejects untrusted hosts, questionable redirect URLs, and redirect loops', async () => {
  const before = installerTempDirs();
  const expectSafeFailure = async (location, pattern) => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: location === null ? {} : { location } });
    };
    await assert.rejects(() => downloadAndVerifyInstaller({ ...baseDownloadArgs(), fetchImpl }), pattern);
    assert.equal(calls, 1);
    assert.deepEqual(installerTempDirs(), before);
  };
  await expectSafeFailure('https://evil.example/payload.exe', /untrusted host or scheme/);
  await expectSafeFailure('http://release-assets.githubusercontent.com/file', /untrusted host or scheme/);
  await expectSafeFailure('https://user:pass@github.com/file', /untrusted host or scheme/);
  await expectSafeFailure('javascript:alert(1)', /untrusted host or scheme/);
  await expectSafeFailure(null, /missing a Location header/);

  let loopCalls = 0;
  const loopFetch = async () => {
    loopCalls += 1;
    return new Response(null, { status: 302, headers: { location: 'https://github.com/loop' } });
  };
  await assert.rejects(
    () => downloadAndVerifyInstaller({ ...baseDownloadArgs(), fetchImpl: loopFetch }),
    /exceeded 5 redirects/,
  );
  assert.equal(loopCalls, 6);
  assert.deepEqual(installerTempDirs(), before);
});

test('installer verification detects size, digest, HTTP, and stream failures and cleans up', async () => {
  const before = installerTempDirs();
  const failing = async (args, fetchImpl, pattern) => {
    await assert.rejects(() => downloadAndVerifyInstaller({ ...baseDownloadArgs(), ...args, fetchImpl }), pattern);
    assert.deepEqual(installerTempDirs(), before);
  };

  await failing({}, async () => streamResponse([BYTES], { status: 200, headers: { 'content-length': String(BYTES.length + 1) } }), /Content-Length .* does not match expected size/);
  await failing({ expectedSize: BYTES.length + 5 }, async () => streamResponse([BYTES], { status: 200 }), /Downloaded installer size .* does not match expected size/);
  await failing({ expectedSize: BYTES.length - 1 }, async () => streamResponse([BYTES], { status: 200 }), /exceeded expected size/);
  await failing({}, async () => new Response(null, { status: 200 }), /response body is empty/);
  await failing({ expectedDigest: 'A'.repeat(64) }, async () => streamResponse([BYTES], { status: 200 }), /SHA-256 mismatch/);
  await failing({ expectedDigest: 'not-hex' }, async () => streamResponse([BYTES], { status: 200 }), /digest is malformed/);

  await failing({}, async () => streamResponse(['nope'], { status: 404 }), /HTTP 404/);
  await failing({}, async () => streamResponse(['nope'], { status: 500 }), /HTTP 500/);
  await failing({}, async () => streamResponse(['nope'], { status: 429, headers: { 'retry-after': '10' } }), /rate limited \(retry after 10s\)/);
  await failing({}, async () => streamResponse(['nope'], { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1798087779' } }), /rate limit exceeded/);

  await failing({}, async () => { throw new Error('boom'); }, /Installer download failed: boom/);

  // Timeout aborts both fetch and cleanup.
  const beforeTimeout = installerTempDirs();
  await assert.rejects(
    () => downloadAndVerifyInstaller({
      ...baseDownloadArgs(),
      downloadTimeoutMs: 20,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    }),
    /timed out after 20 ms/,
  );
  assert.deepEqual(installerTempDirs(), beforeTimeout);
});

test('installer download validates arguments and refuses non-canonical URLs before any network call', async () => {
  const before = installerTempDirs();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return streamResponse([BYTES], { status: 200 }); };
  const badArgs = [
    { tag: '1.4.0' },
    { tag: 'v1.4.0-rc.1' },
    { filename: 'other.exe' },
    { expectedSize: 0 },
    { expectedSize: MAX_INSTALLER_BYTES + 1 },
    { expectedSize: '10' },
    { downloadUrl: 'https://example.com/ECHO.Knowledge_1.4.0_x64-setup.exe' },
    { downloadUrl: 'http://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/v1.4.0/ECHO.Knowledge_1.4.0_x64-setup.exe' },
  ];
  for (const overrides of badArgs) {
    await assert.rejects(
      () => downloadAndVerifyInstaller({ ...baseDownloadArgs(), ...overrides, fetchImpl }),
      /Refusing|Invalid|canonical|expected installer size/,
    );
  }
  assert.equal(calls, 0);
  assert.deepEqual(installerTempDirs(), before);
});

test('buildCandidateManifest produces a valid canonical manifest', () => {
  const validated = validateReleaseForCandidate(makeRelease());
  const manifest = buildCandidateManifest(validated, { bytes: 4076148, sha256: CANDIDATE_V140.installer.sha256 });
  assert.deepEqual(manifest, CANDIDATE_V140);
  assert.deepEqual(validateManifest(manifest), []);
  assert.throws(
    () => buildCandidateManifest(validated, { bytes: 4076148, sha256: 'not-a-hash' }),
    /sha256/,
  );
  assert.throws(
    () => buildCandidateManifest(validated, { bytes: MAX_INSTALLER_BYTES + 1, sha256: CANDIDATE_V140.installer.sha256 }),
    /sizeBytes/,
  );
});

test('discoverAndVerifyCandidate orchestrates discovery, verification, manifest building, and safe headers', async () => {
  const before = installerTempDirs();
  const release = makeRelease({
    body: '## ECHO Knowledge v1.4.0 — DOCX Support\n\n### Highlights\n- **DOCX Support:** Added native Word support.\n',
    assets: [makeAsset({ id: 812845006, size: BYTES.length, digest: `sha256:${BYTES_SHA.toLowerCase()}` })],
  });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === `${RELEASES_API_URL}?per_page=100&page=1`) return jsonResponse([release]);
    if (url === `${API_BASE}/repos/dharunram-lgtm/Echo_Knowledge/git/ref/tags/${TAG}`) {
      return jsonResponse({ object: { type: 'commit', sha: TAG_COMMIT_V140 } });
    }
    if (url === CANONICAL_DOWNLOAD) {
      return streamResponse([BYTES], { status: 200, headers: { 'content-length': String(BYTES.length) } });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await discoverAndVerifyCandidate({ token: 'read-only-token', fetchImpl });
  assert.equal(result.candidate.release.tag, 'v1.4.0');
  assert.equal(result.candidate.installer.sizeBytes, BYTES.length);
  assert.equal(result.candidate.installer.sha256, BYTES_SHA);
  assert.equal(result.verification.digestChecked, true);
  assert.equal(result.discovery.latestTag, 'v1.4.0');
  assert.equal(result.discovery.pagesScanned, 1);
  assert.equal(result.discovery.releasesScanned, 1);
  assert.equal(result.tagCommit, TAG_COMMIT_V140);
  assert.ok(result.releaseNotes.includes('DOCX Support'));
  assert.deepEqual(validateManifest(result.candidate), []);
  assert.deepEqual(calls.map((call) => call.url), [
    `${RELEASES_API_URL}?per_page=100&page=1`,
    `${API_BASE}/repos/dharunram-lgtm/Echo_Knowledge/git/ref/tags/${TAG}`,
    CANONICAL_DOWNLOAD,
  ]);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer read-only-token');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer read-only-token');
  assert.equal(calls[2].init.headers.Authorization, undefined);
  assert.deepEqual(installerTempDirs(), before);

  // A mismatched official digest fails the whole candidate flow.
  const badDigestRelease = makeRelease({
    assets: [makeAsset({ size: BYTES.length, digest: `sha256:${'B'.repeat(64)}` })],
  });
  await assert.rejects(
    () => discoverAndVerifyCandidate({
      fetchImpl: async (url) => {
        if (url === `${RELEASES_API_URL}?per_page=100&page=1`) return jsonResponse([badDigestRelease]);
        if (url === `${API_BASE}/repos/dharunram-lgtm/Echo_Knowledge/git/ref/tags/${TAG}`) {
          return jsonResponse({ object: { type: 'commit', sha: TAG_COMMIT_V140 } });
        }
        if (url === CANONICAL_DOWNLOAD) return streamResponse([BYTES], { status: 200 });
        throw new Error(`unexpected URL ${url}`);
      },
    }),
    /SHA-256 mismatch/,
  );
  assert.deepEqual(installerTempDirs(), before);

  // Bad assets fail before downloading anything.
  let downloadCalled = false;
  const badAssetRelease = makeRelease({ assets: [makeAsset({ name: 'other.exe' })] });
  await assert.rejects(
    () => discoverAndVerifyCandidate({
      fetchImpl: async (url) => {
        if (url === `${RELEASES_API_URL}?per_page=100&page=1`) return jsonResponse([badAssetRelease]);
        downloadCalled = true;
        throw new Error('download should not be called');
      },
    }),
    /was not found in release/,
  );
  assert.equal(downloadCalled, false);
});

test('compareManifests reports equal manifests and structured differences', () => {
  const local = readBaseline();
  const equal = compareManifests(local, structuredClone(local));
  assert.equal(equal.equal, true);
  assert.deepEqual(equal.differences, []);

  const diff = compareManifests(local, CANDIDATE_V150);
  assert.equal(diff.equal, false);
  const paths = diff.differences.map((entry) => entry.path);
  assert.ok(paths.includes('release.tag'));
  assert.ok(paths.includes('release.version'));
  assert.ok(paths.includes('installer.filename'));
  assert.ok(paths.includes('installer.sizeBytes'));
  assert.ok(paths.includes('installer.sha256'));
  const tagDiff = diff.differences.find((entry) => entry.path === 'release.tag');
  assert.deepEqual(tagDiff, { path: 'release.tag', local: local.release.tag, remote: 'v1.5.0' });
});
