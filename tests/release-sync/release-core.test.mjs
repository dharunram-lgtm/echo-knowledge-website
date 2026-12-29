import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_INSTALLER_BYTES,
  PAGE_CONTRACT,
  PAGES,
  ReleaseSyncError,
  compareVersions,
  escapeHtml,
  formatBytes,
  formatHumanDate,
  formatIsoDate,
  formatSizeDetailed,
  isValidIsoDate,
  isValidIsoTimestamp,
  parseStableTag,
  parseStableVersion,
  readManifestFile,
  renderHtml,
  renderSite,
  renderTemplate,
  serializeManifest,
  validateManifest,
  validateSite,
} from '../../scripts/lib/release-core.mjs';
import {
  CANDIDATE_V140,
  CANDIDATE_V150,
  RELEASE_NOTES_V140,
  RELEASE_NOTES_V150,
  TAG_COMMIT_V140,
  TAG_COMMIT_V150,
  PAGE_PATHS,
  REPO_ROOT,
  copyPagesToTemp,
  readBaseline,
  removeTempDir,
  snapshotPages,
} from './helpers.mjs';

const candidate = structuredClone(CANDIDATE_V150);
const baseline = readBaseline();

const MANIFEST_V130 = {
  schemaVersion: 1,
  product: 'ECHO Knowledge',
  channel: 'stable',
  source: { repository: 'dharunram-lgtm/Echo_Knowledge' },
  release: {
    id: 462216637,
    tag: 'v1.3.0',
    version: '1.3.0',
    title: 'UI Improvements & Fluent Design',
    publishedAt: '2026-11-29T09:02:34Z',
    releaseUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.3.0',
    releaseNotesUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.3.0',
  },
  installer: {
    assetId: 809999999,
    filename: 'ECHO.Knowledge_1.3.0_x64-setup.exe',
    architecture: 'Windows x64',
    sizeBytes: 4247232,
    sha256: '1111111111111111111111111111111111111111111111111111111111111111',
    downloadUrl: 'https://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/v1.3.0/ECHO.Knowledge_1.3.0_x64-setup.exe',
  },
};

function cloneManifest() {
  return structuredClone(baseline);
}

function withMutation(mutator) {
  const manifest = cloneManifest();
  mutator(manifest);
  return validateManifest(manifest);
}

test('semantic versions: strict stable parsing and deterministic numeric comparison', () => {
  assert.deepEqual(parseStableVersion('1.3.0'), {
    tag: 'v1.3.0', version: '1.3.0', major: 1, minor: 3, patch: 0,
  });
  assert.deepEqual(parseStableTag('v1.3.0'), {
    tag: 'v1.3.0', version: '1.3.0', major: 1, minor: 3, patch: 0,
  });
  for (const invalid of ['v1.3.0', '1.3', '1.3.0-rc.1', '1.3.0+build', '01.2.3', '1.02.3', '1.2.03', ' 1.3.0', '', '1.3.0\n', '1.3.0.0', 'a.b.c']) {
    assert.equal(parseStableVersion(invalid), null, `expected invalid version ${JSON.stringify(invalid)}`);
  }
  for (const invalid of ['1.3.0', 'V1.3.0', 'v1.3', 'v1.3.0-rc.1', 'v1.3.0-alpha', 'v1.3.0-beta.1', 'v1.3.0-preview', 'v1.3.0-dev', 'v1.3.0-nightly', 'v1.3.0-snapshot', 'v01.2.3', 'release-v1.3.0', 'v1.3.0 ']) {
    assert.equal(parseStableTag(invalid), null, `expected invalid tag ${JSON.stringify(invalid)}`);
  }
  assert.deepEqual(parseStableTag('v1.5.1-multiaiintegeration'), {
    tag: 'v1.5.1-multiaiintegeration', version: '1.5.1', major: 1, minor: 5, patch: 1,
  });
  assert.equal(compareVersions('v1.10.0', 'v1.9.9'), 1);
  assert.equal(compareVersions('1.9.9', 'v1.10.0'), -1);
  assert.equal(compareVersions('v1.3.0', '1.3.0'), 0);
  assert.equal(compareVersions('v2.0.0', 'v1.99.99'), 1);
  assert.throws(() => compareVersions('v1.3.0-rc.1', 'v1.3.0'), ReleaseSyncError);
  assert.throws(() => compareVersions('v1.3.0', 'garbage'), ReleaseSyncError);
  assert.throws(() => compareVersions(null, 'v1.3.0'), ReleaseSyncError);
});

test('formatting helpers produce deterministic human-readable values', () => {
  assert.equal(formatHumanDate('2026-11-29T09:02:34Z'), 'November 29, 2026');
  assert.equal(formatHumanDate('2026-11-30T13:40:36Z'), 'November 30, 2026');
  assert.equal(formatIsoDate('2026-11-29T09:02:34Z'), '2026-11-29');
  assert.equal(formatIsoDate('2026-12-01T00:00:00.000Z'), '2026-12-01');
  assert.equal(formatBytes(4247232), '4,247,232 bytes');
  assert.equal(formatSizeDetailed(4247232), '4,247,232 bytes (4.05 MiB)');
  assert.equal(isValidIsoTimestamp('2026-11-29T09:02:34Z'), true);
  assert.equal(isValidIsoTimestamp('2026-11-29T09:02:34.123Z'), true);
  for (const invalid of ['2026-11-29', '2026-11-29T09:02:34+00:00', '2026-02-30T00:00:00Z', 'not-a-date', '', null, 123]) {
    assert.equal(isValidIsoTimestamp(invalid), false, `expected invalid timestamp ${JSON.stringify(invalid)}`);
  }
  assert.equal(isValidIsoDate('2026-11-29'), true);
  for (const invalid of ['2026-02-30', '29-11-2026', '2026-11-29T00:00:00Z', '', null]) {
    assert.equal(isValidIsoDate(invalid), false, `expected invalid date ${JSON.stringify(invalid)}`);
  }
  assert.throws(() => formatHumanDate('bad'), ReleaseSyncError);
  assert.throws(() => formatBytes(0), ReleaseSyncError);
  assert.throws(() => formatBytes(1.5), ReleaseSyncError);
});

test('manifest validation accepts the canonical checked-in manifest', () => {
  assert.deepEqual(validateManifest(baseline), []);
  const parsed = readManifestFile(path.join(REPO_ROOT, 'data', 'release.json'));
  assert.deepEqual(parsed, baseline);
  const serialized = serializeManifest(baseline);
  assert.ok(serialized.endsWith('\n'));
  assert.deepEqual(JSON.parse(serialized), baseline);
  assert.equal(serialized, serializeManifest(JSON.parse(serialized)));
});

test('manifest validation rejects malformed and unsafe values with field-specific errors', () => {
  const cases = [
    [(m) => { m.schemaVersion = 2; }, /schemaVersion/],
    [(m) => { m.product = 'Other'; }, /product/],
    [(m) => { m.channel = 'beta'; }, /channel/],
    [(m) => { m.source.repository = 'attacker/Echo_Knowledge'; }, /source\.repository/],
    [(m) => { m.source.repository = 'not a repo'; }, /source\.repository/],
    [(m) => { m.extra = true; }, /unexpected field "extra"/],
    [(m) => { delete m.release.title; }, /release: missing required field "title"/],
    [(m) => { m.release.id = '462216637'; }, /release\.id/],
    [(m) => { m.release.tag = 'v1.3.0-rc.1'; }, /release\.tag/],
    [(m) => { m.release.tag = '1.3.0'; }, /release\.tag/],
    [(m) => { m.release.version = 'v1.3.0'; }, /release\.version/],
    [(m) => { m.release.version = '1.3.1'; }, /tag\/version mismatch/],
    [(m) => { m.release.publishedAt = '2026-11-29'; }, /release\.publishedAt/],
    [(m) => { m.release.publishedAt = '2026-11-29T09:02:34+00:00'; }, /release\.publishedAt/],
    [(m) => { m.release.title = '<script>alert(1)</script>'; }, /release\.title/],
    [(m) => { m.release.title = '  padded'; }, /release\.title/],
    [(m) => { m.release.title = ''; }, /release\.title/],
    [(m) => { m.release.releaseUrl = 'https://github.com/other/repo/releases/tag/v1.3.0'; }, /release\.releaseUrl/],
    [(m) => { m.release.releaseNotesUrl = 'https://example.com/releases/tag/v1.3.0'; }, /release\.releaseNotesUrl/],
    [(m) => { m.installer.assetId = -1; }, /installer\.assetId/],
    [(m) => { m.installer.assetId = 1.5; }, /installer\.assetId/],
    [(m) => { m.installer.filename = 'ECHO_Knowledge_Windows11_v1.3.0_x64-setup.exe'; }, /installer\.filename/],
    [(m) => { m.installer.filename = '../ECHO.Knowledge_1.3.0_x64-setup.exe'; }, /installer\.filename/],
    [(m) => { m.installer.architecture = 'Windows arm64'; }, /installer\.architecture/],
    [(m) => { m.installer.sizeBytes = 0; }, /installer\.sizeBytes/],
    [(m) => { m.installer.sizeBytes = -5; }, /installer\.sizeBytes/],
    [(m) => { m.installer.sizeBytes = 1.5; }, /installer\.sizeBytes/],
    [(m) => { m.installer.sizeBytes = MAX_INSTALLER_BYTES + 1; }, /installer\.sizeBytes/],
    [(m) => { m.installer.sha256 = m.installer.sha256.toLowerCase(); }, /installer\.sha256/],
    [(m) => { m.installer.sha256 = `${m.installer.sha256}0`; }, /installer\.sha256/],
    [(m) => { m.installer.sha256 = 'Z'.repeat(64); }, /installer\.sha256/],
    [(m) => { m.installer.downloadUrl = 'https://example.com/ECHO.Knowledge_1.3.0_x64-setup.exe'; }, /installer\.downloadUrl/],
    [(m) => { m.installer.extra = 'x'; }, /unexpected field "extra"/],
    [(m) => { delete m.installer.sha256; }, /installer: missing required field "sha256"/],
  ];
  for (const [mutator, pattern] of cases) {
    const errors = withMutation(mutator);
    assert.ok(errors.length > 0, `expected mutation to fail: ${mutator}`);
    assert.ok(errors.some((error) => pattern.test(error)), `errors ${JSON.stringify(errors)} did not match ${pattern}`);
  }
  assert.deepEqual(validateManifest(null), ['manifest: must be a JSON object']);
  assert.deepEqual(validateManifest([]), ['manifest: must be a JSON object']);
  assert.ok(validateManifest('manifest').length === 1);
});

test('template rendering is strict and rejects markup, control characters, and unknown tokens', () => {
  assert.equal(
    renderTemplate('Download {tag} ({title}) for {architecture} — {date} · {filename} · {sizeDetailed}', MANIFEST_V130),
    'Download v1.3.0 (UI Improvements & Fluent Design) for Windows x64 — November 29, 2026 · ECHO.Knowledge_1.3.0_x64-setup.exe · 4,247,232 bytes (4.05 MiB)',
  );
  assert.equal(renderTemplate('{version-number}', MANIFEST_V130), '1.3.0');
  assert.equal(renderTemplate('{datetime}', MANIFEST_V130), '2026-11-29');
  assert.ok(renderTemplate('{sha256}', MANIFEST_V130) === MANIFEST_V130.installer.sha256);
  assert.throws(() => renderTemplate('{unknown}', baseline), /Unknown template token/);
  assert.throws(() => renderTemplate('{tag', baseline), /unmatched brace/);
  assert.throws(() => renderTemplate('tag}', baseline), /unmatched brace/);
  assert.throws(() => renderTemplate('<script>{tag}</script>', baseline), /markup characters/);
  assert.throws(() => renderTemplate('line\nbreak', baseline), /control characters/);
  assert.throws(() => renderTemplate('', baseline), /non-empty string/);
  assert.throws(() => renderTemplate('x'.repeat(501), baseline), /at most 500/);
  assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('marker rendering updates explicit targets only and is idempotent', () => {
  const snippet = [
    '<span data-release-field="version">old</span>',
    '<span data-release-field="version" data-release-template="Download {tag}">old</span>',
    '<time data-release-field="release-date" datetime="2020-01-01">January 1, 2020</time>',
    '<code data-release-field="installer-filename">old.exe</code>',
    '<span data-release-field="installer-size">1 byte</span>',
    '<span data-release-field="installer-size-detailed">old</span>',
    '<code data-release-field="sha256">old</code>',
    '<span data-release-field="installer-architecture">old</span>',
    '<a href="https://example.com/old" data-release-field="installer-download">Download</a>',
    '<a href="https://example.com/old" data-release-field="release-url">Release</a>',
    '<a href="https://example.com/old" data-release-field="release-notes-url">Notes</a>',
    '<button type="button" data-copy-text="old" data-release-field="sha256-copy">Copy</button>',
  ].join('\n');
  const result = renderHtml(snippet, MANIFEST_V130, 'test');
  assert.deepEqual(result.errors, []);
  assert.equal(result.changed, true);
  assert.ok(result.mismatches.length > 0);
  assert.ok(result.output.includes('<span data-release-field="version">v1.3.0</span>'));
  assert.ok(result.output.includes('<span data-release-field="version" data-release-template="Download {tag}">Download v1.3.0</span>'));
  assert.ok(result.output.includes('<time data-release-field="release-date" datetime="2026-11-29">November 29, 2026</time>'));
  assert.ok(result.output.includes('>ECHO.Knowledge_1.3.0_x64-setup.exe</code>'));
  assert.ok(result.output.includes('>4,247,232 bytes</span>'));
  assert.ok(result.output.includes('>4,247,232 bytes (4.05 MiB)</span>'));
  assert.ok(result.output.includes(`>${MANIFEST_V130.installer.sha256}</code>`));
  assert.ok(result.output.includes('>Windows x64</span>'));
  assert.ok(result.output.includes(`href="${MANIFEST_V130.installer.downloadUrl}"`));
  assert.ok(result.output.includes(`href="${MANIFEST_V130.release.releaseUrl}"`));
  assert.ok(result.output.includes(`href="${MANIFEST_V130.release.releaseNotesUrl}"`));
  assert.ok(result.output.includes(`data-copy-text="${MANIFEST_V130.installer.sha256}"`));

  const second = renderHtml(result.output, MANIFEST_V130, 'test');
  assert.deepEqual(second.errors, []);
  assert.deepEqual(second.mismatches, []);
  assert.equal(second.changed, false);
  assert.equal(second.output, result.output);
  assert.deepEqual(second.markerCounts, result.markerCounts);
  // Unrelated content is untouched.
  assert.ok(snippet.includes('Download</a>'));
});

test('attribute override markers update meta/alt text with proper escaping', () => {
  const html = [
    '<meta name="description" content="old" data-release-field="version" data-release-attr="content" data-release-template="ECHO {tag}: {title} &amp; &quot;quoted&quot;">',
    '<img src="x.png" alt="old" data-release-field="version" data-release-attr="alt" data-release-template="ECHO Knowledge {tag} screenshot">',
  ].join('\n');
  const result = renderHtml(html, MANIFEST_V130, 'test');
  assert.deepEqual(result.errors, []);
  assert.ok(result.output.includes('content="ECHO v1.3.0: UI Improvements &amp; Fluent Design &amp; &quot;quoted&quot;"'));
  assert.ok(result.output.includes('alt="ECHO Knowledge v1.3.0 screenshot"'));
  const second = renderHtml(result.output, MANIFEST_V130, 'test');
  assert.equal(second.changed, false);
  assert.deepEqual(second.mismatches, []);
});

test('marker contract rejects unsupported placements, fields, templates, and overlapping edits', () => {
  const cases = [
    ['outside tag', 'text data-release-field="version"', /not inside a valid opening tag/],
    ['self closing text', '<img data-release-field="version" />', /self-closing element/],
    ['no closing tag', '<span data-release-field="version">old', /has no closing tag/],
    ['nested markup', '<span data-release-field="version"><b>old</b></span>', /contains nested markup/],
    ['unknown field', '<span data-release-field="bogus">old</span>', /Unknown data-release-field/],
    ['duplicate marker on element', '<span data-release-field="version" data-release-field="version">old</span>', /multiple data-release-field attributes/],
    ['date on non-time', '<span data-release-field="release-date">old</span>', /must be placed on <time>/],
    ['date with template', '<time data-release-field="release-date" data-release-template="{date}">old</time>', /must not define data-release-template/],
    ['attr field on wrong tag', '<span data-release-field="release-url">old</span>', /must be placed on <a>/],
    ['attr field with template', '<a href="x" data-release-field="release-url" data-release-template="{releaseUrl}">old</a>', /must not define/],
    ['attr field with attr override', '<a href="x" data-release-field="release-url" data-release-attr="href">old</a>', /must not define/],
    ['missing attr field target', '<a data-release-field="release-url">old</a>', /expected attribute href/],
    ['missing attr override target', '<meta data-release-field="version" data-release-attr="content" data-release-template="{tag}">', /expected attribute content/],
    ['attr override without template', '<meta content="x" data-release-field="version" data-release-attr="content">', /must define data-release-template/],
    ['attr override event handler', '<meta content="x" data-release-field="version" data-release-attr="onclick" data-release-template="{tag}">', /must be one of/],
    ['attr override date', '<meta content="x" data-release-field="release-date" data-release-attr="content" data-release-template="{date}">', /must be rendered as <time>/],
    ['bad template token', '<span data-release-field="version" data-release-template="{nope}">old</span>', /Unknown template token/],
    ['template markup', '<span data-release-field="version" data-release-template="<b>{tag}</b>">old</span>', /markup/],
    ['nested text markers', '<span data-release-field="version"><span data-release-field="version">old</span></span>', /contains nested markup|overlapping/],
    ['bad copy tag', '<div data-copy-text="x" data-release-field="sha256-copy">x</div>', /must be placed on <button>/],
  ];
  for (const [name, html, pattern] of cases) {
    const result = renderHtml(html, baseline, name);
    assert.ok(result.errors.length > 0, `${name}: expected errors`);
    assert.ok(result.errors.some((error) => pattern.test(error)), `${name}: ${JSON.stringify(result.errors)} did not match ${pattern}`);
    assert.equal(result.output, html, `${name}: output must not change on error`);
  }
});

test('JSON-LD sync updates current-release metadata while preserving historical dates and formatting', () => {
  for (const rel of PAGE_PATHS) {
    const original = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const result = renderHtml(original, candidate, rel);
    assert.deepEqual(result.errors, [], `${rel}: ${result.errors.join('; ')}`);
    assert.equal(result.changed, true, `${rel} should change for candidate`);
    assert.ok(result.mismatches.length > 0 || result.jsonldMismatches.length > 0);
    // Targeted replacements must not alter line structure/formatting.
    assert.equal(result.output.split('\n').length, original.split('\n').length, `${rel}: line count changed`);

    const blocks = [...result.output.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(blocks.length > 0);
    for (const block of blocks) assert.doesNotThrow(() => JSON.parse(block[1]));

    const second = renderHtml(result.output, candidate, rel);
    assert.deepEqual(second.errors, []);
    assert.deepEqual(second.mismatches, []);
    assert.deepEqual(second.jsonldMismatches, []);
    assert.equal(second.changed, false);
    assert.equal(second.output, result.output);
  }

  const index = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  const indexOut = renderHtml(index, candidate, 'index.html').output;
  const indexLd = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(indexOut)[1]);
  const software = indexLd['@graph'].find((node) => node['@type'] === 'SoftwareApplication');
  assert.equal(software.softwareVersion, '1.5.0');
  assert.equal(software.datePublished, '2026-12-01');
  assert.equal(software.downloadUrl, candidate.installer.downloadUrl);
  assert.equal(software.installUrl, candidate.release.releaseUrl);

  const docs = fs.readFileSync(path.join(REPO_ROOT, 'documentation/index.html'), 'utf8');
  const docsOut = renderHtml(docs, candidate, 'documentation/index.html').output;
  const docsLd = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(docsOut)[1]);
  const article = docsLd['@graph'].find((node) => node['@type'] === 'TechArticle');
  assert.equal(article.datePublished, '2026-11-13');
  assert.equal(article.dateModified, '2026-12-01');
  assert.equal(article.headline, 'Getting started with ECHO Knowledge v1.5.0');
  assert.ok(article.description.startsWith('Install ECHO Knowledge v1.5.0 on Windows 10 or 11'));

  const privacy = fs.readFileSync(path.join(REPO_ROOT, 'privacy/index.html'), 'utf8');
  const privacyOut = renderHtml(privacy, candidate, 'privacy/index.html').output;
  const privacyLd = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(privacyOut)[1]);
  const webpage = privacyLd['@graph'].find((node) => node['@type'] === 'WebPage');
  const website = privacyLd['@graph'].find((node) => node['@type'] === 'WebSite');
  assert.equal(webpage.name, 'Privacy & Security (v1.5.0) — ECHO Knowledge for Windows');
  assert.equal(webpage.dateModified, '2026-12-01');
  assert.equal(website.name, 'ECHO Knowledge');
});

test('invalid JSON-LD blocks are reported for every page', () => {
  const original = fs.readFileSync(path.join(REPO_ROOT, 'features/knowledge-graph/index.html'), 'utf8');
  const broken = original.replace('<script type="application/ld+json">\n  {', '<script type="application/ld+json">\n  {broken');
  const result = renderHtml(broken, candidate, 'features/knowledge-graph/index.html');
  assert.ok(result.errors.some((error) => /JSON-LD block is not valid JSON/.test(error)));
});

test('checked-in site is fully synchronized with the baseline manifest', () => {
  assert.deepEqual(PAGES, PAGE_PATHS);
  assert.equal(Object.keys(PAGE_CONTRACT).length, 7);
  const result = validateSite(REPO_ROOT, baseline);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.pages, 7);
  assert.deepEqual(renderSite(REPO_ROOT, baseline, { write: false }).changedFiles, []);
});

test('apply renders a new release into the seven pages, preserves history, and is idempotent', () => {
  const dir = copyPagesToTemp();
  try {
    const before = snapshotPages(REPO_ROOT);
    const first = renderSite(dir, candidate, { write: true, changelogEntry: { releaseNotes: RELEASE_NOTES_V150, tagCommit: TAG_COMMIT_V150 } });
    assert.equal(first.written, true);
    assert.equal(first.pages, 7);
    assert.deepEqual(first.changedFiles, PAGE_PATHS);

    const rendered = snapshotPages(dir);
    for (const rel of PAGE_PATHS) {
      assert.notEqual(rendered[rel], before[rel]);
      assert.ok(rendered[rel].includes('v1.5.0'), `${rel}: missing v1.5.0`);
      const check = renderHtml(rendered[rel], candidate, rel);
      assert.deepEqual(check.errors, []);
      assert.deepEqual(check.mismatches, []);
      assert.deepEqual(check.jsonldMismatches, []);
      assert.equal(check.changed, false);
    }
    assert.deepEqual(validateSite(dir, candidate, { changelogEntry: { releaseNotes: RELEASE_NOTES_V150, tagCommit: TAG_COMMIT_V150 } }).errors, []);

    const second = renderSite(dir, candidate, { write: true, changelogEntry: { releaseNotes: RELEASE_NOTES_V150, tagCommit: TAG_COMMIT_V150 } });
    assert.equal(second.written, false);
    assert.deepEqual(second.changedFiles, []);
    assert.deepEqual(snapshotPages(dir), rendered);

    // The new release entry is generated from official notes and commit.
    assert.ok(rendered['changelog/index.html'].includes('Next Release'));
    assert.ok(rendered['changelog/index.html'].includes(TAG_COMMIT_V150));
    assert.ok(rendered['changelog/index.html'].includes('v1.4.0 (Previous)'));
    assert.ok(rendered['changelog/index.html'].includes('v1.3.0 (Previous)'));
    assert.ok(rendered['changelog/index.html'].includes('v1.3.0 — UI Improvements &amp; Fluent Design'));
    assert.ok(rendered['index.html'].includes(TAG_COMMIT_V150));
    assert.ok(rendered['index.html'].includes('v1.3.0 — UI Improvements &amp; Fluent Design'));

    // Historical changelog entries are byte-for-byte untouched.
    const historyNeedles = [
      ['changelog/index.html', '<section id="v1-2-1"'],
      ['changelog/index.html', '<section id="v1-2-0"'],
      ['index.html', 'v1.2.1 — Previous Maintenance Release'],
    ];
    for (const [rel, needle] of historyNeedles) {
      const startBefore = before[rel].indexOf(needle);
      const startAfter = rendered[rel].indexOf(needle);
      assert.ok(startBefore >= 0 && startAfter >= 0);
      const endBefore = before[rel].indexOf('</section>', startBefore);
      const endAfter = rendered[rel].indexOf('</section>', startAfter);
      if (endBefore >= 0) {
        assert.equal(rendered[rel].slice(startAfter, endAfter), before[rel].slice(startBefore, endBefore));
      } else {
        const window = before[rel].slice(startBefore, startBefore + 700);
        assert.ok(rendered[rel].includes(window), `${rel}: historical block changed`);
      }
    }
    // Version-specific historical prose and the historical documentation date survive.
    assert.ok(rendered['documentation/index.html'].includes('OCR is not included in v1.3.0'));
    assert.ok(rendered['documentation/index.html'].includes('"datePublished": "2026-11-13"'));
    assert.ok(rendered['index.html'].includes('OCR is not included in v1.3.0'));
    assert.ok(rendered['index.html'].includes('prior to the v1.3.0 Mica Fluent Glass refresh'));
    assert.ok(rendered['changelog/index.html'].includes('v1.2.1 — Knowledge Graph Cleanup'));
  } finally {
    removeTempDir(dir);
  }
});

test('changelog generation preserves consecutive releases without silently reusing content', () => {
  const dir = copyPagesToTemp();
  try {
    const entry150 = { releaseNotes: RELEASE_NOTES_V150, tagCommit: TAG_COMMIT_V150 };
    const v150 = renderSite(dir, CANDIDATE_V150, { write: true, changelogEntry: entry150 });
    assert.equal(v150.written, true);
    const after150 = snapshotPages(dir);
    const changelog = after150['changelog/index.html'];
    assert.ok(changelog.includes('v1.5.0 (Latest)'));
    assert.ok(changelog.includes('v1.4.0 (Previous)'));
    assert.ok(changelog.includes('v1.3.0 (Previous)'));
    assert.ok(changelog.includes(TAG_COMMIT_V150));
    assert.ok(changelog.includes(TAG_COMMIT_V140));
    assert.ok(changelog.includes('71de783'));
    assert.equal((changelog.match(/<section id="v1-5-0"/g) || []).length, 1);
    assert.equal((changelog.match(/<section id="v1-4-0"/g) || []).length, 1);
    assert.equal((changelog.match(/<section id="v1-3-0"/g) || []).length, 1);
    assert.ok(after150['index.html'].includes(TAG_COMMIT_V150));
    assert.ok(after150['index.html'].includes(TAG_COMMIT_V140));

    const second = renderSite(dir, CANDIDATE_V150, { write: true, changelogEntry: entry150 });
    assert.equal(second.written, false);
    assert.deepEqual(snapshotPages(dir), after150);
  } finally {
    removeTempDir(dir);
  }
});

test('changelog generation never reuses previous-release prose and requires official highlights', () => {
  const dir = copyPagesToTemp();
  try {
    const entry = { releaseNotes: RELEASE_NOTES_V150, tagCommit: TAG_COMMIT_V150 };
    const before = snapshotPages(dir);
    const result = renderSite(dir, candidate, { write: true, changelogEntry: entry });
    assert.equal(result.written, true);
    const rendered = snapshotPages(dir);

    // New release entry is generated purely from the official notes and tag commit.
    const changelog = rendered['changelog/index.html'];
    const newStart = changelog.indexOf('<section id="v1-5-0"');
    const newEnd = changelog.indexOf('</section>', newStart);
    assert.ok(newStart >= 0 && newEnd > newStart);
    const newSection = changelog.slice(newStart, newEnd);
    assert.ok(newSection.includes('Next Release'));
    assert.ok(newSection.includes(TAG_COMMIT_V150));
    assert.ok(newSection.includes('New Feature:'));
    assert.ok(!newSection.includes(TAG_COMMIT_V140), 'new entry must not reuse the previous release commit');
    assert.ok(!newSection.includes('DOCX Support'), 'new entry must not reuse previous release prose');

    // Demoted previous release keeps its own values instead of the new release's marker values.
    const oldStart = changelog.indexOf('<section id="v1-4-0"');
    const oldEnd = changelog.indexOf('</section>', oldStart);
    const oldSection = changelog.slice(oldStart, oldEnd);
    assert.ok(oldSection.includes('v1.4.0 — DOCX Support'));
    assert.ok(oldSection.includes('datetime="2026-11-30"'));
    assert.ok(oldSection.includes('4,076,148 bytes'));
    assert.ok(oldSection.includes('ECHO.Knowledge_1.4.0_x64-setup.exe'));
    assert.ok(oldSection.includes(TAG_COMMIT_V140));
    assert.ok(!oldSection.includes('data-release-field='), 'demoted history must be static');
    assert.ok(!oldSection.includes(TAG_COMMIT_V150));

    // Homepage: new bullets from official notes; demoted entry keeps its bullets and commit.
    const homepage = rendered['index.html'];
    const listStart = homepage.indexOf('<div id="changelog" class="changelog-list">');
    const firstItemStart = homepage.indexOf('<div class="changelog-item', listStart);
    const secondItemStart = homepage.indexOf('<div class="changelog-item', firstItemStart + 1);
    const firstItem = homepage.slice(firstItemStart, secondItemStart);
    assert.ok(firstItem.includes('Next Release'));
    assert.ok(firstItem.includes(TAG_COMMIT_V150));
    assert.ok(firstItem.includes('New Feature'));
    assert.ok(!firstItem.includes(TAG_COMMIT_V140), 'homepage latest item must not reuse the previous commit');
    assert.ok(!firstItem.includes('DOCX Support'), 'homepage latest item must not reuse previous bullets');
    const rest = homepage.slice(secondItemStart);
    assert.ok(rest.includes(TAG_COMMIT_V140));

    for (const rel of PAGE_PATHS) {
      if (rel === 'changelog/index.html' || rel === 'index.html') continue;
      assert.notEqual(rendered[rel], before[rel], rel);
    }

    // Missing official highlights fail closed without writing any page.
    const fresh = copyPagesToTemp();
    try {
      const freshBefore = snapshotPages(fresh);
      assert.throws(
        () => renderSite(fresh, candidate, {
          write: true,
          changelogEntry: { releaseNotes: '## ECHO Knowledge v1.5.0 — Next Release\n\nNo highlight section here.\n', tagCommit: TAG_COMMIT_V150 },
        }),
        (error) => error instanceof ReleaseSyncError && /no parseable "### Highlights"/.test(error.message),
      );
      assert.deepEqual(snapshotPages(fresh), freshBefore, 'missing notes must not write any page');
    } finally {
      removeTempDir(fresh);
    }
  } finally {
    removeTempDir(dir);
  }
});

test('renderSite refuses invalid markers or mismatched contracts without partial writes', () => {
  const dir = copyPagesToTemp();
  try {
    const index = path.join(dir, 'index.html');
    const original = fs.readFileSync(index, 'utf8');
    fs.writeFileSync(index, original.replace('<body>', '<body>\n<span data-release-field="version">v1.3.0</span>'), 'utf8');
    const tampered = snapshotPages(dir);
    assert.throws(() => renderSite(dir, candidate, { write: true }), ReleaseSyncError);
    assert.deepEqual(snapshotPages(dir), tampered, 'no page may be written when validation fails');
    assert.equal(fs.readFileSync(index, 'utf8'), tampered['index.html']);

    // Restore and introduce a hard marker rendering error.
    fs.writeFileSync(index, original.replace('data-release-field="version"', 'data-release-field="unknown"'), 'utf8');
    const tampered2 = snapshotPages(dir);
    assert.throws(() => renderSite(dir, candidate, { write: true }), ReleaseSyncError);
    assert.deepEqual(snapshotPages(dir), tampered2);
  } finally {
    removeTempDir(dir);
  }
});

test('validateSite reports stale, conflicting, missing, and historical regressions with file/field context', () => {
  const dir = copyPagesToTemp();
  try {
    const mutate = (rel, fn) => {
      const file = path.join(dir, rel);
      fs.writeFileSync(file, fn(fs.readFileSync(file, 'utf8')), 'utf8');
    };
    const errorsFor = (mutator, pattern) => {
      const original = snapshotPages(dir);
      mutator();
      const result = validateSite(dir, baseline);
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((error) => pattern.test(error)), `expected ${pattern} in ${JSON.stringify(result.errors)}`);
      // restore
      for (const rel of PAGE_PATHS) fs.writeFileSync(path.join(dir, rel), original[rel], 'utf8');
    };

    errorsFor(
      () => mutate('index.html', (html) => html.replace(`>${baseline.installer.sha256}</span>`, `>${'0'.repeat(64)}</span>`)),
      /index\.html: displayed checksum at #checksum-value does not match manifest installer\.sha256/,
    );
    errorsFor(
      () => mutate('index.html', (html) => html.replace(`data-copy-text="${baseline.installer.sha256}"`, `data-copy-text="${'0'.repeat(64)}"`)),
      /index\.html: field="sha256-copy" attribute="data-copy-text" expected/,
    );
    errorsFor(
      () => mutate('index.html', (html) => html.replace('data-release-field="version"', 'data-bogus="version"')),
      /index\.html: field="version" expected 21 marker\(s\), found 20/,
    );
    errorsFor(
      () => mutate('documentation/index.html', (html) => html.replace(/"datePublished": "2026-11-13"/, '"datePublished": "2026-11-29"')),
      /documentation\/index\.html: historical TechArticle datePublished "2026-11-13" must be preserved/,
    );
    errorsFor(
      () => mutate('changelog/index.html', (html) => html.replace('https://github.com/dharunram-lgtm/Echo_Knowledge/releases/tag/v1.2.1', 'https://example.com/gone')),
      /changelog\/index\.html: historical section "v1-2-1"/,
    );
    errorsFor(
      () => mutate('index.html', (html) => html.replace(/"softwareVersion": "1\.4\.0"/, '"softwareVersion": "1.2.0"')),
      /index\.html: JSON-LD SoftwareApplication\.softwareVersion expected "1\.4\.0", actual "1\.2\.0"/,
    );
    errorsFor(
      () => mutate('privacy/index.html', (html) => html.replace('Privacy &amp; Security · v1.4.0</span>', 'Privacy &amp; Security · v1.2.9</span>')),
      /privacy\/index\.html: field="version" expected "Privacy & Security · v1\.4\.0", actual "Privacy & Security · v1\.2\.9"/,
    );
  } finally {
    removeTempDir(dir);
  }
});

test('validateSite rejects invalid manifests before reading pages', () => {
  const bad = cloneManifest();
  bad.source.repository = 'other/repo';
  const result = validateSite(REPO_ROOT, bad);
  assert.equal(result.ok, false);
  assert.equal(result.pages, 0);
  assert.ok(result.errors.every((error) => error.startsWith('manifest:')));
});
