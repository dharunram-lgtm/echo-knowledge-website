import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  CANDIDATE_V140,
  RELEASE_NOTES_V140,
  TAG_COMMIT_V140,
  PAGE_PATHS,
  REPO_ROOT,
  readBaseline,
  removeTempDir,
  snapshotPages,
} from './helpers.mjs';
import {
  AUTOMATION_AUTHOR,
  DELIVERY_ALLOWED_FILES,
  WEBSITE_REPOSITORY,
  assertAllowedChangedFiles,
  buildDeliveryPlan,
  buildPullRequestBody,
  createGitHubClient,
  deriveBranchName,
  derivePrTitle,
  escapeMarkdown,
  gitBlobSha,
  inspectExistingAutomationBranch,
  isAllowedReleaseFile,
  loadAndValidatePlanArtifacts,
  publishReleaseDelivery,
  resolvePlanOutputDirectory,
  writePlanArtifacts,
} from '../../scripts/lib/release-delivery.mjs';
import { API_BASE } from '../../scripts/lib/release-remote.mjs';
import { ReleaseSyncError } from '../../scripts/lib/release-core.mjs';

const SYNC = path.join(REPO_ROOT, 'scripts', 'sync-release.mjs');
const BASE_SHA = '1'.repeat(40);
const BASE_TREE_SHA = '2'.repeat(40);
const CREATED_COMMIT_SHA = '3'.repeat(40);
const CREATED_TREE_SHA = '4'.repeat(40);
const EXISTING_HEAD_SHA = '5'.repeat(40);
const EXISTING_TREE_SHA = '6'.repeat(40);
const VERIFICATION_140 = {
  bytes: CANDIDATE_V140.installer.sizeBytes,
  sha256: CANDIDATE_V140.installer.sha256,
  digestChecked: true,
};
const REGRESSION_PASS = {
  status: 'PASS',
  command: 'node --test tests/release-sync/*.test.mjs',
  tests: 60,
  passed: 60,
  failed: 0,
};

function createSiteTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erse-delivery-site-'));
  for (const rel of [...PAGE_PATHS, 'data/release.json']) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), dest);
  }
  return dir;
}

function makePlan(siteRoot, candidateManifest = CANDIDATE_V140) {
  return buildDeliveryPlan({
    siteRoot,
    localManifest: readBaseline(),
    candidateManifest,
    verification: VERIFICATION_140,
    regressionTests: REGRESSION_PASS,
    changelogEntry: { releaseNotes: RELEASE_NOTES_V140, tagCommit: TAG_COMMIT_V140 },
  });
}

function readAllowedFiles(siteRoot) {
  const files = {};
  for (const rel of DELIVERY_ALLOWED_FILES) files[rel] = fs.readFileSync(path.join(siteRoot, rel), 'utf8');
  return files;
}

function readMockBaseFiles(siteRoot) {
  return {
    ...readAllowedFiles(siteRoot),
    'script.js': fs.readFileSync(path.join(REPO_ROOT, 'script.js'), 'utf8'),
  };
}

function writeArtifacts(siteRoot, planResult = makePlan(siteRoot)) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'erse-delivery-artifacts-'));
  const planDir = path.join(parent, 'plan');
  writePlanArtifacts({ outDir: planDir, planResult });
  return { parent, planDir };
}

function setupDelivery() {
  const site = createSiteTemp();
  const planResult = makePlan(site);
  const { parent, planDir } = writeArtifacts(site, planResult);
  const validated = loadAndValidatePlanArtifacts({ planDir, siteRoot: site });
  const baseFiles = readMockBaseFiles(site);
  return { site, parent, planDir, planResult, validated, baseFiles };
}

function cleanupDelivery(ctx) {
  removeTempDir(ctx.site);
  removeTempDir(ctx.parent);
}

function cleanupSite(site) {
  removeTempDir(site);
}

function responseJson(data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeTreeEntries(files) {
  const entries = Object.entries(files).map(([filePath, content]) => ({
    path: filePath,
    mode: '100644',
    type: 'blob',
    sha: gitBlobSha(content),
  }));
  // Real recursive Git trees also list directories, whose SHA changes when any
  // file inside them changes.
  const dirs = new Map();
  for (const filePath of Object.keys(files)) {
    const parts = filePath.split('/');
    if (parts.length === 1) continue;
    const dir = parts.slice(0, -1).join('/');
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(filePath);
  }
  for (const [dir, children] of [...dirs].sort(([a], [b]) => a.localeCompare(b))) {
    const listing = children.sort().map((filePath) => `${filePath}:${gitBlobSha(files[filePath])}`).join('\n');
    entries.push({ path: dir, mode: '040000', type: 'tree', sha: gitBlobSha(listing) });
  }
  return entries;
}

function makeApiCommit({
  sha,
  treeSha,
  parentShas,
  message,
  author = { name: 'Test User', email: 'test@example.com' },
  committer = author,
}) {
  return {
    sha,
    tree: { sha: treeSha },
    parents: parentShas.map((parentSha) => ({ sha: parentSha })),
    message,
    author,
    committer,
  };
}

function makeApiPr(number, branch = deriveBranchName(CANDIDATE_V140.release.version)) {
  return {
    number,
    state: 'open',
    base: { ref: 'main' },
    head: { ref: branch, repo: { full_name: WEBSITE_REPOSITORY } },
    html_url: `https://github.com/${WEBSITE_REPOSITORY}/pull/${number}`,
  };
}

function makeExistingBranch({ baseFiles, planResult, overrides = {}, commitOverrides = {} }) {
  const files = { ...baseFiles };
  for (const rel of planResult.plan.changedFiles) files[rel] = planResult.proposed[rel];
  for (const [rel, content] of Object.entries(overrides)) files[rel] = content;
  const commit = makeApiCommit({
    sha: EXISTING_HEAD_SHA,
    treeSha: EXISTING_TREE_SHA,
    parentShas: [BASE_SHA],
    message: derivePrTitle(CANDIDATE_V140),
    author: AUTOMATION_AUTHOR,
    committer: AUTOMATION_AUTHOR,
    ...commitOverrides,
  });
  return {
    headSha: EXISTING_HEAD_SHA,
    commit,
    entries: makeTreeEntries(files),
  };
}

function createGitHubMock({
  baseFiles,
  existingBranch = null,
  openPrs = [],
  paginatedPrs = false,
  failRequest = null,
}) {
  const requests = [];
  const baseCommit = makeApiCommit({
    sha: BASE_SHA,
    treeSha: BASE_TREE_SHA,
    parentShas: [],
    message: 'baseline',
  });
  const prefix = `/repos/${WEBSITE_REPOSITORY}`;

  async function fetchImpl(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const pathAndQuery = url.startsWith(API_BASE) ? url.slice(API_BASE.length) : url;
    const entry = {
      method,
      url,
      pathAndQuery,
      headers: options.headers || {},
      body: options.body ? JSON.parse(options.body) : null,
    };
    requests.push(entry);
    if (failRequest) {
      const override = await failRequest(entry);
      if (override) return override;
    }
    if (!pathAndQuery.startsWith(prefix)) {
      return responseJson({ message: 'unexpected repository' }, { status: 500 });
    }
    const rest = pathAndQuery.slice(prefix.length);

    if (method === 'GET' && rest === '/git/ref/heads/main') {
      return responseJson({ ref: 'refs/heads/main', object: { sha: BASE_SHA } });
    }
    if (method === 'GET' && rest === `/git/commits/${BASE_SHA}`) return responseJson(baseCommit);
    if (method === 'GET' && rest === `/git/trees/${BASE_TREE_SHA}?recursive=1`) {
      return responseJson({ sha: BASE_TREE_SHA, tree: makeTreeEntries(baseFiles), truncated: false });
    }
    const branchMatch = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
    if (method === 'GET' && branchMatch) {
      const branch = branchMatch[1];
      if (existingBranch && branch === deriveBranchName(CANDIDATE_V140.release.version)) {
        return responseJson({ ref: `refs/heads/${branch}`, object: { sha: existingBranch.headSha } });
      }
      return responseJson({ message: 'Not Found' }, { status: 404 });
    }
    if (method === 'GET' && existingBranch && rest === `/git/commits/${existingBranch.headSha}`) {
      return responseJson(existingBranch.commit);
    }
    if (method === 'GET' && existingBranch && rest === `/git/trees/${existingBranch.commit.tree.sha}?recursive=1`) {
      return responseJson({ sha: existingBranch.commit.tree.sha, tree: existingBranch.entries, truncated: false });
    }
    if (method === 'POST' && rest === '/git/trees') return responseJson({ sha: CREATED_TREE_SHA });
    if (method === 'POST' && rest === '/git/commits') return responseJson({ sha: CREATED_COMMIT_SHA });
    if (method === 'POST' && rest === '/git/refs') {
      return responseJson({ ref: entry.body.ref, object: { sha: entry.body.sha } });
    }
    if (method === 'GET' && rest.startsWith('/pulls?')) {
      return responseJson(openPrs, {
        headers: paginatedPrs
          ? { link: `<${API_BASE}${prefix}/pulls?page=2>; rel="next"` }
          : {},
      });
    }
    if (method === 'POST' && rest === '/pulls') {
      const pr = {
        number: 101,
        state: 'open',
        html_url: `https://github.com/${WEBSITE_REPOSITORY}/pull/101`,
        base: { ref: entry.body.base },
        head: { ref: entry.body.head },
      };
      return responseJson(pr);
    }
    const patchMatch = /^\/pulls\/(\d+)$/.exec(rest);
    if (method === 'PATCH' && patchMatch) {
      const number = Number(patchMatch[1]);
      return responseJson({
        number,
        state: 'open',
        html_url: `https://github.com/${WEBSITE_REPOSITORY}/pull/${number}`,
      });
    }
    return responseJson({ message: `unexpected request ${method} ${rest}` }, { status: 500 });
  }

  return { fetchImpl, requests };
}

test('delivery boundaries allow only the manifest and seven static pages', () => {
  assert.equal(isAllowedReleaseFile('data/release.json'), true);
  for (const rel of PAGE_PATHS) assert.equal(isAllowedReleaseFile(rel), true);
  for (const rel of [
    'script.js',
    'styles.css',
    'sitemap.xml',
    'robots.txt',
    'README.md',
    '.github/workflows/deploy-pages.yml',
    'assets/image.png',
    'features/other/index.html',
  ]) {
    assert.equal(isAllowedReleaseFile(rel), false, rel);
  }
  assert.deepEqual(assertAllowedChangedFiles(['data/release.json', ...PAGE_PATHS]), [
    'data/release.json',
    ...PAGE_PATHS,
  ]);
  const invalid = [
    [],
    ['index.html'],
    ['data/release.json', 'script.js'],
    ['data/release.json', 'styles.css'],
    ['data/release.json', 'index.html', 'index.html'],
    ['data/release.json', 'data\\release.json'],
    ['data/release.json', '../outside.html'],
    ['data/release.json', '/abs/path.html'],
    ['data/release.json', 'data/release.json\0'],
  ];
  for (const files of invalid) {
    assert.throws(() => assertAllowedChangedFiles(files), ReleaseSyncError, JSON.stringify(files));
  }
  assert.equal(deriveBranchName('1.4.0'), 'automation/echo-release-v1.4.0');
  assert.equal(deriveBranchName('1.10.0'), 'automation/echo-release-v1.10.0');
  assert.throws(() => deriveBranchName('1.4.0-beta.1'), ReleaseSyncError);
  assert.equal(derivePrTitle(CANDIDATE_V140), 'chore(release): sync ECHO Knowledge v1.4.0');
});

test('delivery plan is isolated, includes all allowed targets, and preserves history and the repo', () => {
  const site = createSiteTemp();
  const repoPagesBefore = snapshotPages(REPO_ROOT);
  const repoManifestBefore = fs.readFileSync(path.join(REPO_ROOT, 'data', 'release.json'));
  try {
    const baseChangelog = fs.readFileSync(path.join(site, 'changelog', 'index.html'), 'utf8');
    const planResult = makePlan(site);
    assert.equal(planResult.status, 'update');
    const { plan, proposed } = planResult;
    assert.equal(plan.branch, 'automation/echo-release-v1.4.0');
    assert.equal(plan.prTitle, 'chore(release): sync ECHO Knowledge v1.4.0');
    assert.equal(plan.changedFiles[0], 'data/release.json');
    assert.deepEqual([...plan.changedFiles].sort(), [...DELIVERY_ALLOWED_FILES].sort());
    assert.equal(plan.checks.synchronizedPages, 7);
    assert.equal(plan.checks.idempotent, true);
    assert.equal(plan.checks.boundaryEnforced, true);
    for (const rel of PAGE_PATHS) {
      assert.match(proposed[rel], /1\.4\.0/, rel);
    }
    const indexHtml = proposed['index.html'];
    assert.ok(indexHtml.includes(CANDIDATE_V140.installer.sha256));
    assert.ok(indexHtml.includes('ECHO.Knowledge_1.4.0_x64-setup.exe'));
    assert.ok(!indexHtml.includes(readBaseline().installer.sha256));
    assert.ok(indexHtml.includes(`data-copy-text="${CANDIDATE_V140.installer.sha256}"`));
    assert.ok(proposed['data/release.json'].includes('"tag": "v1.4.0"'));
    const historyStart = '<!-- Release v1.2.1 (Historical) -->';
    const historyEnd = '<div class="page-cta glass-elevated">';
    assert.ok(baseChangelog.includes(historyStart) && baseChangelog.includes(historyEnd));
    const baseHistory = baseChangelog.slice(baseChangelog.indexOf(historyStart), baseChangelog.indexOf(historyEnd));
    const proposedChangelog = proposed['changelog/index.html'];
    const proposedHistory = proposedChangelog.slice(proposedChangelog.indexOf(historyStart), proposedChangelog.indexOf(historyEnd));
    assert.equal(proposedHistory, baseHistory);
    assert.match(proposed['index.html'], /v1\.2\.1 [—–-] Previous Maintenance Release/);
    assert.deepEqual(snapshotPages(REPO_ROOT), repoPagesBefore);
    assert.deepEqual(fs.readFileSync(path.join(REPO_ROOT, 'data', 'release.json')), repoManifestBefore);
  } finally {
    cleanupSite(site);
  }
});

test('delivery plan handles no-change and rejects downgrade, ambiguous metadata, and bad verification', () => {
  const site = createSiteTemp();
  const baseline = readBaseline();
  const baselineVerification = {
    bytes: baseline.installer.sizeBytes,
    sha256: baseline.installer.sha256,
    digestChecked: true,
  };
  try {
    const noChange = buildDeliveryPlan({
      siteRoot: site,
      localManifest: baseline,
      candidateManifest: baseline,
      verification: baselineVerification,
      regressionTests: REGRESSION_PASS,
    });
    assert.equal(noChange.status, 'no_change');
    assert.deepEqual(noChange.proposed, {});
    assert.equal(noChange.plan.branch, null);
    assert.equal(noChange.plan.prTitle, null);
    assert.equal(noChange.plan.prBody, null);
    assert.equal(noChange.plan.verification, null);
    assert.deepEqual(noChange.plan.changedFiles, []);

    assert.throws(() => buildDeliveryPlan({
      siteRoot: site,
      localManifest: CANDIDATE_V140,
      candidateManifest: baseline,
      verification: baselineVerification,
      regressionTests: REGRESSION_PASS,
    }), /Refusing downgrade/);

    const ambiguous = structuredClone(CANDIDATE_V140);
    ambiguous.release.title = 'Different Title';
    assert.throws(() => buildDeliveryPlan({
      siteRoot: site,
      localManifest: CANDIDATE_V140,
      candidateManifest: ambiguous,
      verification: VERIFICATION_140,
      regressionTests: REGRESSION_PASS,
    }), /same stable version/);

    assert.throws(() => buildDeliveryPlan({
      siteRoot: site,
      localManifest: baseline,
      candidateManifest: CANDIDATE_V140,
      verification: { ...VERIFICATION_140, sha256: '0'.repeat(64) },
      regressionTests: REGRESSION_PASS,
    }), /does not match candidate installer|does not match candidate/);

    assert.throws(() => buildDeliveryPlan({
      siteRoot: site,
      localManifest: baseline,
      candidateManifest: CANDIDATE_V140,
      verification: { ...VERIFICATION_140, bytes: 123 },
      regressionTests: REGRESSION_PASS,
    }), /does not match candidate installer/);

    assert.throws(() => buildDeliveryPlan({
      siteRoot: site,
      localManifest: baseline,
      candidateManifest: CANDIDATE_V140,
      verification: VERIFICATION_140,
      regressionTests: { status: 'FAIL', tests: 60, passed: 59, failed: 1 },
    }), /Regression test result must be a passing run/);

    // Failed plans never modified the source site copy.
    assert.equal(fs.readFileSync(path.join(site, 'index.html'), 'utf8'), fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8'));
  } finally {
    cleanupSite(site);
  }
});

test('plan artifacts are written outside the repository and independently revalidated', () => {
  const site = createSiteTemp();
  try {
    const planResult = makePlan(site);
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'erse-delivery-artifacts-'));
    try {
      const outDir = path.join(parent, 'new-plan-dir');
      const written = writePlanArtifacts({ outDir, planResult });
      assert.equal(written, outDir);
      for (const rel of ['plan.json', 'report.txt', 'candidate/release.json', 'pr-body.md', 'proposed/data/release.json', ...PAGE_PATHS.map((p) => `proposed/${p}`)]) {
        assert.ok(fs.existsSync(path.join(outDir, rel)), rel);
      }
      const planJsonText = fs.readFileSync(path.join(outDir, 'plan.json'), 'utf8');
      const prBodyText = fs.readFileSync(path.join(outDir, 'pr-body.md'), 'utf8');
      const reportText = fs.readFileSync(path.join(outDir, 'report.txt'), 'utf8');
      for (const text of [planJsonText, prBodyText, reportText]) {
        assert.ok(!text.includes(site), 'artifact must not include temp site path');
        assert.ok(!text.includes('GITHUB_TOKEN'));
      }
      assert.match(reportText, /PR description preview/);
      assert.match(prBodyText, /\| Version \| `1\.3\.0` \| `1\.4\.0` \|/);

      const validated = loadAndValidatePlanArtifacts({ planDir: outDir, siteRoot: site });
      assert.equal(validated.plan.status, 'update');
      assert.equal(validated.idempotent, true);
      assert.equal(validated.validation.ok, true);
      assert.ok(validated.proposed['index.html'].includes(CANDIDATE_V140.installer.sha256));

      // Existing non-empty directories are refused without modifying them.
      assert.throws(() => writePlanArtifacts({ outDir, planResult }), /new or empty/);

      // No-change artifacts contain no proposed tree or PR body preview.
      const baseline = readBaseline();
      const noChange = buildDeliveryPlan({
        siteRoot: site,
        localManifest: baseline,
        candidateManifest: baseline,
        verification: {
          bytes: baseline.installer.sizeBytes,
          sha256: baseline.installer.sha256,
          digestChecked: true,
        },
        regressionTests: REGRESSION_PASS,
      });
      const noChangeDir = path.join(parent, 'no-change');
      writePlanArtifacts({ outDir: noChangeDir, planResult: noChange });
      assert.ok(fs.existsSync(path.join(noChangeDir, 'plan.json')));
      assert.ok(fs.existsSync(path.join(noChangeDir, 'report.txt')));
      assert.ok(fs.existsSync(path.join(noChangeDir, 'candidate', 'release.json')));
      assert.equal(fs.existsSync(path.join(noChangeDir, 'proposed')), false);
      assert.equal(fs.existsSync(path.join(noChangeDir, 'pr-body.md')), false);
      const loadedNoChange = loadAndValidatePlanArtifacts({ planDir: noChangeDir, siteRoot: site });
      assert.equal(loadedNoChange.plan.status, 'no_change');
      assert.deepEqual(loadedNoChange.proposed, {});
    } finally {
      removeTempDir(parent);
    }

    // Inside-repository paths are refused before anything is created.
    const inside = path.join(REPO_ROOT, 'plan-artifact-should-not-exist');
    assert.throws(() => resolvePlanOutputDirectory(inside), /inside the website repository/);
    assert.throws(() => writePlanArtifacts({ outDir: inside, planResult }), /inside the website repository/);
    assert.equal(fs.existsSync(inside), false);
  } finally {
    cleanupSite(site);
  }
});

test('tampered or stale plan artifacts are rejected before delivery', () => {
  const site = createSiteTemp();
  try {
    const planResult = makePlan(site);
    const { parent, planDir } = writeArtifacts(site, planResult);
    try {
      assert.equal(loadAndValidatePlanArtifacts({ planDir, siteRoot: site }).plan.status, 'update');

      const copyPlan = (name, mutate) => {
        const target = path.join(parent, name);
        fs.cpSync(planDir, target, { recursive: true });
        mutate(target);
        return target;
      };
      const readPlan = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
      const writePlan = (dir, plan) => fs.writeFileSync(path.join(dir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`, 'utf8');

      const tamperedPage = copyPlan('tampered-page', (dir) => {
        fs.appendFileSync(path.join(dir, 'proposed', 'index.html'), '\n<!-- tampered -->\n', 'utf8');
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: tamperedPage, siteRoot: site }), /does not match the deterministic rendered content/);

      const extraProposed = copyPlan('extra-proposed', (dir) => {
        fs.mkdirSync(path.join(dir, 'proposed', 'assets'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'proposed', 'assets', 'evil.png'), 'x', 'utf8');
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: extraProposed, siteRoot: site }), /unexpected file outside the allowed release-sync set/);

      const unexpectedChanged = copyPlan('unexpected-changed', (dir) => {
        const plan = readPlan(dir);
        plan.changedFiles = [...plan.changedFiles, 'styles.css'].sort();
        writePlan(dir, plan);
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: unexpectedChanged, siteRoot: site }), /Unexpected changed file outside the allowed release-sync set: styles\.css/);

      const wrongVerification = copyPlan('wrong-verification', (dir) => {
        const plan = readPlan(dir);
        plan.verification.sha256 = 'A'.repeat(64);
        writePlan(dir, plan);
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: wrongVerification, siteRoot: site }), /SHA-256 does not match candidate manifest/);

      const wrongStatus = copyPlan('wrong-status', (dir) => {
        const plan = readPlan(dir);
        plan.status = 'no_change';
        writePlan(dir, plan);
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: wrongStatus, siteRoot: site }), /does not match manifest comparison/);

      const missingProposed = copyPlan('missing-proposed', (dir) => {
        fs.unlinkSync(path.join(dir, 'proposed', 'privacy', 'index.html'));
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: missingProposed, siteRoot: site }), /do not match changedFiles/);

      const wrongSyncCount = copyPlan('wrong-sync-count', (dir) => {
        const plan = readPlan(dir);
        plan.checks.synchronizedPages = 6;
        writePlan(dir, plan);
      });
      assert.throws(() => loadAndValidatePlanArtifacts({ planDir: wrongSyncCount, siteRoot: site }), /synchronizedPages count does not match/);

      const staleSite = createSiteTemp();
      try {
        fs.copyFileSync(path.join(REPO_ROOT, 'data', 'release.json'), path.join(staleSite, 'data', 'release.json'));
        fs.writeFileSync(path.join(staleSite, 'data', 'release.json'), `${JSON.stringify(CANDIDATE_V140, null, 2)}\n`, 'utf8');
        assert.throws(() => loadAndValidatePlanArtifacts({ planDir, siteRoot: staleSite }), /base manifest does not match/);
      } finally {
        cleanupSite(staleSite);
      }
    } finally {
      removeTempDir(parent);
    }
  } finally {
    cleanupSite(site);
  }
});

test('PR body includes release metadata, verification, validation, and escapes injected warnings', () => {
  const html = buildPullRequestBody({
    localManifest: readBaseline(),
    candidateManifest: CANDIDATE_V140,
    changedFiles: DELIVERY_ALLOWED_FILES,
    verification: VERIFICATION_140,
    regressionTests: REGRESSION_PASS,
    warnings: ['Review <script>alert(1)</script> [click](https://evil.example) `tick`'],
  });
  assert.match(html, /\| Field \| Previous \| New \|/);
  assert.match(html, /\| Version \| `1\.3\.0` \| `1\.4\.0` \|/);
  assert.match(html, /\| Official tag \| `v1\.3\.0` \| `v1\.4\.0` \|/);
  assert.match(html, /\| Release title \| UI Improvements &amp; Fluent Design \| DOCX Support \|/);
  assert.match(html, /\| Published \(UTC\) \| `2026-11-29T09:02:34Z` \| `2026-11-30T13:40:36Z` \|/);
  assert.match(html, /Installer filename/);
  assert.match(html, /ECHO\.Knowledge_1\.4\.0_x64-setup\.exe/);
  assert.match(html, /Windows x64/);
  assert.match(html, /4076148 bytes/);
  assert.ok(html.includes(CANDIDATE_V140.installer.sha256));
  assert.match(html, /Files changed: 8/);
  assert.match(html, /Synchronized pages: 7 of 7/);
  assert.match(html, /Official GitHub digest compared: yes/);
  assert.match(html, /Historical-content preservation: \*\*PASS\*\*/);
  assert.match(html, /Static no-JS content: \*\*PASS\*\*/);
  assert.match(html, /JSON-LD: \*\*PASS\*\*/);
  assert.match(html, /Regression tests: \*\*PASS\*\* — 60 passed, 0 failed/);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert\\(1\\)&lt;/script&gt;'));
  assert.ok(!html.includes('[click](https://evil.example)'));
  assert.ok(html.includes('\\[click\\]\\(https://evil\\.example\\)'));
  assert.ok(!html.includes('`tick`'));
  assert.ok(!html.includes('/tmp/'));
  assert.ok(!html.includes('ghp_'));
  assert.ok(!escapeMarkdown('[x](y) <b> `z`').includes('[x](y)'));
  assert.ok(!escapeMarkdown('[x](y) <b> `z`').includes('<b>'));
});

test('publishing creates one deterministic branch and pull request without touching main', async () => {
  const ctx = setupDelivery();
  const token = 'ghp_delivery_secret_token_value_123';
  try {
    const mock = createGitHubMock({ baseFiles: ctx.baseFiles });
    const result = await publishReleaseDelivery({
      validated: ctx.validated,
      token,
      siteRoot: ctx.site,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.status, 'created_pr');
    assert.equal(result.branch, 'automation/echo-release-v1.4.0');
    assert.equal(result.branchCreated, true);
    assert.equal(result.commitSha, CREATED_COMMIT_SHA);
    assert.equal(result.prNumber, 101);

    for (const request of mock.requests) {
      assert.equal(request.headers.Authorization, `Bearer ${token}`);
    }
    const writes = mock.requests.filter((request) => request.method !== 'GET');
    assert.ok(writes.length >= 4);
    for (const write of writes) {
      assert.equal(write.method, 'POST');
      assert.ok([
        '/git/trees',
        '/git/commits',
        '/git/refs',
        '/pulls',
      ].some((suffix) => write.pathAndQuery.endsWith(suffix)));
    }
    assert.equal(mock.requests.some((request) => request.method === 'PATCH' || request.method === 'DELETE'), false);
    assert.equal(mock.requests.some((request) => /\/merges|\/deployments|\/releases/.test(request.pathAndQuery)), false);

    const treePost = writes.find((request) => request.pathAndQuery.endsWith('/git/trees'));
    assert.equal(treePost.body.base_tree, BASE_TREE_SHA);
    assert.deepEqual(treePost.body.tree.map((entry) => entry.path).sort(), [...DELIVERY_ALLOWED_FILES].sort());
    assert.ok(treePost.body.tree.every((entry) => entry.mode === '100644' && entry.type === 'blob'));
    for (const entry of treePost.body.tree) {
      assert.equal(entry.content, ctx.validated.proposed[entry.path]);
    }
    assert.equal(treePost.body.tree.find((entry) => entry.path === 'data/release.json').content, fs.readFileSync(path.join(ctx.planDir, 'candidate', 'release.json'), 'utf8'));

    const commitPost = writes.find((request) => request.pathAndQuery.endsWith('/git/commits'));
    assert.deepEqual(commitPost.body.parents, [BASE_SHA]);
    assert.equal(commitPost.body.message, 'chore(release): sync ECHO Knowledge v1.4.0');
    assert.equal(commitPost.body.author.email, AUTOMATION_AUTHOR.email);
    assert.equal(commitPost.body.committer.email, AUTOMATION_AUTHOR.email);

    const refPost = writes.find((request) => request.pathAndQuery.endsWith('/git/refs'));
    assert.equal(refPost.body.ref, 'refs/heads/automation/echo-release-v1.4.0');
    assert.equal(refPost.body.sha, CREATED_COMMIT_SHA);
    assert.ok(!refPost.body.ref.includes('refs/heads/main'));

    const prPost = writes.find((request) => request.pathAndQuery.endsWith('/pulls'));
    assert.equal(prPost.body.title, 'chore(release): sync ECHO Knowledge v1.4.0');
    assert.equal(prPost.body.head, 'automation/echo-release-v1.4.0');
    assert.equal(prPost.body.base, 'main');
    assert.equal(prPost.body.draft, false);
    assert.match(prPost.body.body, /Previous/);
    assert.match(prPost.body.body, /v1\.3\.0/);
    assert.match(prPost.body.body, /v1\.4\.0/);
    assert.ok(prPost.body.body.includes(CANDIDATE_V140.installer.sha256));
    assert.ok(!prPost.body.body.includes(token));
    assert.ok(!JSON.stringify(writes.map((request) => request.body)).includes(token));
    assert.ok(!JSON.stringify(writes.map((request) => request.body)).includes(ctx.site));

    // Publishing never modified the local checkout either.
    assert.equal(fs.readFileSync(path.join(ctx.site, 'index.html'), 'utf8'), fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8'));
  } finally {
    cleanupDelivery(ctx);
  }
});

test('no-change delivery returns immediately with zero GitHub API requests', async () => {
  let called = false;
  const result = await publishReleaseDelivery({
    validated: { plan: { status: 'no_change' }, proposed: {} },
    token: 'unused-token-value',
    fetchImpl: async () => {
      called = true;
      throw new Error('fetch must not be called');
    },
  });
  assert.deepEqual(result, { status: 'no_change' });
  assert.equal(called, false);
});

test('existing verified automation branch is reused and its single open PR is updated', async () => {
  const ctx = setupDelivery();
  const token = 'ghp_delivery_secret_token_value_456';
  try {
    const existingBranch = makeExistingBranch({ baseFiles: ctx.baseFiles, planResult: ctx.planResult });
    const mock = createGitHubMock({
      baseFiles: ctx.baseFiles,
      existingBranch,
      openPrs: [makeApiPr(77)],
    });
    const result = await publishReleaseDelivery({
      validated: ctx.validated,
      token,
      siteRoot: ctx.site,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.status, 'updated_pr');
    assert.equal(result.branchCreated, false);
    assert.equal(result.commitSha, EXISTING_HEAD_SHA);
    assert.equal(result.prNumber, 77);
    assert.equal(mock.requests.some((request) => request.method === 'POST'), false);
    const patches = mock.requests.filter((request) => request.method === 'PATCH');
    assert.equal(patches.length, 1);
    assert.equal(patches[0].pathAndQuery, `/repos/${WEBSITE_REPOSITORY}/pulls/77`);
    assert.equal(patches[0].body.title, 'chore(release): sync ECHO Knowledge v1.4.0');
    assert.ok(patches[0].body.body.includes(CANDIDATE_V140.installer.sha256));
    assert.ok(!patches[0].body.body.includes(token));
  } finally {
    cleanupDelivery(ctx);
  }
});

function inspectBranch({ ctx, existingBranch }) {
  const branch = deriveBranchName(CANDIDATE_V140.release.version);
  const baseTree = { sha: BASE_TREE_SHA, entries: makeTreeEntries(ctx.baseFiles) };
  // The real client normalizes API commits to string parent SHAs and treeSha.
  const api = existingBranch.commit;
  const commit = {
    sha: api.sha,
    treeSha: api.tree.sha,
    parents: api.parents.map((parent) => parent.sha),
    message: api.message,
    author: api.author,
    committer: api.committer,
  };
  const client = {
    async getRef() { return { ref: `refs/heads/${branch}`, sha: existingBranch.headSha }; },
    async getCommit() { return commit; },
    async getTree(sha) { return sha === BASE_TREE_SHA ? baseTree : { sha, entries: existingBranch.entries }; },
  };
  return inspectExistingAutomationBranch(client, {
    baseSha: BASE_SHA,
    baseTree,
    branch,
    changedFiles: ctx.planResult.plan.changedFiles,
    proposed: ctx.planResult.proposed,
    expectedMessage: derivePrTitle(CANDIDATE_V140),
  });
}

test('branch reuse accepts allowed file changes even when directory tree SHAs differ', async () => {
  const ctx = setupDelivery();
  try {
    const existingBranch = makeExistingBranch({ baseFiles: ctx.baseFiles, planResult: ctx.planResult });
    const dirSha = (entries, dir) => entries.find((entry) => entry.path === dir).sha;
    const baseEntries = makeTreeEntries(ctx.baseFiles);
    // Realistic fixture: the changelog directory SHA changes because an allowed
    // page inside it changed, while the directory entry itself is not a file.
    assert.notEqual(dirSha(baseEntries, 'changelog'), dirSha(existingBranch.entries, 'changelog'));
    assert.ok(existingBranch.entries.some((entry) => entry.type === 'tree'));
    const result = await inspectBranch({ ctx, existingBranch });
    assert.equal(result.exists, true);
    assert.equal(result.headSha, EXISTING_HEAD_SHA);
  } finally {
    cleanupDelivery(ctx);
  }
});

test('branch reuse still rejects an unexpected file change next to changed directories', async () => {
  const ctx = setupDelivery();
  try {
    const existingBranch = makeExistingBranch({
      baseFiles: ctx.baseFiles,
      planResult: ctx.planResult,
      overrides: { 'script.js': 'tampered script content' },
    });
    await assert.rejects(
      () => inspectBranch({ ctx, existingBranch }),
      /unexpected modifications outside the allowed release-sync set \(script\.js\)/,
    );
  } finally {
    cleanupDelivery(ctx);
  }
});

test('branch reuse still rejects an unexpected added file inside a changed directory', async () => {
  const ctx = setupDelivery();
  try {
    const existingBranch = makeExistingBranch({
      baseFiles: ctx.baseFiles,
      planResult: ctx.planResult,
      overrides: { 'features/evil.html': 'unexpected file' },
    });
    await assert.rejects(
      () => inspectBranch({ ctx, existingBranch }),
      /unexpected modifications outside the allowed release-sync set \(features\/evil\.html\)/,
    );
  } finally {
    cleanupDelivery(ctx);
  }
});

test('an existing open PR causes zero remote write requests', async () => {
  const ctx = setupDelivery();
  const token = 'ghp_delivery_secret_token_value_321';
  try {
    // No automation branch exists, but an open PR claims that branch name.
    const mock = createGitHubMock({
      baseFiles: ctx.baseFiles,
      existingBranch: null,
      openPrs: [makeApiPr(77)],
    });
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: mock.fetchImpl }),
      /open pull request already exists.*automation branch is missing/,
    );
    assert.equal(mock.requests.some((request) => request.method !== 'GET'), false);
  } finally {
    cleanupDelivery(ctx);
  }
});

test('duplicate PRs, paginated PR lists, unexpected branch state, and stale remote base fail closed', async () => {
  const ctx = setupDelivery();
  const token = 'ghp_delivery_secret_token_value_789';
  const existingBranch = makeExistingBranch({ baseFiles: ctx.baseFiles, planResult: ctx.planResult });
  try {
    const duplicateMock = createGitHubMock({
      baseFiles: ctx.baseFiles,
      existingBranch,
      openPrs: [makeApiPr(77), makeApiPr(78)],
    });
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: duplicateMock.fetchImpl }),
      /Multiple open pull requests/,
    );
    assert.equal(duplicateMock.requests.some((request) => request.method !== 'GET'), false);

    const paginatedMock = createGitHubMock({
      baseFiles: ctx.baseFiles,
      existingBranch,
      openPrs: [makeApiPr(77)],
      paginatedPrs: true,
    });
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: paginatedMock.fetchImpl }),
      /pull request list is paginated/,
    );
    assert.equal(paginatedMock.requests.some((request) => request.method !== 'GET'), false);

    const branchVariants = [
      {
        name: 'unexpected parent',
        branch: makeExistingBranch({
          baseFiles: ctx.baseFiles,
          planResult: ctx.planResult,
          commitOverrides: { parentShas: ['f'.repeat(40)] },
        }),
        pattern: /unexpected commits/,
      },
      {
        name: 'unexpected message',
        branch: makeExistingBranch({
          baseFiles: ctx.baseFiles,
          planResult: ctx.planResult,
          commitOverrides: { message: 'manual commit' },
        }),
        pattern: /unexpected commit message/,
      },
      {
        name: 'unexpected authorship',
        branch: makeExistingBranch({
          baseFiles: ctx.baseFiles,
          planResult: ctx.planResult,
          commitOverrides: { author: { name: 'Someone Else', email: 'other@example.com' } },
        }),
        pattern: /unexpected commit authorship/,
      },
      {
        name: 'unexpected file modification',
        branch: makeExistingBranch({
          baseFiles: ctx.baseFiles,
          planResult: ctx.planResult,
          overrides: { 'script.js': 'console.log("tampered");\n' },
        }),
        pattern: /unexpected modifications outside the allowed release-sync set \(script\.js\)/,
      },
      {
        name: 'wrong proposed page content',
        branch: makeExistingBranch({
          baseFiles: ctx.baseFiles,
          planResult: ctx.planResult,
          overrides: { 'index.html': '<html>tampered</html>\n' },
        }),
        pattern: /does not contain the expected content for index\.html/,
      },
    ];
    for (const variant of branchVariants) {
      const mock = createGitHubMock({
        baseFiles: ctx.baseFiles,
        existingBranch: variant.branch,
        openPrs: [makeApiPr(77)],
      });
      await assert.rejects(
        () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: mock.fetchImpl }),
        variant.pattern,
        variant.name,
      );
      assert.equal(mock.requests.some((request) => request.method !== 'GET'), false, variant.name);
    }

    // Remote main differs from the local base checkout used to build the plan.
    const staleBaseFiles = {
      ...ctx.baseFiles,
      'index.html': `${ctx.baseFiles['index.html']}\n<!-- remote changed -->\n`,
    };
    const staleMock = createGitHubMock({ baseFiles: staleBaseFiles });
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: staleMock.fetchImpl }),
      /differs from the local checked-out base/,
    );
    assert.equal(staleMock.requests.some((request) => request.method !== 'GET'), false);

    // Remote tree truncation is rejected.
    const truncatedMock = createGitHubMock({ baseFiles: ctx.baseFiles });
    const truncatedFetch = async (url, options) => {
      if (String(url).includes(`/git/trees/${BASE_TREE_SHA}?recursive=1`)) {
        truncatedMock.requests.push({ method: 'GET', url: String(url), pathAndQuery: '', headers: options.headers || {}, body: null });
        return responseJson({ sha: BASE_TREE_SHA, tree: [], truncated: true });
      }
      return truncatedMock.fetchImpl(url, options);
    };
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: truncatedFetch }),
      /tree response was truncated/,
    );
  } finally {
    cleanupDelivery(ctx);
  }
});

test('GitHub token validation and error redaction never leak credentials', async () => {
  const ctx = setupDelivery();
  const token = 'ghp_super_secret_token_do_not_print_987';
  try {
    assert.throws(() => createGitHubClient({ token: '', fetchImpl: async () => { throw new Error('unused'); } }), /token is missing or invalid/);
    assert.throws(() => createGitHubClient({ token: 'bad\ntoken', fetchImpl: async () => { throw new Error('unused'); } }), /token is missing or invalid/);

    const networkFailureMock = createGitHubMock({
      baseFiles: ctx.baseFiles,
      failRequest: async (request) => {
        if (request.method === 'POST' && request.pathAndQuery.endsWith('/git/refs')) {
          throw new Error(`simulated network failure with ${token}`);
        }
        return null;
      },
    });
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: networkFailureMock.fetchImpl }),
      (error) => {
        assert.ok(error instanceof ReleaseSyncError);
        assert.ok(!error.message.includes(token));
        assert.match(error.message, /\[redacted\]/);
        assert.match(error.message, /Failed to create automation branch/);
        return true;
      },
    );
    assert.equal(networkFailureMock.requests.some((request) => request.method === 'POST' && request.pathAndQuery.endsWith('/pulls')), false);

    const apiFailureMock = createGitHubMock({
      baseFiles: ctx.baseFiles,
      failRequest: async (request) => {
        if (request.method === 'POST' && request.pathAndQuery.endsWith('/git/commits')) {
          return responseJson({ message: `API rejected request with ${token}` }, { status: 422 });
        }
        return null;
      },
    });
    await assert.rejects(
      () => publishReleaseDelivery({ validated: ctx.validated, token, siteRoot: ctx.site, fetchImpl: apiFailureMock.fetchImpl }),
      (error) => {
        assert.ok(error instanceof ReleaseSyncError);
        assert.ok(!error.message.includes(token));
        assert.match(error.message, /HTTP 422/);
        return true;
      },
    );
    assert.equal(apiFailureMock.requests.some((request) => request.method === 'POST' && request.pathAndQuery.endsWith('/pulls')), false);
  } finally {
    cleanupDelivery(ctx);
  }
});

test('CLI --plan and --deliver enforce local preflight and token gates without network writes', () => {
  const inside = path.join('tests', 'release-sync', 'plan-should-not-exist');
  const planInside = spawnSync(process.execPath, [SYNC, '--plan', '--out', inside], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_TOKEN: 'ghp_cli_token_must_not_leak' },
    timeout: 60000,
  });
  assert.equal(planInside.status, 1);
  assert.match(planInside.stderr, /inside the website repository/);
  assert.doesNotMatch(planInside.stdout + planInside.stderr, /ghp_cli_token_must_not_leak/);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, inside)), false);

  const usage = spawnSync(process.execPath, [SYNC, '--plan'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /usage error/i);
  const help = spawnSync(process.execPath, [SYNC, '--help'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--plan --out <dir>/);
  assert.match(help.stdout, /--deliver <plan-dir>/);

  const site = createSiteTemp();
  try {
    const planResult = makePlan(site);
    const { parent, planDir } = writeArtifacts(site, planResult);
    try {
      const env = { ...process.env };
      delete env.GITHUB_TOKEN;
      delete env.GITHUB_API_TOKEN;
      const missingToken = spawnSync(process.execPath, [SYNC, '--deliver', planDir, '--site-root', site], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env,
        timeout: 60000,
      });
      assert.equal(missingToken.status, 1);
      assert.match(missingToken.stderr, /requires GITHUB_TOKEN or GITHUB_API_TOKEN/);

      const baseline = readBaseline();
      const noChange = buildDeliveryPlan({
        siteRoot: site,
        localManifest: baseline,
        candidateManifest: baseline,
        verification: {
          bytes: baseline.installer.sizeBytes,
          sha256: baseline.installer.sha256,
          digestChecked: true,
        },
        regressionTests: REGRESSION_PASS,
      });
      const noChangeParent = fs.mkdtempSync(path.join(os.tmpdir(), 'erse-delivery-nochange-'));
      try {
        const noChangeDir = path.join(noChangeParent, 'plan');
        writePlanArtifacts({ outDir: noChangeDir, planResult: noChange });
        const noChangeResult = spawnSync(process.execPath, [SYNC, '--deliver', noChangeDir, '--site-root', site], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env,
          timeout: 60000,
        });
        assert.equal(noChangeResult.status, 0, noChangeResult.stderr);
        assert.match(noChangeResult.stdout, /NO CHANGE: plan records v1\.3\.0 is already synchronized/);
      } finally {
        removeTempDir(noChangeParent);
      }
    } finally {
      removeTempDir(parent);
    }
  } finally {
    cleanupSite(site);
  }
});

test('sync-release plan job outputs reach the deliver job condition', () => {
  const yaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'sync-release.yml'), 'utf8');
  const planMatch = /^  plan:\n([\s\S]*?)^  deliver:/m.exec(yaml);
  assert.ok(planMatch, 'plan job must be declared before the deliver job');
  const planJob = planMatch[1];
  assert.match(planJob, /^ {4}outputs:\n {6}has_update: \$\{\{ steps\.plan\.outputs\.has_update \}\}\n {6}status: \$\{\{ steps\.plan\.outputs\.status \}\}$/m);
  assert.match(planJob, /^ {8}id: plan$/m);
  const deliverJob = yaml.slice(yaml.indexOf('  deliver:'));
  assert.match(deliverJob, /^ {4}needs: plan$/m);
  assert.match(deliverJob, /^ {4}if: needs\.plan\.outputs\.has_update == 'true'$/m);
});

test('plan artifact upload/download paths deliver plan.json to the --deliver directory', () => {
  const yaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'sync-release.yml'), 'utf8');
  const upload = /^ {10}path: \|\n((?: {12}\$\{\{ runner\.temp \}\}\/[^\n]+\n)+)/m.exec(yaml);
  assert.ok(upload, 'plan artifact upload must use a path list');
  const uploadPaths = upload[1].trim().split('\n').map((line) => line.trim());
  assert.deepEqual(uploadPaths, ['${{ runner.temp }}/erse-plan/', '${{ runner.temp }}/erse-plan-output.txt']);

  const downloadStep = /uses: actions\/download-artifact@v4\n([\s\S]*?)\n\n/.exec(yaml);
  assert.ok(downloadStep, 'plan artifact download step must be present');
  const downloadPathLine = /^ {10}path: ([^\n]+)$/m.exec(downloadStep[1]);
  assert.ok(downloadPathLine, 'plan artifact download must set a path');
  const downloadPath = downloadPathLine[1].trim();

  // upload-artifact stores entries relative to their common parent directory, so
  // the download must extract into that same parent, not into erse-plan itself.
  const commonRoot = '${{ runner.temp }}';
  assert.equal(downloadPath, commonRoot);
  const deliveredDirs = uploadPaths.map((entry) => `${downloadPath}/${entry.slice(commonRoot.length + 1)}`.replace(/\/$/, ''));
  assert.ok(deliveredDirs.includes(`${commonRoot}/erse-plan`));
  assert.ok(!deliveredDirs.includes(`${commonRoot}/erse-plan/erse-plan`));

  const cli = /node scripts\/sync-release\.mjs --deliver "([^"]+)"/.exec(yaml);
  assert.ok(cli, 'delivery CLI plan directory argument must be present');
  // CLI uses $RUNNER_TEMP, the shell form of ${{ runner.temp }}: same directory.
  assert.equal(path.posix.basename(cli[1]), path.posix.basename(`${commonRoot}/erse-plan`));
  assert.notEqual(path.posix.basename(downloadPath), path.posix.basename(cli[1]));
});

test('sync-release workflow separates read-only planning from least-privilege PR delivery', () => {
  const yaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'sync-release.yml'), 'utf8');
  assert.match(yaml, /repository_dispatch:\s*\n\s*types:\s*\[echo-release-published\]/);
  assert.match(yaml, /^\s*schedule:\s*$/m);
  assert.match(yaml, /^\s*workflow_dispatch:\s*$/m);
  assert.match(yaml, /concurrency:\s*\n\s*group: release-sync\s*\n\s*cancel-in-progress: false/);
  assert.match(yaml, /^permissions:\s*\n\s*contents: read\s*$/m);
  assert.doesNotMatch(yaml, /^\s{2}push:\s*$/m);
  assert.doesNotMatch(yaml, /^\s{2}pull_request:\s*$/m);
  assert.doesNotMatch(yaml, /^\s{2}workflow_run:\s*$/m);

  const planStart = yaml.indexOf('  plan:');
  const deliverStart = yaml.indexOf('  deliver:');
  assert.ok(planStart > 0 && deliverStart > planStart);
  const planJob = yaml.slice(planStart, deliverStart);
  const deliverJob = yaml.slice(deliverStart);
  assert.match(planJob, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(planJob, /contents: write|pull-requests: write/);
  assert.match(deliverJob, /needs: plan/);
  assert.match(deliverJob, /if: needs\.plan\.outputs\.has_update == 'true'/);
  assert.match(deliverJob, /permissions:\s*\n\s*contents: write\s*\n\s*pull-requests: write/);
  assert.match(yaml, /node scripts\/sync-release\.mjs --plan --out "\$RUNNER_TEMP\/erse-plan"/);
  assert.match(yaml, /node scripts\/sync-release\.mjs --deliver "\$RUNNER_TEMP\/erse-plan" --site-root "\$GITHUB_WORKSPACE"/);
  assert.match(yaml, /actions\/upload-artifact@v4/);
  assert.match(yaml, /actions\/download-artifact@v4/);
  assert.match(planJob, /persist-credentials: false/);
  assert.match(deliverJob, /persist-credentials: false/);
  const yamlNoComments = yaml.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(yamlNoComments, /git push|gh pr merge|deploy-pages|actions\/deploy-pages|--apply|contents: write[\s\S]*?plan:/);
  assert.doesNotMatch(yaml, /secrets\./);
  // The token expression is referenced only as environment for CLI steps, never
  // interpolated into shell text or artifact paths.
  assert.equal((yaml.match(/GITHUB_TOKEN: \$\{\{ github\.token \}\}/g) || []).length, 2);
  assert.doesNotMatch(yaml, /\$\{\{\s*github\.token\s*\}\}[^\n]*run:/);
});
