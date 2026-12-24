#!/usr/bin/env node
/**
 * ERSE — offline release manifest and static-site validator.
 *
 * Exits 0 when data/release.json and every explicitly marked current-release
 * target (including JSON-LD, URLs, checksums, sizes and dates) are consistent.
 * Exits non-zero with file/field/reason details otherwise.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  ReleaseSyncError,
  getRepoRoot,
  validateManifest,
  validateSite,
} from './lib/release-core.mjs';

const USAGE = `ERSE release validator

Usage:
  node scripts/validate-release.mjs [--manifest <path>] [--site-root <dir>]
  node scripts/validate-release.mjs --help

Validates:
  - manifest schema, product/channel/repository, stable tag/version, date,
    canonical release URLs, installer filename/size/SHA-256/download URL
  - every marked current-release field in the seven static pages
  - JSON-LD current-release fields and valid JSON
  - installer checksum copy target consistency
  - preservation of historical changelog entries and documentation datePublished

Options:
  --manifest <path>   Manifest to validate (default: data/release.json)
  --site-root <dir>   Static site root (default: repository root)
  --help, -h          Show this help
`;

function parseArgs(argv) {
  const opts = { help: false, manifest: null, siteRoot: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--manifest' || arg === '--site-root') {
      const value = argv[i + 1];
      if (value === undefined || value === '') throw new Error(`Missing value for ${arg}.`);
      if (arg === '--manifest') opts.manifest = value;
      else opts.siteRoot = value;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function displayPath(filePath) {
  const rel = path.relative(process.cwd(), filePath);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.replaceAll('\\', '/') : filePath;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Validation usage error: ${error.message}`);
    console.error('Run "node scripts/validate-release.mjs --help" for usage.');
    return 1;
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const repoRoot = getRepoRoot();
  const manifestPath = opts.manifest ? path.resolve(opts.manifest) : path.join(repoRoot, 'data', 'release.json');
  const siteRoot = opts.siteRoot ? path.resolve(opts.siteRoot) : repoRoot;
  const manifestLabel = displayPath(manifestPath);

  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    console.error(`${manifestLabel}: cannot read manifest: ${error.message}`);
    return 1;
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    console.error(`${manifestLabel}: invalid JSON: ${error.message}`);
    return 1;
  }

  const manifestErrors = validateManifest(manifest);
  if (manifestErrors.length > 0) {
    console.error(`Release validation failed with ${manifestErrors.length} manifest error(s):`);
    for (const error of manifestErrors) console.error(`  - ${manifestLabel}: ${error}`);
    return 1;
  }

  let result;
  try {
    result = validateSite(siteRoot, manifest);
  } catch (error) {
    if (error instanceof ReleaseSyncError) {
      console.error(`Release validation error: ${error.message}`);
      return 1;
    }
    throw error;
  }
  if (!result.ok) {
    console.error(`Release validation failed for ${manifestLabel} with ${result.errors.length} site error(s):`);
    for (const error of result.errors) console.error(`  - ${error}`);
    return 1;
  }

  console.log(
    `Release validation passed: ${manifestLabel} (${manifest.release.tag}, ${manifest.installer.filename}, `
    + `${manifest.installer.sizeBytes} bytes) and ${result.pages} static pages are consistent.`,
  );
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`Release validation unexpected error: ${error?.message || String(error)}`);
  process.exitCode = 1;
}
