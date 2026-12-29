import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  CANDIDATE_V150,
  PAGE_PATHS,
  REPO_ROOT,
  copyPagesToTemp,
  readBaseline,
  removeTempDir,
  snapshotPages,
} from './helpers.mjs';

const SYNC = path.join(REPO_ROOT, 'scripts', 'sync-release.mjs');
const VALIDATE = path.join(REPO_ROOT, 'scripts', 'validate-release.mjs');

function run(script, args, { env = {} } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 60000,
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function writeTempJson(name, value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erse-cli-test-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return { dir, file };
}

test('CLI --help documents modes, exits 0, and does not write files', () => {
  const help = run(SYNC, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--check-remote/);
  assert.match(help.stdout, /--candidate --out <path>/);
  assert.match(help.stdout, /--apply <manifest-path>/);
  assert.match(help.stdout, /GITHUB_TOKEN/);

  const valHelp = run(VALIDATE, ['--help']);
  assert.equal(valHelp.status, 0);
  assert.match(valHelp.stdout, /Validate/);
});

test('CLI no-argument default and --check are safe, offline, read-only checks', () => {
  const baseline = readBaseline();
  const before = snapshotPages(REPO_ROOT);
  for (const args of [[], ['--check']]) {
    const result = run(SYNC, args, {
      env: { GITHUB_TOKEN: 'ghp_do_not_print_this_token_value' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /OK: 7 static pages are synchronized/);
    assert.ok(result.stdout.includes(baseline.release.tag));
    assert.doesNotMatch(result.stdout + result.stderr, /ghp_do_not_print_this_token_value/);
  }
  assert.deepEqual(snapshotPages(REPO_ROOT), before);
});

test('CLI usage errors exit 1 with guidance', () => {
  for (const args of [
    ['--unknown'],
    ['--candidate'],
    ['--check', '--out', 'x.json'],
    ['--apply', 'a.json', '--manifest', 'b.json'],
    ['--apply'],
  ]) {
    const result = run(SYNC, args);
    assert.equal(result.status, 1, `args ${args.join(' ')}`);
    assert.match(result.stderr, /usage error/i);
  }
});

test('CLI --candidate refuses to write inside the repository before any network call', () => {
  const inside = path.join('tests', 'release-sync', 'candidate-should-not-exist.json');
  const marker = path.join(REPO_ROOT, 'data', 'release.json');
  const beforeManifest = fs.readFileSync(marker);
  const result = run(SYNC, ['--candidate', '--out', inside], {
    env: { GITHUB_TOKEN: 'ghp_never_leak_me_123456' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refusing to write a candidate manifest inside the website repository/);
  assert.doesNotMatch(result.stdout + result.stderr, /ghp_never_leak_me_123456/);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, inside)), false);
  assert.deepEqual(fs.readFileSync(marker), beforeManifest);
});

test('validate-release reports file/field/reason and exits non-zero for stale or invalid input', () => {
  const baseline = readBaseline();
  const bad = structuredClone(baseline);
  bad.installer.sha256 = 'F'.repeat(64);
  const { dir, file } = writeTempJson('bad-release.json', bad);
  const site = copyPagesToTemp();
  try {
    const stale = run(VALIDATE, ['--manifest', file, '--site-root', site]);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /field="sha256" expected "F{64}"/);
    assert.match(stale.stderr, /page is out of sync/);

    const manifestErr = run(VALIDATE, ['--manifest', file, '--site-root', site]);
    assert.equal(manifestErr.status, 1);
    assert.ok(manifestErr.stderr.includes('bad-release.json'));

    const badJson = path.join(dir, 'not-json.json');
    fs.writeFileSync(badJson, '{not json', 'utf8');
    const parseErr = run(VALIDATE, ['--manifest', badJson, '--site-root', site]);
    assert.equal(parseErr.status, 1);
    assert.match(parseErr.stderr, /invalid JSON/);

    const badSchema = structuredClone(baseline);
    badSchema.source.repository = 'attacker/repo';
    const badSchemaFile = path.join(dir, 'bad-schema.json');
    fs.writeFileSync(badSchemaFile, JSON.stringify(badSchema), 'utf8');
    const schemaErr = run(VALIDATE, ['--manifest', badSchemaFile, '--site-root', site]);
    assert.equal(schemaErr.status, 1);
    assert.match(schemaErr.stderr, /source\.repository/);
    assert.match(schemaErr.stderr, /bad-schema\.json/);
  } finally {
    removeTempDir(site);
    removeTempDir(dir);
  }
});

test('CLI apply/validate round-trip updates a temp site idempotently and keeps the repo untouched', () => {
  const baseline = readBaseline();
  const site = copyPagesToTemp();
  const { dir, file } = writeTempJson('candidate-release.json', CANDIDATE_V150);
  const repoBefore = snapshotPages(REPO_ROOT);
  try {
    const notYet = run(SYNC, ['--check', '--manifest', file, '--site-root', site]);
    assert.equal(notYet.status, 1);
    assert.match(notYet.stderr, /out of sync/);

    const first = run(SYNC, ['--apply', file, '--site-root', site]);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Applied v1\.5\.0/);
    assert.match(first.stdout, /7 of 7 pages/);
    for (const rel of PAGE_PATHS) {
      assert.ok(fs.readFileSync(path.join(site, rel), 'utf8').includes('v1.5.0'), rel);
    }

    const second = run(SYNC, ['--apply', file, '--site-root', site]);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /NO CHANGE/);

    const check = run(SYNC, ['--check', '--manifest', file, '--site-root', site]);
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /OK: 7 static pages are synchronized/);

    const validate = run(VALIDATE, ['--manifest', file, '--site-root', site]);
    assert.equal(validate.status, 0, validate.stderr);
    assert.match(validate.stdout, /Release validation passed/);

    // The real repository was never touched by the temp-site commands.
    assert.deepEqual(snapshotPages(REPO_ROOT), repoBefore);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data', 'release.json'), 'utf8')), baseline);
  } finally {
    removeTempDir(site);
    removeTempDir(dir);
  }
});

test('CLI --apply rejects invalid manifests without changing any page', () => {
  const site = copyPagesToTemp();
  const { dir, file } = writeTempJson('broken-release.json', {
    ...structuredClone(CANDIDATE_V150),
    installer: { ...CANDIDATE_V150.installer, sha256: 'not-a-hash' },
  });
  try {
    const before = snapshotPages(site);
    const result = run(SYNC, ['--apply', file, '--site-root', site]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sha256/);
    assert.deepEqual(snapshotPages(site), before);
  } finally {
    removeTempDir(site);
    removeTempDir(dir);
  }
});
