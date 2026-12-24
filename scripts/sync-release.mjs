#!/usr/bin/env node
/**
 * ERSE — ECHO Release Sync Engine CLI.
 *
 * All modes are read-only on the website repository unless --apply is given
 * explicitly. Network modes only read from the official GitHub repository and
 * download the installer into an OS temp directory for verification.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  ReleaseSyncError,
  compareVersions,
  formatBytes,
  getRepoRoot,
  readManifestFile,
  renderSite,
  serializeManifest,
  validateSite,
} from './lib/release-core.mjs';
import {
  compareManifests,
  discoverAndVerifyCandidate,
  getGitHubToken,
} from './lib/release-remote.mjs';
import {
  buildDeliveryPlan,
  loadAndValidatePlanArtifacts,
  publishReleaseDelivery,
  resolvePlanOutputDirectory,
  runRegressionTests,
  writePlanArtifacts,
} from './lib/release-delivery.mjs';

const USAGE = `ERSE — ECHO Release Sync Engine

Usage:
  node scripts/sync-release.mjs
  node scripts/sync-release.mjs --check [--manifest <path>] [--site-root <dir>]
  node scripts/sync-release.mjs --check-remote [--manifest <path>]
  node scripts/sync-release.mjs --candidate --out <path> [--manifest <path>]
  node scripts/sync-release.mjs --apply <manifest-path> [--site-root <dir>]
  node scripts/sync-release.mjs --plan --out <dir> [--site-root <dir>]
  node scripts/sync-release.mjs --deliver <plan-dir> [--site-root <dir>]
  node scripts/sync-release.mjs --help

Modes:
  (no arguments)       Safe default: same as --check (offline, read-only).
  --check              Validate data/release.json and all marked static release fields
                       offline. No network access and no file writes.
  --check-remote       Discover the latest published stable release from
                       dharunram-lgtm/Echo_Knowledge, download and verify the
                       official installer in an OS temp directory, and compare it
                       with the local manifest. Read-only; no file writes.
                       Exit 0: synchronized (NO CHANGE).
                       Exit 2: verified update available (UPDATE AVAILABLE).
  --candidate          Same remote verification, then write the verified candidate
                       manifest to --out. --out must be outside this repository.
                       Exit 0 when the candidate was written (NO CHANGE or
                       UPDATE AVAILABLE); exit 1 on errors or downgrades.
  --apply <path>       Render the given validated manifest into explicitly marked
                       current-release targets in the seven static pages. Validates
                       the complete proposed site before writing; idempotent.
  --plan               Dry-run delivery: discover and verify the official release,
                       run regression tests, render and validate an isolated
                       candidate change set, and write plan artifacts (plan.json,
                       candidate manifest, report, PR body preview, proposed files)
                       to a new or empty --out directory outside the repository.
                       Performs zero remote Git mutations and zero repository writes.
  --deliver <plan-dir> Validate a --plan artifact directory against the current
                       checkout, then create or reuse the deterministic automation
                       branch and create or update one pull request through the
                       GitHub API. Never pushes to main, merges, force-pushes, or
                       deploys. Requires GITHUB_TOKEN or GITHUB_API_TOKEN with
                       repository contents and pull-request write permission.

Options:
  --out <path>         Output file for --candidate or output directory for --plan
                       (must be outside the repository; plan directory new/empty).
  --manifest <path>    Local canonical manifest path (default: data/release.json).
  --site-root <dir>    Site root for --check / --apply / --plan / --deliver
                       (default: repository root).
  --help, -h           Show this help.

Environment:
  GITHUB_TOKEN or GITHUB_API_TOKEN  Optional read-only GitHub token for --check-remote
                                    and --candidate. Required for --deliver, where
                                    only a trusted workflow should provide it with
                                    least-privilege write permissions. Token values
                                    are never printed or stored.

Exit codes:
  0  success / synchronized / applied / planned / delivered (or no change)
  1  validation, verification, network, or usage error
  2  verified update available (only for --check-remote)
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = {
    help: false, mode: null, out: null, applyPath: null, deliverPath: null, siteRoot: null, manifest: null,
  };
  const requireValue = (args, index, flag) => {
    const value = args[index + 1];
    if (value === undefined || value === '') throw new UsageError(`Missing value for ${flag}.`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--check') {
      if (opts.mode) throw new UsageError('Select exactly one mode.');
      opts.mode = 'check';
    } else if (arg === '--check-remote') {
      if (opts.mode) throw new UsageError('Select exactly one mode.');
      opts.mode = 'check-remote';
    } else if (arg === '--candidate') {
      if (opts.mode) throw new UsageError('Select exactly one mode.');
      opts.mode = 'candidate';
    } else if (arg === '--apply') {
      if (opts.mode) throw new UsageError('Select exactly one mode.');
      opts.mode = 'apply';
      opts.applyPath = requireValue(argv, i, '--apply');
      i += 1;
    } else if (arg === '--plan') {
      if (opts.mode) throw new UsageError('Select exactly one mode.');
      opts.mode = 'plan';
    } else if (arg === '--deliver') {
      if (opts.mode) throw new UsageError('Select exactly one mode.');
      opts.mode = 'deliver';
      opts.deliverPath = requireValue(argv, i, '--deliver');
      i += 1;
    } else if (arg === '--out') {
      opts.out = requireValue(argv, i, '--out');
      i += 1;
    } else if (arg === '--site-root') {
      opts.siteRoot = requireValue(argv, i, '--site-root');
      i += 1;
    } else if (arg === '--manifest') {
      opts.manifest = requireValue(argv, i, '--manifest');
      i += 1;
    } else {
      throw new UsageError(`Unknown argument: ${arg}`);
    }
  }
  if (opts.help) return opts;
  if (!opts.mode) opts.mode = 'check';
  if (opts.mode === 'candidate' && !opts.out) {
    throw new UsageError('--candidate requires --out <path>.');
  }
  if (opts.mode === 'plan' && !opts.out) {
    throw new UsageError('--plan requires --out <dir>.');
  }
  if (opts.mode !== 'candidate' && opts.mode !== 'plan' && opts.out) {
    throw new UsageError('--out is only valid with --candidate or --plan.');
  }
  if ((opts.mode === 'apply' || opts.mode === 'plan' || opts.mode === 'deliver') && opts.manifest) {
    throw new UsageError('Do not combine --apply, --plan, or --deliver with --manifest.');
  }
  return opts;
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function toDisplayPath(filePath) {
  const rel = path.relative(process.cwd(), filePath);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : filePath;
}

function resolveCandidateOutput(outPath) {
  const repoRoot = fs.realpathSync(getRepoRoot());
  const resolved = path.resolve(outPath);
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw new ReleaseSyncError(`Output directory does not exist: ${parent}`);
  }
  const realParent = fs.realpathSync(parent);
  if (isInside(repoRoot, realParent) || isInside(repoRoot, resolved)) {
    throw new ReleaseSyncError('Refusing to write a candidate manifest inside the website repository. Choose a path outside the repo.');
  }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    throw new ReleaseSyncError(`Output path is a directory: ${resolved}`);
  }
  return { resolved, realParent };
}

function writeCandidateFile(outPath, content) {
  const { resolved, realParent } = resolveCandidateOutput(outPath);
  const tempPath = path.join(realParent, `.${path.basename(resolved)}.erse-tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tempPath, resolved);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch (_) { /* best-effort cleanup */ }
    throw new ReleaseSyncError(`Failed to write candidate manifest ${resolved}: ${error.message}`);
  }
  return resolved;
}

function printDifferences(differences) {
  for (const diff of differences) {
    const local = typeof diff.local === 'string' ? `"${diff.local}"` : JSON.stringify(diff.local);
    const remote = typeof diff.remote === 'string' ? `"${diff.remote}"` : JSON.stringify(diff.remote);
    console.log(`  - ${diff.path}: local ${local} -> remote ${remote}`);
  }
}

async function discoverRemoteRelease(localManifest) {
  let token = null;
  try {
    token = getGitHubToken(process.env);
  } catch (error) {
    throw new ReleaseSyncError(error.message);
  }
  const result = await discoverAndVerifyCandidate({ token });
  const { candidate, verification, discovery } = result;

  console.log(`Verified official release ${candidate.release.tag} from ${candidate.source.repository}:`);
  console.log(`  Release: ${candidate.release.title} (published ${candidate.release.publishedAt})`);
  console.log(`  Installer: ${candidate.installer.filename}`);
  console.log(`  Size: ${formatBytes(candidate.installer.sizeBytes)} (${candidate.installer.sizeBytes} bytes verified)`);
  console.log(`  SHA-256: ${candidate.installer.sha256}`);
  console.log(`  GitHub digest compared: ${verification.digestChecked ? 'yes' : 'no (not published by GitHub API)'}`);
  console.log(`  Discovery: ${discovery.releasesScanned} release(s) across ${discovery.pagesScanned} API page(s), ${discovery.stableCount} stable release(s)`);

  const versionComparison = compareVersions(candidate.release.version, localManifest.release.version);
  if (versionComparison < 0) {
    throw new ReleaseSyncError(`Remote latest stable release ${candidate.release.tag} is older than local manifest ${localManifest.release.tag}; refusing downgrade.`);
  }
  return result;
}

function reportRemoteComparison(localManifest, candidate) {
  const comparison = compareManifests(localManifest, candidate);
  if (!comparison.equal) {
    console.log(`UPDATE AVAILABLE: verified ${candidate.release.tag} differs from local manifest ${localManifest.release.tag}.`);
    printDifferences(comparison.differences);
  } else {
    console.log(`NO CHANGE: local manifest ${localManifest.release.tag} is synchronized with the verified official release.`);
  }
  return comparison;
}

async function runRemoteComparison(localManifest, { writePath, mode }) {
  const { candidate } = await discoverRemoteRelease(localManifest);
  const comparison = reportRemoteComparison(localManifest, candidate);
  if (mode === 'candidate') {
    const writtenPath = writeCandidateFile(writePath, serializeManifest(candidate));
    console.log(`Candidate manifest written: ${toDisplayPath(writtenPath)}`);
    return 0;
  }
  return comparison.equal ? 0 : 2;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`ERSE usage error: ${error.message}`);
      console.error('Run "node scripts/sync-release.mjs --help" for usage.');
      return 1;
    }
    throw error;
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const repoRoot = getRepoRoot();
  const siteRoot = opts.siteRoot ? path.resolve(opts.siteRoot) : repoRoot;
  const localManifestPath = opts.manifest ? path.resolve(opts.manifest) : path.join(repoRoot, 'data', 'release.json');

  if (opts.mode === 'check') {
    const manifest = readManifestFile(localManifestPath);
    const result = validateSite(siteRoot, manifest);
    if (!result.ok) {
      console.error(`Release check failed (${result.errors.length} error(s)):`);
      for (const error of result.errors) console.error(`  - ${error}`);
      return 1;
    }
    console.log(`OK: ${result.pages} static pages are synchronized with ${toDisplayPath(localManifestPath)} (${manifest.release.tag}, ${manifest.installer.filename}, ${formatBytes(manifest.installer.sizeBytes)}).`);
    return 0;
  }

  if (opts.mode === 'apply') {
    const applyPath = path.resolve(opts.applyPath);
    const manifest = readManifestFile(applyPath);
    const result = renderSite(siteRoot, manifest, { write: true });
    if (result.changedFiles.length === 0) {
      console.log(`NO CHANGE: all ${result.pages} pages are already synchronized with ${toDisplayPath(applyPath)} (${manifest.release.tag}).`);
    } else {
      console.log(`Applied ${manifest.release.tag} from ${toDisplayPath(applyPath)} to ${result.changedFiles.length} of ${result.pages} pages:`);
      for (const file of result.changedFiles) console.log(`  - ${file}`);
    }
    return 0;
  }

  if (opts.mode === 'plan') {
    // Preflight the output directory before running tests or any network call.
    const planOut = resolvePlanOutputDirectory(opts.out);
    const planSiteRoot = path.resolve(opts.siteRoot || repoRoot);
    const planManifestPath = path.join(planSiteRoot, 'data', 'release.json');
    const localManifest = readManifestFile(planManifestPath);
    const regressionTests = runRegressionTests();
    const remote = await discoverRemoteRelease(localManifest);
    reportRemoteComparison(localManifest, remote.candidate);
    const planResult = buildDeliveryPlan({
      siteRoot: planSiteRoot,
      localManifest,
      candidateManifest: remote.candidate,
      verification: remote.verification,
      regressionTests,
      changelogEntry: {
        releaseNotes: remote.releaseNotes,
        tagCommit: remote.tagCommit,
      },
    });
    const written = writePlanArtifacts({ outDir: planOut, planResult });
    console.log(`Plan artifacts written: ${toDisplayPath(written)} (website repository files were not modified)`);
    if (planResult.status === 'no_change') {
      console.log(`PLAN: NO CHANGE — ${remote.candidate.release.tag} matches ${toDisplayPath(planManifestPath)}; no branch or pull request would be created.`);
    } else {
      console.log(planResult.report.trimEnd());
    }
    return 0;
  }

  if (opts.mode === 'deliver') {
    const deliverSiteRoot = path.resolve(opts.siteRoot || repoRoot);
    const validated = loadAndValidatePlanArtifacts({
      planDir: path.resolve(opts.deliverPath),
      siteRoot: deliverSiteRoot,
    });
    if (validated.plan.status === 'no_change') {
      console.log(`NO CHANGE: plan records ${validated.plan.candidate.release.tag} is already synchronized; no branch or pull request created.`);
      return 0;
    }
    let token = null;
    try {
      token = getGitHubToken(process.env);
    } catch (error) {
      throw new ReleaseSyncError(error.message);
    }
    if (!token) {
      throw new ReleaseSyncError('--deliver requires GITHUB_TOKEN or GITHUB_API_TOKEN with repository contents and pull-request write permission.');
    }
    const result = await publishReleaseDelivery({ validated, token, siteRoot: deliverSiteRoot });
    if (result.status === 'no_change') {
      console.log('NO CHANGE: no branch or pull request was created or updated.');
      return 0;
    }
    console.log(`Release sync pull request ${result.status === 'created_pr' ? 'created' : 'updated'}: #${result.prNumber} ${result.prUrl}`);
    console.log(`  Branch: ${result.branch} (${result.branchCreated ? 'created' : 'reused verified automation branch'})`);
    console.log(`  Commit: ${result.commitSha}`);
    console.log('  Main was not modified, merged, or deployed; human review and approval are required.');
    return 0;
  }

  const localManifest = readManifestFile(localManifestPath);
  if (opts.mode === 'check-remote') {
    return runRemoteComparison(localManifest, { mode: 'check-remote' });
  }
  if (opts.mode === 'candidate') {
    const writePath = opts.out
      ? resolveCandidateOutput(opts.out).resolved
      : null;
    return runRemoteComparison(localManifest, { mode: 'candidate', writePath });
  }
  throw new ReleaseSyncError(`Unsupported mode: ${opts.mode}`);
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    if (error instanceof ReleaseSyncError) {
      console.error(`ERSE error: ${error.message}`);
    } else {
      console.error(`ERSE unexpected error: ${error?.message || String(error)}`);
    }
    process.exitCode = 1;
  });
