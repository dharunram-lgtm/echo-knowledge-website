/**
 * ERSE — safe automated delivery of verified release updates as pull requests.
 *
 * All repository mutations go through the GitHub REST API and are limited to
 * one deterministic automation branch plus one pull request. Nothing here
 * pushes to main, merges, deploys, force-updates refs, or stores credentials.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  PAGES,
  ReleaseSyncError,
  assertValidManifest,
  compareVersions,
  formatBytes,
  formatHumanDate,
  getRepoRoot,
  parseStableVersion,
  readManifestFile,
  renderSite,
  serializeManifest,
  validateManifest,
  validateSite,
} from './release-core.mjs';
import { API_BASE, compareManifests } from './release-remote.mjs';

export const WEBSITE_REPOSITORY = 'dharunram-lgtm/echo-knowledge-website';
export const DELIVERY_BASE_BRANCH = 'main';
export const PLAN_SCHEMA_VERSION = 1;
export const AUTOMATION_AUTHOR = Object.freeze({
  name: 'github-actions[bot]',
  email: '41898282+github-actions[bot]@users.noreply.github.com',
});

export const DELIVERY_ALLOWED_FILES = Object.freeze([
  'data/release.json',
  ...PAGES,
]);

const ALLOWED_SET = new Set(DELIVERY_ALLOWED_FILES);
const PAGE_SET = new Set(PAGES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isString(value) {
  return typeof value === 'string';
}

function assertNonEmptyString(value, label, { max = 4000 } = {}) {
  if (!isString(value) || value.length === 0 || value.length > max) {
    throw new ReleaseSyncError(`${label} must be a non-empty string of at most ${max} characters.`);
  }
  return value;
}

export function gitBlobSha(content) {
  const bytes = Buffer.from(content, 'utf8');
  return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function deriveBranchName(version) {
  const parsed = parseStableVersion(version);
  if (!parsed) throw new ReleaseSyncError(`Cannot derive automation branch for invalid stable version ${JSON.stringify(version)}.`);
  return `automation/echo-release-v${parsed.version}`;
}

export function derivePrTitle(manifest) {
  const errors = validateManifest(manifest);
  if (errors.length > 0) throw new ReleaseSyncError(`Invalid manifest for PR title: ${errors[0]}`);
  return `chore(release): sync ECHO Knowledge ${manifest.release.tag}`;
}

export function deriveCommitMessage(manifest) {
  return derivePrTitle(manifest);
}

/** Return true only for paths in the exact allowed release-sync file set. */
export function isAllowedReleaseFile(filePath) {
  return isString(filePath) && ALLOWED_SET.has(filePath);
}

/**
 * Enforce the release-sync file boundary. Throws when any unexpected file is
 * present, duplicates exist, paths are malformed, or the manifest is missing.
 */
export function assertAllowedChangedFiles(changedFiles) {
  if (!Array.isArray(changedFiles)) {
    throw new ReleaseSyncError('Changed files must be an array.');
  }
  const seen = new Set();
  for (const file of changedFiles) {
    if (!isString(file) || file.length === 0 || file.includes('\\') || path.isAbsolute(file) || file.includes('\0')) {
      throw new ReleaseSyncError(`Invalid changed file path: ${JSON.stringify(file)}`);
    }
    if (!isAllowedReleaseFile(file)) {
      throw new ReleaseSyncError(`Unexpected changed file outside the allowed release-sync set: ${file}`);
    }
    if (seen.has(file)) {
      throw new ReleaseSyncError(`Duplicate changed file entry: ${file}`);
    }
    seen.add(file);
  }
  if (!seen.has('data/release.json')) {
    throw new ReleaseSyncError('Changed file set must include data/release.json.');
  }
  return [...seen];
}

export function escapeMarkdown(text) {
  const normalized = String(text)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return normalized.replace(/([\\`*_{}\[\]()#+\-.!|>~])/g, '\\$1');
}

function inlineCode(text) {
  // Values used inside code spans are already schema-validated; still remove
  // backticks and control characters and escape pipes so a table cell or span
  // cannot be broken by release metadata.
  return `\`${String(text).replace(/[\u0000-\u001f\u007f`|]/g, (ch) => (ch === '|' ? '\\|' : ' '))}\``;
}

function assertManifestAdvance(localManifest, candidateManifest) {
  const localErrors = validateManifest(localManifest);
  if (localErrors.length > 0) {
    throw new ReleaseSyncError(`Invalid local manifest: ${localErrors[0]}`);
  }
  const candidateErrors = validateManifest(candidateManifest);
  if (candidateErrors.length > 0) {
    throw new ReleaseSyncError(`Invalid candidate manifest: ${candidateErrors[0]}`);
  }
  const comparison = compareVersions(candidateManifest.release.version, localManifest.release.version);
  if (comparison < 0) {
    throw new ReleaseSyncError(
      `Refusing downgrade: candidate ${candidateManifest.release.tag} is older than local ${localManifest.release.tag}.`,
    );
  }
  if (comparison === 0) {
    if (compareManifests(localManifest, candidateManifest).equal) {
      return 'no_change';
    }
    throw new ReleaseSyncError(
      `Candidate ${candidateManifest.release.tag} has the same stable version as local ${localManifest.release.tag} but different metadata; refusing ambiguous delivery.`,
    );
  }
  return 'update';
}

function summarizeVerification(verification, candidateManifest) {
  if (!isPlainObject(verification)) {
    throw new ReleaseSyncError('Candidate verification result is missing.');
  }
  if (verification.bytes !== candidateManifest.installer.sizeBytes) {
    throw new ReleaseSyncError('Candidate verification byte count does not match candidate installer size.');
  }
  if (verification.sha256 !== candidateManifest.installer.sha256) {
    throw new ReleaseSyncError('Candidate verification SHA-256 does not match candidate manifest.');
  }
  if (typeof verification.digestChecked !== 'boolean') {
    throw new ReleaseSyncError('Candidate verification digestChecked flag is missing.');
  }
  return {
    bytes: verification.bytes,
    sha256: verification.sha256,
    digestChecked: verification.digestChecked,
  };
}

function normalizeRegressionTests(result) {
  if (!isPlainObject(result)) {
    return { status: 'NOT RUN', command: 'node --test tests/release-sync/*.test.mjs', tests: 0, passed: 0, failed: 0 };
  }
  if (result.status !== 'PASS' || !Number.isSafeInteger(result.tests) || !Number.isSafeInteger(result.passed)
    || !Number.isSafeInteger(result.failed) || result.failed !== 0 || result.tests !== result.passed) {
    throw new ReleaseSyncError('Regression test result must be a passing run with zero failures.');
  }
  return {
    status: 'PASS',
    command: result.command || 'node --test tests/release-sync/*.test.mjs',
    tests: result.tests,
    passed: result.passed,
    failed: result.failed,
  };
}

/**
 * Run the offline ERSE regression suite using Node's built-in test runner and
 * parse TAP output for exact counts. Used by the delivery CLI before planning.
 */
export function runRegressionTests({ repoRoot = getRepoRoot(), timeoutMs = 180000 } = {}) {
  const testDir = path.join(repoRoot, 'tests', 'release-sync');
  let files;
  try {
    files = fs.readdirSync(testDir).filter((name) => name.endsWith('.test.mjs')).sort()
      .map((name) => path.join(testDir, name));
  } catch (error) {
    throw new ReleaseSyncError(`Cannot list regression tests: ${error.message}`);
  }
  if (files.length === 0) throw new ReleaseSyncError('No regression test files found.');
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error) {
    throw new ReleaseSyncError(`Regression tests could not run: ${result.error.message}`);
  }
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  const count = (label) => {
    const match = new RegExp(`^# ${label} (\\d+)\\s*$`, 'm').exec(output);
    return match ? Number(match[1]) : null;
  };
  const tests = count('tests');
  const passed = count('pass');
  const failed = count('fail');
  if (result.status !== 0 || tests === null || passed === null || failed === null || failed !== 0 || passed !== tests) {
    throw new ReleaseSyncError(`Regression tests failed (status=${result.status}, tests=${tests}, pass=${passed}, fail=${failed}).`);
  }
  return {
    status: 'PASS',
    command: 'node --test tests/release-sync/*.test.mjs',
    tests,
    passed,
    failed,
  };
}

/**
 * Build a PR description strictly from validated manifest fields and observed
 * checks. No tokens, temporary paths, raw payloads, or installer bytes.
 */
export function buildPullRequestBody({
  localManifest,
  candidateManifest,
  changedFiles,
  verification,
  regressionTests,
  changelogEntry = null,
  warnings = [],
}) {
  assertValidManifest(localManifest);
  assertValidManifest(candidateManifest);
  assertAllowedChangedFiles(changedFiles);
  const verified = summarizeVerification(verification, candidateManifest);
  const tests = normalizeRegressionTests(regressionTests);
  const pageChanges = changedFiles.filter((file) => PAGE_SET.has(file));
  const old = localManifest;
  const next = candidateManifest;

  const lines = [
    '## ECHO Release Sync',
    '',
    'This pull request was generated by the ECHO Release Sync Engine (ERSE) from the official stable release in `dharunram-lgtm/Echo_Knowledge`. It was not merged, deployed, or force-pushed automatically. Human review and approval are required.',
    '',
    '### Release metadata',
    '',
    '| Field | Previous | New |',
    '| --- | --- | --- |',
    `| Version | ${inlineCode(old.release.version)} | ${inlineCode(next.release.version)} |`,
    `| Official tag | ${inlineCode(old.release.tag)} | ${inlineCode(next.release.tag)} |`,
    `| Release title | ${escapeMarkdown(old.release.title)} | ${escapeMarkdown(next.release.title)} |`,
    `| Published (UTC) | ${inlineCode(old.release.publishedAt)} | ${inlineCode(next.release.publishedAt)} |`,
    `| Release notes | ${inlineCode(old.release.releaseNotesUrl)} | ${inlineCode(next.release.releaseNotesUrl)} |`,
    `| Installer filename | ${inlineCode(old.installer.filename)} | ${inlineCode(next.installer.filename)} |`,
    `| Architecture | ${escapeMarkdown(old.installer.architecture)} | ${escapeMarkdown(next.installer.architecture)} |`,
    `| Installer size | ${inlineCode(formatBytes(old.installer.sizeBytes))} | ${inlineCode(formatBytes(next.installer.sizeBytes))} |`,
    `| SHA-256 | ${inlineCode(old.installer.sha256)} | ${inlineCode(next.installer.sha256)} |`,
    '',
    `Official release URL: ${inlineCode(next.release.releaseUrl)}`,
    '',
    '### Installer verification',
    '',
    `- Status: **PASS**`,
    `- Downloaded to an isolated OS temporary directory, streamed-hashed, and removed after verification`,
    `- Verified size: ${formatBytes(verified.bytes)} (${verified.bytes} bytes)`,
    `- Verified SHA-256: ${inlineCode(verified.sha256)}`,
    `- Official GitHub digest compared: ${verified.digestChecked ? 'yes — matched' : 'no — digest not published by GitHub API; byte-stream hash recorded'}`,
    '',
    '### Changed files',
    '',
    `- Synchronized class: ${inlineCode(next.release.tag)} (${formatHumanDate(next.release.publishedAt)})`,
    `- Files changed: ${changedFiles.length}`,
    `- Synchronized pages: ${pageChanges.length} of ${PAGES.length}`,
    '',
    ...changedFiles.map((file) => `- ${inlineCode(file)}`),
    '',
    '### Validation results',
    '',
    '- Manifest schema and canonical URLs: **PASS**',
    `- Static site validation (${PAGES.length} pages): **PASS**`,
    '- Historical-content preservation: **PASS** — historical changelog entries, previous-release links, documentation `datePublished`, and version-specific historical prose are preserved and validated',
    '- Static no-JS content: **PASS** — release values are rendered into real static HTML; no JavaScript is required to read them',
    '- JSON-LD: **PASS** — all JSON-LD blocks parse and current-release fields synchronize while historical fields remain preserved',
    '- Changelog generation: **PASS** — latest entry was generated from official release notes and the verified tag commit; previous release content and history are preserved',
    `- Regression tests: **${tests.status}**${tests.status === 'PASS' ? ` — ${tests.passed} passed, ${tests.failed} failed (${inlineCode(tests.command)})` : ` (${inlineCode(tests.command)})`}`,
    '- File boundary: **PASS** — only allowed release-sync files are changed',
    '',
    '### Warnings and deferred checks',
    '',
    '- Changelog content is auto-derived from the official release notes and tag commit; verify it matches the official release if the release notes change.',
    '- Screenshots and visual assets are not modified by ERSE.',
    '- Browser visual, keyboard, and no-JS runtime checks are not performed by this workflow; human review is required.',
    ...warnings.map((warning) => `- ${escapeMarkdown(warning)}`),
    '',
    '### Review checklist',
    '',
    '- [ ] Confirm auto-generated changelog matches official release notes and tag commit',
    '- [ ] Confirm no unrelated files are changed',
    '- [ ] Approve and merge through the normal protected-branch process',
    '- [ ] Allow the existing `Deploy GitHub Pages` workflow to publish after merge',
    '',
  ];
  return `${lines.join('\n')}\n`;
}

function planReport(plan) {
  const lines = [];
  if (plan.status === 'no_change') {
    lines.push(`PLAN: NO CHANGE — ${plan.candidate.release.tag} matches the local manifest ${plan.baseManifest.release.tag}; no branch or pull request would be created.`);
  } else {
    lines.push(`PLAN: UPDATE AVAILABLE — ${plan.baseManifest.release.tag} -> ${plan.candidate.release.tag}`);
    lines.push(`Branch: ${plan.branch}`);
    lines.push(`PR title: ${plan.prTitle}`);
    lines.push(`Base branch: ${plan.baseBranch}`);
    lines.push(`Changed files (${plan.changedFiles.length}):`);
    for (const file of plan.changedFiles) lines.push(`  - ${file}`);
    lines.push(`Synchronized pages: ${plan.checks.synchronizedPages} of ${PAGES.length}`);
    lines.push(`Installer verification: PASS (${plan.verification.bytes} bytes, SHA-256 ${plan.verification.sha256}, GitHub digest compared: ${plan.verification.digestChecked ? 'yes' : 'no'})`);
    lines.push('Validation: PASS (manifest, static site, historical preservation, no-JS static content, JSON-LD, boundary)');
    lines.push(`Regression tests: ${plan.checks.regressionTests.status} (${plan.checks.regressionTests.passed}/${plan.checks.regressionTests.tests})`);
    lines.push('Remote mutations: NONE (plan mode)');
    lines.push('');
    lines.push('--- PR description preview ---');
    lines.push(plan.prBody.trimEnd());
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Create an isolated temp copy containing only the allowed files, apply the
 * candidate manifest, validate, and return changed file contents. Never writes
 * to the source site or repository.
 */
export function prepareCandidateChangeSet({
  siteRoot,
  localManifest,
  candidateManifest,
  verification,
  changelogEntry = null,
}) {
  const self = path.resolve(siteRoot);
  const baseline = validateSite(self, localManifest);
  if (!baseline.ok) {
    throw new ReleaseSyncError(`Local site is not synchronized with the local manifest before rendering:\n - ${baseline.errors.join('\n - ')}`);
  }
  const repoRoot = fs.realpathSync(getRepoRoot());
  const tempBase = path.resolve(os.tmpdir());
  if (isInside(repoRoot, tempBase)) {
    throw new ReleaseSyncError('System temporary directory is inside the website repository; refusing to render a candidate.');
  }
  const tempDir = fs.mkdtempSync(path.join(tempBase, 'erse-delivery-'));
  try {
    if (isInside(repoRoot, fs.realpathSync(tempDir))) {
      throw new ReleaseSyncError('Candidate temp directory resolved inside the website repository.');
    }
    for (const rel of DELIVERY_ALLOWED_FILES) {
      const dest = path.join(tempDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (rel === 'data/release.json') {
        fs.writeFileSync(dest, serializeManifest(candidateManifest), 'utf8');
      } else {
        fs.copyFileSync(path.join(self, rel), dest);
      }
    }
    const renderResult = renderSite(tempDir, candidateManifest, { write: true, changelogEntry });
    const pageChanged = [...renderResult.changedFiles];
    if (pageChanged.length === 0) {
      throw new ReleaseSyncError('Candidate manifest produced no static page changes; refusing to plan delivery.');
    }
    const changedFiles = assertAllowedChangedFiles(['data/release.json', ...pageChanged]);
    const validation = validateSite(tempDir, candidateManifest, { changelogEntry });
    if (!validation.ok) {
      throw new ReleaseSyncError(`Candidate site validation failed:\n - ${validation.errors.join('\n - ')}`);
    }
    // A second application must be a no-op (deterministic, idempotent).
    const second = renderSite(tempDir, candidateManifest, { write: false, changelogEntry });
    if (second.changedFiles.length !== 0) {
      throw new ReleaseSyncError('Candidate rendering is not idempotent; refusing to plan delivery.');
    }
    const proposed = {};
    for (const rel of changedFiles) {
      proposed[rel] = fs.readFileSync(path.join(tempDir, rel), 'utf8');
    }
    return {
      changedFiles,
      proposed,
      synchronizedPages: pageChanged.length,
      validation,
      verification: summarizeVerification(verification, candidateManifest),
      idempotent: true,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/**
 * Build a deterministic delivery plan. No remote Git mutations are performed.
 */
export function buildDeliveryPlan({
  siteRoot,
  localManifest,
  candidateManifest,
  verification,
  regressionTests,
  changelogEntry = null,
  warnings = [],
}) {
  const status = assertManifestAdvance(localManifest, candidateManifest);
  const tests = normalizeRegressionTests(regressionTests);
  if (status === 'no_change') {
    return {
      status: 'no_change',
      plan: {
        schemaVersion: PLAN_SCHEMA_VERSION,
        status: 'no_change',
        repository: WEBSITE_REPOSITORY,
        baseBranch: DELIVERY_BASE_BRANCH,
        baseManifest: structuredClone(localManifest),
        candidate: structuredClone(candidateManifest),
        changedFiles: [],
        branch: null,
        prTitle: null,
        prBody: null,
        verification: null,
        checks: {
          synchronizedPages: 0,
          historicalPreserved: true,
          jsonLdValid: true,
          noJsStaticContent: true,
          regressionTests: tests,
        },
      },
      proposed: {},
      report: null,
    };
  }
  const changes = prepareCandidateChangeSet({
    siteRoot,
    localManifest,
    candidateManifest,
    verification,
    changelogEntry,
  });
  const branch = deriveBranchName(candidateManifest.release.version);
  const prTitle = derivePrTitle(candidateManifest);
  const checks = {
    installerVerified: true,
    manifestValid: true,
    siteValidated: true,
    historicalPreserved: true,
    jsonLdValid: true,
    noJsStaticContent: true,
    idempotent: true,
    boundaryEnforced: true,
    synchronizedPages: changes.synchronizedPages,
    regressionTests: tests,
  };
  const prBody = buildPullRequestBody({
    localManifest,
    candidateManifest,
    changedFiles: changes.changedFiles,
    verification: changes.verification,
    regressionTests: tests,
    warnings,
  });
  const plan = {
    schemaVersion: PLAN_SCHEMA_VERSION,
    status: 'update',
    repository: WEBSITE_REPOSITORY,
    baseBranch: DELIVERY_BASE_BRANCH,
    baseManifest: structuredClone(localManifest),
    candidate: structuredClone(candidateManifest),
    changelog: changelogEntry ? structuredClone(changelogEntry) : null,
    verification: changes.verification,
    changedFiles: changes.changedFiles,
    branch,
    prTitle,
    prBody,
    checks,
  };
  return {
    status: 'update',
    plan,
    proposed: changes.proposed,
    report: planReport(plan),
  };
}

export function resolveExternalDirectory(targetPath, label = 'Output directory') {
  const repoRoot = fs.realpathSync(getRepoRoot());
  const resolved = path.resolve(targetPath);
  // Resolve the nearest existing ancestor so symlinked parents cannot redirect
  // an output directory into the repository.
  let existing = resolved;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const realExisting = fs.realpathSync(existing);
  const remainder = path.relative(existing, resolved);
  const candidate = remainder ? path.join(realExisting, remainder) : realExisting;
  if (isInside(repoRoot, candidate)) {
    throw new ReleaseSyncError(`Refusing to use ${label.toLowerCase()} inside the website repository: ${resolved}`);
  }
  return candidate;
}

function writeFileTree(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    if (!isAllowedReleaseFile(rel)) throw new ReleaseSyncError(`Refusing to write unexpected file: ${rel}`);
    const dest = path.join(baseDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, 'utf8');
  }
}

/**
 * Resolve and preflight a plan output directory. The directory must be outside
 * the website repository, must not be a symbolic link, and must be new or
 * empty. Nothing is created here so the check can run before any network call.
 */
export function resolvePlanOutputDirectory(outDir) {
  const target = resolveExternalDirectory(outDir, 'Plan output directory');
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ReleaseSyncError(`Plan output path must be a directory and not a symbolic link: ${target}`);
    }
    if (fs.readdirSync(target).length > 0) {
      throw new ReleaseSyncError(`Plan output directory must be new or empty: ${target}`);
    }
  }
  return target;
}

export function writePlanArtifacts({ outDir, planResult }) {
  if (!isPlainObject(planResult) || !isPlainObject(planResult.plan)) {
    throw new ReleaseSyncError('A delivery plan result is required to write plan artifacts.');
  }
  const target = resolvePlanOutputDirectory(outDir);
  if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
  const plan = planResult.plan;
  const planJson = `${JSON.stringify(plan, null, 2)}\n`;
  fs.writeFileSync(path.join(target, 'plan.json'), planJson, 'utf8');
  fs.writeFileSync(path.join(target, 'report.txt'), planResult.report || planReport(plan), 'utf8');
  fs.mkdirSync(path.join(target, 'candidate'), { recursive: true });
  fs.writeFileSync(path.join(target, 'candidate', 'release.json'), serializeManifest(plan.candidate), 'utf8');
  if (plan.status === 'update') {
    fs.writeFileSync(path.join(target, 'pr-body.md'), plan.prBody, 'utf8');
    writeFileTree(path.join(target, 'proposed'), planResult.proposed);
  }
  return target;
}

function listFilesRecursive(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new ReleaseSyncError(`Plan artifact contains a symbolic link: ${rel}`);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(path.join(dir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    } else {
      throw new ReleaseSyncError(`Plan artifact contains an unsupported file type: ${rel}`);
    }
  }
  return out.sort();
}

function readTextFileStrict(filePath, label) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new ReleaseSyncError(`Plan artifact is not a regular file: ${label}`);
  if (stat.size > 5 * 1024 * 1024) throw new ReleaseSyncError(`Plan artifact file is too large: ${label}`);
  const content = fs.readFileSync(filePath, 'utf8');
  if (content.includes('\0')) throw new ReleaseSyncError(`Plan artifact contains binary data: ${label}`);
  return content;
}

function parseAndValidatePlanJson(raw) {
  let plan;
  try {
    plan = JSON.parse(raw);
  } catch (error) {
    throw new ReleaseSyncError(`Plan artifact plan.json is invalid JSON: ${error.message}`);
  }
  if (!isPlainObject(plan) || plan.schemaVersion !== PLAN_SCHEMA_VERSION) {
    throw new ReleaseSyncError('Plan artifact has an unsupported or missing schemaVersion.');
  }
  if (plan.repository !== WEBSITE_REPOSITORY) {
    throw new ReleaseSyncError('Plan artifact repository does not match the expected website repository.');
  }
  if (plan.baseBranch !== DELIVERY_BASE_BRANCH) {
    throw new ReleaseSyncError('Plan artifact base branch must be main.');
  }
  const status = assertManifestAdvance(plan.baseManifest, plan.candidate);
  if (plan.status !== status) {
    throw new ReleaseSyncError(`Plan artifact status ${JSON.stringify(plan.status)} does not match manifest comparison.`);
  }
  if (status === 'no_change') {
    if (plan.changedFiles?.length !== 0 || plan.branch !== null || plan.prTitle !== null
      || plan.prBody !== null || plan.verification !== null) {
      throw new ReleaseSyncError('Plan artifact no_change entry contains unexpected delivery fields.');
    }
    return plan;
  }
  const changedFiles = assertAllowedChangedFiles(plan.changedFiles);
  if (JSON.stringify(changedFiles) !== JSON.stringify(plan.changedFiles)) {
    throw new ReleaseSyncError('Plan artifact changedFiles is not in canonical form.');
  }
  const pageChanges = changedFiles.filter((file) => PAGE_SET.has(file));
  if (plan.checks?.synchronizedPages !== pageChanges.length) {
    throw new ReleaseSyncError('Plan artifact synchronizedPages count does not match changedFiles.');
  }
  if (plan.branch !== deriveBranchName(plan.candidate.release.version)) {
    throw new ReleaseSyncError('Plan artifact branch name does not match the candidate version.');
  }
  if (plan.prTitle !== derivePrTitle(plan.candidate)) {
    throw new ReleaseSyncError('Plan artifact PR title is invalid.');
  }
  if (plan.verification !== undefined) {
    summarizeVerification(plan.verification, plan.candidate);
  } else {
    throw new ReleaseSyncError('Plan artifact is missing installer verification metadata.');
  }
  if (!isPlainObject(plan.changelog) || typeof plan.changelog.releaseNotes !== 'string'
      || plan.changelog.releaseNotes.trim() === ''
      || !/^[0-9a-f]{40}$/.test(plan.changelog.tagCommit || '')) {
    throw new ReleaseSyncError('Plan artifact is missing a valid changelog entry.');
  }
  const tests = normalizeRegressionTests(plan.checks?.regressionTests);
  if (tests.status !== 'PASS') {
    throw new ReleaseSyncError('Plan artifact does not record passing regression tests.');
  }
  return plan;
}

/**
 * Load and independently validate a plan artifact directory. Proposed files
 * must match a fresh deterministic render of the base site and stay inside the
 * allowed file boundary.
 */
export function loadAndValidatePlanArtifacts({ planDir, siteRoot }) {
  const dir = path.resolve(planDir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new ReleaseSyncError(`Plan artifact directory not found: ${dir}`);
  }
  const plan = parseAndValidatePlanJson(readTextFileStrict(path.join(dir, 'plan.json'), 'plan.json'));
  if (plan.status === 'no_change') {
    return { plan, proposed: {}, baseManifest: plan.baseManifest, validation: null, idempotent: true };
  }

  const self = path.resolve(siteRoot);
  let actualBaseManifest;
  try {
    actualBaseManifest = readManifestFile(path.join(self, 'data', 'release.json'));
  } catch (error) {
    throw new ReleaseSyncError(`Cannot read base manifest from site root: ${error.message}`);
  }
  if (!compareManifests(actualBaseManifest, plan.baseManifest).equal) {
    throw new ReleaseSyncError('Plan artifact base manifest does not match the current site manifest; regenerate the plan.');
  }
  const baseline = validateSite(self, actualBaseManifest);
  if (!baseline.ok) {
    throw new ReleaseSyncError(`Current site is not synchronized with its manifest:\n - ${baseline.errors.join('\n - ')}`);
  }

  const proposedRoot = path.join(dir, 'proposed');
  if (!fs.existsSync(proposedRoot) || !fs.statSync(proposedRoot).isDirectory()) {
    throw new ReleaseSyncError('Plan artifact is missing the proposed files directory.');
  }
  const actualFiles = listFilesRecursive(proposedRoot);
  for (const rel of actualFiles) {
    if (!isAllowedReleaseFile(rel)) {
      throw new ReleaseSyncError(`Plan artifact contains an unexpected file outside the allowed release-sync set: ${rel}`);
    }
  }
  const expectedSet = [...plan.changedFiles].sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedSet)) {
    throw new ReleaseSyncError(`Plan artifact proposed files (${actualFiles.join(', ')}) do not match changedFiles (${expectedSet.join(', ')}).`);
  }
  const proposed = {};
  for (const rel of actualFiles) {
    proposed[rel] = readTextFileStrict(path.join(proposedRoot, rel), `proposed/${rel}`);
  }
  if (proposed['data/release.json'] !== serializeManifest(plan.candidate)) {
    throw new ReleaseSyncError('Plan artifact proposed data/release.json does not match the candidate manifest.');
  }

  const repoRoot = fs.realpathSync(getRepoRoot());
  const tempBase = path.resolve(os.tmpdir());
  if (isInside(repoRoot, tempBase)) {
    throw new ReleaseSyncError('System temporary directory is inside the website repository; refusing to validate plan artifacts.');
  }
  const tempDir = fs.mkdtempSync(path.join(tempBase, 'erse-plan-check-'));
  try {
    if (isInside(repoRoot, fs.realpathSync(tempDir))) {
      throw new ReleaseSyncError('Plan validation temp directory resolved inside the website repository.');
    }
    for (const rel of DELIVERY_ALLOWED_FILES) {
      const dest = path.join(tempDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(self, rel), dest);
    }
    const render = renderSite(tempDir, plan.candidate, { write: true, changelogEntry: plan.changelog });
    const expectedPages = [...render.changedFiles];
    if (expectedPages.length === 0) {
      throw new ReleaseSyncError('Candidate manifest produces no page changes.');
    }
    const expectedChanged = assertAllowedChangedFiles(['data/release.json', ...expectedPages]);
    if (JSON.stringify(expectedChanged) !== JSON.stringify(plan.changedFiles)) {
      throw new ReleaseSyncError(`Plan artifact changedFiles (${plan.changedFiles.join(', ')}) does not match deterministic render (${expectedChanged.join(', ')}).`);
    }
    fs.writeFileSync(path.join(tempDir, 'data', 'release.json'), serializeManifest(plan.candidate), 'utf8');
    for (const rel of expectedChanged) {
      const rendered = fs.readFileSync(path.join(tempDir, rel), 'utf8');
      if (proposed[rel] !== rendered) {
        throw new ReleaseSyncError(`Plan artifact proposed/${rel} does not match the deterministic rendered content.`);
      }
    }
    const validation = validateSite(tempDir, plan.candidate, { changelogEntry: plan.changelog });
    if (!validation.ok) {
      throw new ReleaseSyncError(`Proposed plan artifact failed site validation:\n - ${validation.errors.join('\n - ')}`);
    }
    const second = renderSite(tempDir, plan.candidate, { write: false, changelogEntry: plan.changelog });
    if (second.changedFiles.length !== 0) {
      throw new ReleaseSyncError('Proposed plan artifact is not idempotent.');
    }
    const recomputedBody = buildPullRequestBody({
      localManifest: plan.baseManifest,
      candidateManifest: plan.candidate,
      changedFiles: plan.changedFiles,
      verification: plan.verification,
      regressionTests: plan.checks.regressionTests,
    });
    if (plan.prBody !== recomputedBody) {
      throw new ReleaseSyncError('Plan artifact PR body does not match the validated metadata.');
    }
    return {
      plan,
      proposed,
      baseManifest: actualBaseManifest,
      validation,
      idempotent: true,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

function redact(text, token) {
  let value = String(text ?? '');
  if (token) value = value.split(token).join('[redacted]');
  value = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return value.length > 300 ? `${value.slice(0, 300)}…` : value;
}

function encodeBranchPath(branch) {
  return branch.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function assertStringField(value, label, { max = 200 } = {}) {
  if (!isString(value) || value.length === 0 || value.length > max) {
    throw new ReleaseSyncError(`GitHub API response field ${label} is missing or invalid.`);
  }
  return value;
}

/**
 * Minimal GitHub REST client for release delivery. Uses only Node fetch.
 * The token is sent solely in the Authorization header and redacted from errors.
 */
export function createGitHubClient({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20000,
} = {}) {
  if (typeof token !== 'string' || token.trim() === '' || /[\r\n]/.test(token)) {
    throw new ReleaseSyncError('GitHub publish token is missing or invalid.');
  }
  if (typeof fetchImpl !== 'function') throw new ReleaseSyncError('No fetch implementation available.');
  const authToken = token.trim();
  const [owner] = WEBSITE_REPOSITORY.split('/');

  async function requestJson(method, apiPath, { body = undefined, allow404 = false } = {}) {
    const url = `${API_BASE}${apiPath}`;
    if (!apiPath.startsWith(`/repos/${WEBSITE_REPOSITORY}`)) {
      throw new ReleaseSyncError('Refusing GitHub API request outside the expected website repository.');
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'echo-release-sync-engine/1.0',
      Authorization: `Bearer ${authToken}`,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new ReleaseSyncError(`GitHub API request timed out after ${timeoutMs} ms (${method} ${apiPath}).`);
      }
      throw new ReleaseSyncError(`GitHub API request failed (${method} ${apiPath}): ${redact(error?.message, authToken)}`);
    }
    let text;
    try {
      text = await response.text();
    } catch (error) {
      clearTimeout(timer);
      if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new ReleaseSyncError(`GitHub API request timed out after ${timeoutMs} ms (${method} ${apiPath}).`);
      }
      throw new ReleaseSyncError(`Failed to read GitHub API response (${method} ${apiPath}): ${redact(error?.message, authToken)}`);
    }
    clearTimeout(timer);
    let data = null;
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new ReleaseSyncError(`GitHub API returned invalid JSON (${method} ${apiPath}, HTTP ${response.status}).`);
      }
    }
    if (allow404 && response.status === 404) return { status: 404, data: null };
    if (response.status >= 300 && response.status < 400) {
      throw new ReleaseSyncError(`GitHub API returned unexpected redirect HTTP ${response.status} (${method} ${apiPath}).`);
    }
    if (response.status === 401) {
      throw new ReleaseSyncError('GitHub API authentication failed (HTTP 401). Check workflow token permissions.');
    }
    if (response.status === 403 || response.status === 429) {
      const message = isPlainObject(data) && isString(data.message) ? `: ${redact(data.message, authToken)}` : '';
      throw new ReleaseSyncError(`GitHub API refused the request (HTTP ${response.status}${message}). Check rate limits and permissions.`);
    }
    if (!response.ok) {
      const message = isPlainObject(data) && isString(data.message) ? `: ${redact(data.message, authToken)}` : '';
      const errors = isPlainObject(data) && Array.isArray(data.errors)
        ? ` (${redact(data.errors.map((entry) => entry?.message || entry?.code || '').join('; '), authToken)})`
        : '';
      throw new ReleaseSyncError(`GitHub API request failed (${method} ${apiPath}, HTTP ${response.status}${message}${errors}).`);
    }
    return { status: response.status, data, headers: response.headers };
  }

  return {
    async getRef(branch) {
      assertNonEmptyString(branch, 'Branch name', { max: 200 });
      const result = await requestJson('GET', `/repos/${WEBSITE_REPOSITORY}/git/ref/heads/${encodeBranchPath(branch)}`, { allow404: true });
      if (result.status === 404) return null;
      const sha = result.data?.object?.sha;
      if (!isString(sha) || !/^[0-9a-f]{40}$/.test(sha)) {
        throw new ReleaseSyncError('GitHub API ref response is missing a valid commit SHA.');
      }
      if (result.data.ref !== `refs/heads/${branch}`) {
        throw new ReleaseSyncError(`GitHub API ref response returned an unexpected ref for ${branch}.`);
      }
      return { ref: result.data.ref, sha };
    },

    async getCommit(sha) {
      assertNonEmptyString(sha, 'Commit SHA', { max: 40 });
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new ReleaseSyncError('Invalid commit SHA.');
      const { data } = await requestJson('GET', `/repos/${WEBSITE_REPOSITORY}/git/commits/${sha}`);
      if (data?.sha !== sha) throw new ReleaseSyncError('GitHub API commit response returned an unexpected commit SHA.');
      const treeSha = data?.tree?.sha;
      const parents = Array.isArray(data?.parents) ? data.parents.map((parent) => parent?.sha) : null;
      if (!isString(treeSha) || !/^[0-9a-f]{40}$/.test(treeSha) || !parents || parents.some((parent) => !isString(parent) || !/^[0-9a-f]{40}$/.test(parent))) {
        throw new ReleaseSyncError('GitHub API commit response is incomplete.');
      }
      return {
        sha,
        treeSha,
        parents,
        message: assertStringField(data?.message, 'message', { max: 5000 }),
        author: { name: data?.author?.name || '', email: data?.author?.email || '' },
        committer: { name: data?.committer?.name || '', email: data?.committer?.email || '' },
      };
    },

    async getTree(treeSha) {
      assertNonEmptyString(treeSha, 'Tree SHA', { max: 40 });
      if (!/^[0-9a-f]{40}$/.test(treeSha)) throw new ReleaseSyncError('Invalid tree SHA.');
      const { data } = await requestJson('GET', `/repos/${WEBSITE_REPOSITORY}/git/trees/${treeSha}?recursive=1`);
      if (data?.truncated === true) {
        throw new ReleaseSyncError('GitHub tree response was truncated; refusing to verify branch contents.');
      }
      if (!Array.isArray(data?.tree)) throw new ReleaseSyncError('GitHub API tree response is incomplete.');
      const entries = data.tree.map((entry) => {
        if (!isPlainObject(entry) || !isString(entry.path) || !isString(entry.mode) || !isString(entry.type) || !isString(entry.sha)) {
          throw new ReleaseSyncError('GitHub API tree entry is malformed.');
        }
        return { path: entry.path, mode: entry.mode, type: entry.type, sha: entry.sha };
      });
      return { sha: treeSha, entries };
    },

    async findOpenPullRequests(branch) {
      assertNonEmptyString(branch, 'Branch name', { max: 200 });
      const head = encodeURIComponent(`${owner}:${branch}`);
      const { data, headers } = await requestJson(
        'GET',
        `/repos/${WEBSITE_REPOSITORY}/pulls?state=open&head=${head}&base=${DELIVERY_BASE_BRANCH}&per_page=100`,
      );
      const link = headers?.get?.('link');
      if (isString(link) && /rel="next"/i.test(link)) {
        throw new ReleaseSyncError('GitHub API pull request list is paginated; refusing to guess existing automation PRs.');
      }
      if (!Array.isArray(data)) throw new ReleaseSyncError('GitHub API pull request list response is not an array.');
      return data.filter((pr) => isPlainObject(pr)
        && pr.state === 'open'
        && pr.base?.ref === DELIVERY_BASE_BRANCH
        && pr.head?.ref === branch
        && pr.head?.repo?.full_name === WEBSITE_REPOSITORY
        && Number.isSafeInteger(pr.number)
        && isString(pr.html_url));
    },

    async createTree({ baseTreeSha, files }) {
      if (!Array.isArray(files) || files.length === 0) throw new ReleaseSyncError('Cannot create a tree with no changed files.');
      for (const file of files) {
        if (!isPlainObject(file) || !isAllowedReleaseFile(file.path) || !isString(file.content)) {
          throw new ReleaseSyncError('Refusing to create a tree with unexpected or invalid files.');
        }
      }
      const { data } = await requestJson('POST', `/repos/${WEBSITE_REPOSITORY}/git/trees`, {
        body: {
          base_tree: baseTreeSha,
          tree: files.map((file) => ({
            path: file.path,
            mode: '100644',
            type: 'blob',
            content: file.content,
          })),
        },
      });
      const sha = data?.sha;
      if (!isString(sha) || !/^[0-9a-f]{40}$/.test(sha)) throw new ReleaseSyncError('GitHub API tree creation response is invalid.');
      return { sha };
    },

    async createCommit({ message, treeSha, parentSha, author = AUTOMATION_AUTHOR, committer = AUTOMATION_AUTHOR }) {
      assertNonEmptyString(message, 'Commit message', { max: 500 });
      const { data } = await requestJson('POST', `/repos/${WEBSITE_REPOSITORY}/git/commits`, {
        body: { message, tree: treeSha, parents: [parentSha], author, committer },
      });
      const sha = data?.sha;
      if (!isString(sha) || !/^[0-9a-f]{40}$/.test(sha)) throw new ReleaseSyncError('GitHub API commit creation response is invalid.');
      return { sha };
    },

    async createRef(branch, sha) {
      assertNonEmptyString(branch, 'Branch name', { max: 200 });
      if (!isString(sha) || !/^[0-9a-f]{40}$/.test(sha)) throw new ReleaseSyncError('Invalid commit SHA for branch creation.');
      const { data } = await requestJson('POST', `/repos/${WEBSITE_REPOSITORY}/git/refs`, {
        body: { ref: `refs/heads/${branch}`, sha },
      });
      const refSha = data?.object?.sha;
      if (data?.ref !== `refs/heads/${branch}` || refSha !== sha) {
        throw new ReleaseSyncError('GitHub API branch creation response is unexpected.');
      }
      return { ref: data.ref, sha: refSha };
    },

    async createPullRequest({ title, body, head, base = DELIVERY_BASE_BRANCH }) {
      assertNonEmptyString(title, 'PR title', { max: 200 });
      assertNonEmptyString(body, 'PR body', { max: 65000 });
      const { data } = await requestJson('POST', `/repos/${WEBSITE_REPOSITORY}/pulls`, {
        body: { title, body, head, base, draft: false },
      });
      if (!Number.isSafeInteger(data?.number) || data.number <= 0 || !isString(data?.html_url)
        || data.state !== 'open' || data.base?.ref !== base || data.head?.ref !== head) {
        throw new ReleaseSyncError('GitHub API pull request creation response is unexpected.');
      }
      return { number: data.number, htmlUrl: data.html_url };
    },

    async updatePullRequest(number, { title, body }) {
      if (!Number.isSafeInteger(number) || number <= 0) throw new ReleaseSyncError('Invalid pull request number.');
      assertNonEmptyString(title, 'PR title', { max: 200 });
      assertNonEmptyString(body, 'PR body', { max: 65000 });
      const { data } = await requestJson('PATCH', `/repos/${WEBSITE_REPOSITORY}/pulls/${number}`, {
        body: { title, body },
      });
      if (data?.number !== number || data.state !== 'open' || !isString(data?.html_url)) {
        throw new ReleaseSyncError('GitHub API pull request update response is unexpected.');
      }
      return { number: data.number, htmlUrl: data.html_url };
    },
  };
}

function treeEntryMap(tree) {
  const map = new Map();
  for (const entry of tree.entries) {
    // A directory entry SHA changes when any file inside it changes, so it must
    // not be compared as a file. The recursive tree lists every file it holds.
    if (entry.type === 'tree') continue;
    if (map.has(entry.path)) throw new ReleaseSyncError(`Duplicate tree entry for ${entry.path}.`);
    map.set(entry.path, entry);
  }
  return map;
}

/**
 * Verify that an existing automation branch was produced solely by ERSE for
 * this exact base commit and change set. Any other commits, authors, parentage,
 * or file modifications fail closed.
 */
export async function inspectExistingAutomationBranch(client, {
  baseSha,
  baseTree,
  branch,
  changedFiles,
  proposed,
  expectedMessage,
}) {
  const ref = await client.getRef(branch);
  if (!ref) return { exists: false };
  const commit = await client.getCommit(ref.sha);
  if (commit.parents.length !== 1 || commit.parents[0] !== baseSha) {
    throw new ReleaseSyncError(
      `Existing automation branch ${branch} contains unexpected commits (parent mismatch); refusing to reuse it. Manual cleanup is required.`,
    );
  }
  if (commit.message.trim() !== expectedMessage) {
    throw new ReleaseSyncError(
      `Existing automation branch ${branch} has an unexpected commit message; refusing to reuse it. Manual cleanup is required.`,
    );
  }
  if (commit.author.name !== AUTOMATION_AUTHOR.name || commit.author.email !== AUTOMATION_AUTHOR.email
    || commit.committer.name !== AUTOMATION_AUTHOR.name || commit.committer.email !== AUTOMATION_AUTHOR.email) {
    throw new ReleaseSyncError(
      `Existing automation branch ${branch} has unexpected commit authorship; refusing to reuse it. Manual cleanup is required.`,
    );
  }
  const branchTree = await client.getTree(commit.treeSha);
  const baseMap = treeEntryMap(baseTree);
  const branchMap = treeEntryMap(branchTree);
  const changedSet = new Set(changedFiles);
  const allPaths = new Set([...baseMap.keys(), ...branchMap.keys()]);
  for (const file of changedFiles) {
    if (!Object.prototype.hasOwnProperty.call(proposed, file)) {
      throw new ReleaseSyncError(`Missing proposed content for ${file}.`);
    }
    const expectedSha = gitBlobSha(proposed[file]);
    const branchEntry = branchMap.get(file);
    const baseEntry = baseMap.get(file);
    if (!branchEntry || branchEntry.type !== 'blob' || branchEntry.mode !== '100644' || branchEntry.sha !== expectedSha) {
      throw new ReleaseSyncError(
        `Existing automation branch ${branch} does not contain the expected content for ${file}; refusing to reuse it. Manual cleanup is required.`,
      );
    }
    if (!baseEntry || baseEntry.sha === branchEntry.sha) {
      throw new ReleaseSyncError(
        `Existing automation branch ${branch} has an unexpected diff for ${file}; refusing to reuse it. Manual cleanup is required.`,
      );
    }
  }
  for (const entryPath of allPaths) {
    if (changedSet.has(entryPath)) continue;
    const baseEntry = baseMap.get(entryPath);
    const branchEntry = branchMap.get(entryPath);
    if (!baseEntry || !branchEntry
      || baseEntry.sha !== branchEntry.sha
      || baseEntry.mode !== branchEntry.mode
      || baseEntry.type !== branchEntry.type) {
      throw new ReleaseSyncError(
        `Existing automation branch ${branch} contains unexpected modifications outside the allowed release-sync set (${entryPath}); refusing to reuse it. Manual cleanup is required.`,
      );
    }
  }
  return { exists: true, headSha: ref.sha, commit };
}

/**
 * Publish a validated delivery artifact through the GitHub API: create or
 * reuse the deterministic branch, then create or update exactly one PR.
 * Never updates an existing ref, never pushes to main, never merges.
 */
export async function publishReleaseDelivery({
  validated,
  token,
  siteRoot = getRepoRoot(),
  fetchImpl = globalThis.fetch,
}) {
  if (!isPlainObject(validated) || !isPlainObject(validated.plan) || !isPlainObject(validated.proposed)) {
    throw new ReleaseSyncError('A validated delivery artifact is required for publishing.');
  }
  const { plan, proposed } = validated;
  if (plan.status === 'no_change') {
    return { status: 'no_change' };
  }
  if (plan.status !== 'update') {
    throw new ReleaseSyncError(`Unsupported delivery plan status: ${JSON.stringify(plan.status)}.`);
  }
  const candidate = plan.candidate;
  const baseManifest = plan.baseManifest;
  const changedFiles = assertAllowedChangedFiles(plan.changedFiles);
  const branch = deriveBranchName(candidate.release.version);
  const prTitle = derivePrTitle(candidate);
  const commitMessage = deriveCommitMessage(candidate);
  if (plan.branch !== branch || plan.prTitle !== prTitle) {
    throw new ReleaseSyncError('Delivery plan branch or PR title does not match the candidate manifest.');
  }
  // Every proposed file must be present and within the boundary; content is
  // revalidated against the base checkout below and by loadAndValidatePlanArtifacts.
  for (const file of changedFiles) {
    if (!Object.prototype.hasOwnProperty.call(proposed, file) || !isString(proposed[file])) {
      throw new ReleaseSyncError(`Delivery plan is missing proposed content for ${file}.`);
    }
  }
  const unexpectedProposed = Object.keys(proposed).filter((file) => !changedFiles.includes(file));
  if (unexpectedProposed.length > 0) {
    throw new ReleaseSyncError(`Delivery plan contains unexpected proposed files: ${unexpectedProposed.join(', ')}.`);
  }
  if (normalizeRegressionTests(plan.checks?.regressionTests).status !== 'PASS') {
    throw new ReleaseSyncError('Delivery plan does not record passing regression tests.');
  }
  // Recompute the PR body from validated fields (never trust raw artifact text).
  const prBody = buildPullRequestBody({
    localManifest: baseManifest,
    candidateManifest: candidate,
    changedFiles,
    verification: plan.verification,
    regressionTests: plan.checks?.regressionTests,
    changelogEntry: plan.changelog,
  });

  const client = createGitHubClient({ token, fetchImpl });
  const baseRef = await client.getRef(DELIVERY_BASE_BRANCH);
  if (!baseRef) throw new ReleaseSyncError(`Base branch ${DELIVERY_BASE_BRANCH} was not found in ${WEBSITE_REPOSITORY}.`);
  const baseSha = baseRef.sha;
  const baseCommit = await client.getCommit(baseSha);
  const baseTree = await client.getTree(baseCommit.treeSha);
  const baseMap = treeEntryMap(baseTree);

  // The remote main's allowed files must match the local base checkout that
  // produced this plan (byte-for-byte via Git blob SHA-1); otherwise the plan
  // is stale and must be regenerated. No remote blob contents are trusted or
  // fetched separately.
  const self = path.resolve(siteRoot);
  for (const rel of DELIVERY_ALLOWED_FILES) {
    const entry = baseMap.get(rel);
    if (!entry || entry.type !== 'blob' || entry.mode !== '100644') {
      throw new ReleaseSyncError(`Remote main is missing expected release file ${rel}; refusing to deliver.`);
    }
    let localContent;
    try {
      localContent = fs.readFileSync(path.join(self, rel), 'utf8');
    } catch (error) {
      throw new ReleaseSyncError(`Local base checkout is missing ${rel}: ${error.message}`);
    }
    if (gitBlobSha(localContent) !== entry.sha) {
      throw new ReleaseSyncError(`Remote main file ${rel} differs from the local checked-out base used for the plan; regenerate the plan.`);
    }
  }
  const localBaseManifest = readManifestFile(path.join(self, 'data', 'release.json'));
  if (!compareManifests(localBaseManifest, baseManifest).equal) {
    throw new ReleaseSyncError('Local base manifest differs from the validated plan base manifest; regenerate the plan.');
  }

  // Read-only duplicate PR preflight: run it before any remote write so an
  // existing PR can never cause a second branch, commit, or PR. This narrows
  // the window but does not remove GitHub's own concurrency races.
  const openPrs = await client.findOpenPullRequests(branch);
  if (openPrs.length > 1) {
    throw new ReleaseSyncError(`Multiple open pull requests exist for ${branch}; refusing to guess which one to update. Manual cleanup is required.`);
  }

  const existing = await inspectExistingAutomationBranch(client, {
    baseSha,
    baseTree,
    branch,
    changedFiles,
    proposed,
    expectedMessage: commitMessage,
  });

  let commitSha;
  let branchCreated = false;
  if (existing.exists) {
    commitSha = existing.headSha;
  } else {
    if (openPrs.length === 1) {
      throw new ReleaseSyncError(
        `An open pull request already exists for ${branch}, but the automation branch is missing or does not match the expected content; refusing to create remote objects. Manual cleanup is required.`,
      );
    }
    const tree = await client.createTree({
      baseTreeSha: baseCommit.treeSha,
      files: changedFiles.map((file) => ({ path: file, content: proposed[file] })),
    });
    const commit = await client.createCommit({
      message: commitMessage,
      treeSha: tree.sha,
      parentSha: baseSha,
    });
    try {
      await client.createRef(branch, commit.sha);
    } catch (error) {
      throw new ReleaseSyncError(`Failed to create automation branch ${branch}: ${redact(error?.message, token)}. If another run created it, re-run to reconcile; no force push was attempted.`);
    }
    commitSha = commit.sha;
    branchCreated = true;
  }

  let pr;
  let action;
  if (openPrs.length === 1) {
    pr = await client.updatePullRequest(openPrs[0].number, { title: prTitle, body: prBody });
    action = 'updated';
  } else {
    pr = await client.createPullRequest({
      title: prTitle,
      body: prBody,
      head: branch,
      base: DELIVERY_BASE_BRANCH,
    });
    action = 'created';
  }
  return {
    status: action === 'created' ? 'created_pr' : 'updated_pr',
    branch,
    branchCreated,
    commitSha,
    prNumber: pr.number,
    prUrl: pr.htmlUrl,
  };
}
