# ECHO Release Sync Engine (ERSE)

Last updated: 2026-12-24

ERSE is the manifest-driven, zero-dependency toolset that keeps the current-release fields of the ECHO Knowledge website synchronized with the official published release in [`dharunram-lgtm/Echo_Knowledge`](https://github.com/dharunram-lgtm/Echo_Knowledge). It discovers and verifies the newest official stable release, renders a deterministic candidate in isolation, validates it against every gate, and can open **one** pull request for human review. It never merges, pushes to `main`, deploys, or uploads installer bytes. It runs on Node.js 24 built-ins only and adds no build step or runtime dependency.

This document is numbered 1–31 for reference.

---

## 1. Purpose and scope

ERSE solves one narrow problem: release facts (version, tag, release title, publication date, installer filename, byte size, SHA-256, and canonical URLs) are verified from the official GitHub repository and applied deterministically to explicitly marked current-release fields. For a verified newer stable release it can automate delivery by opening or updating a single pull request from a deterministic branch.

It does **not** author release-note prose, recapture screenshots, rewrite historical changelog entries, update styles/scripts/assets/SEO outside the marked pages, merge pull requests, deploy to GitHub Pages, or modify the product repository. Human review and approval remain mandatory before merge and deployment.

## 2. Architecture

```text
                 +-------------------------------------------+
                 |  Product repo: dharunram-lgtm/            |
                 |  Echo_Knowledge (official releases)       |
                 +---------------------+---------------------+
                                       | GitHub REST API (GET)
                                       | + installer download
                                       v
+-------------------+       +----------------------+       +----------------------+
| workflow: plan    |       | scripts/lib/         |       | data/release.json    |
| (contents: read)  |------>| release-remote.mjs   |<----->| canonical manifest   |
|                   |       | release-core.mjs     |       +----------+-----------+
|                   |       | release-delivery.mjs |                  |
+---------+---------+       +----------+-----------+                  |
          |                            |                             |
          | uploads plan artifacts     | renders explicit markers    |
          v                            v                             v
+-------------------+       +----------------------+       +----------------------+
| plan.json         |       | proposed release-    |       | 7 static HTML pages  |
| report.txt        |       | sync files (isolated |       | (current-release     |
| candidate,        |       | temp checkout)       |       | fields + JSON-LD)    |
| proposed/*,       |       +----------------------+       +----------------------+
| pr-body.md        |
+---------+---------+
          | downloaded by
          v
+-------------------+       +----------------------+       +----------------------+
| workflow: deliver |------>| GitHub REST API      |------>| automation branch    |
| (contents: write, |       | compare base blobs,  |       | + one pull request   |
|  pull-requests:   |       | create ref, create/  |       | (base: main)         |
|  write)           |       | update PR            |       +----------+-----------+
+-------------------+       +----------------------+                  |
                                                                      | human review
                                                                      v
                                                           +----------------------+
                                                           | existing deploy-     |
                                                           | pages.yml after merge|
                                                           +----------------------+
```

- `scripts/lib/release-core.mjs`: manifest schema, semver handling, template/marker/JSON-LD rendering, validation, atomic multi-page writes. No network access.
- `scripts/lib/release-remote.mjs`: official GitHub API discovery, release/asset validation, streaming installer verification, temp cleanup, manifest comparison.
- `scripts/lib/release-delivery.mjs`: delivery constants and allowed-file boundary, regression-test runner, isolated candidate rendering, plan/report/PR-body generation, plan artifact write/load/strict revalidation, GitHub REST delivery client (base tree comparison, branch/commit/PR creation, PR update, error redaction).
- `scripts/sync-release.mjs`: CLI for checks, remote checks, candidate generation, explicit apply, dry-run delivery planning, and plan delivery.
- `scripts/validate-release.mjs`: offline validator for manifest, pages, checksums, dates, historical preservation, and JSON-LD.
- `data/release.json`: canonical checked-in current-release snapshot.
- `tests/release-sync/*.test.mjs`: `node:test` suites (offline plus mocked network/stream/GitHub API tests).
- `.github/workflows/sync-release.yml`: `plan` + `deliver` PR workflow.
- `.github/workflows/deploy-pages.yml`: pre-existing Pages deployment; untouched, runs only on push to `main` or manual dispatch.

## 3. Canonical manifest (`data/release.json`)

The checked-in manifest is JSON, human-readable, deterministic, versioned by `schemaVersion`, secret-free, and contains no verification timestamps. It is the source of truth for rendering/validation; remote verification only proposes a replacement.

Current schema (`schemaVersion: 1`):

- Top level: `schemaVersion`, `product` (`"ECHO Knowledge"`), `channel` (`"stable"`), `source`, `release`, `installer`.
- `source.repository`: must equal `dharunram-lgtm/Echo_Knowledge`.
- `release`: `id`, `tag` (`vX.Y.Z`), `version` (`X.Y.Z`), `title`, `publishedAt` (UTC ISO 8601), `releaseUrl`, `releaseNotesUrl` (both the official release-tag URL).
- `installer`: `assetId`, `filename` (must equal `ECHO.Knowledge_<version>_x64-setup.exe`), `architecture` (`"Windows x64"`), `sizeBytes`, `sha256` (64 uppercase hex), `downloadUrl` (canonical official download URL).

Validation is strict: unknown/extra keys, missing required fields, wrong products/channels/repositories, non-canonical URLs, malformed tags/dates, path traversal, markup in titles, and inconsistent filenames are rejected with field-specific errors.

## 4. Source of truth and drift

There are four distinct states:

1. The official published release in the product repository.
2. The checked-in website manifest and current-release fields.
3. An open ERSE automation branch/pull request, if any.
4. The deployed GitHub Pages site.

A remote check or plan may report `UPDATE AVAILABLE` / `status: "update"` when the newest official stable release differs from the checked-in manifest. That is expected drift, not an automatic change to `main`. Delivery creates or updates only the deterministic automation branch and one PR; `main` changes only when a human merges that PR through normal protected-branch controls, and deployment remains governed solely by `.github/workflows/deploy-pages.yml`.

## 5. Official discovery

`discoverLatestStableRelease` uses only the official GitHub REST API at `https://api.github.com/repos/dharunram-lgtm/Echo_Knowledge/releases` with `GET`, `Accept: application/vnd.github+json`, and `X-GitHub-Api-Version: 2022-11-28`.

Safety properties:

- Pagination starts at `per_page=100&page=1`, follows only validated `Link` `rel="next"` URLs on `api.github.com` for the exact expected repository, rejects unexpected query parameters, loops, redirects, and duplicate release IDs/tags.
- A full page without a next link is treated as potentially incomplete and fails.
- Discovery is capped at 20 pages (2,000 releases) and fails rather than silently truncating.
- Only entries with `draft: false`, `prerelease: false`, and a valid stable tag `vX.Y.Z` are considered. Invalid stable tags and duplicate stable versions fail closed.
- The highest stable semantic version is chosen numerically (`1.10.0 > 1.9.9`), never by lexical sort or API order.
- Release metadata is validated for expected repository URLs, title format, and asset shape. URLs used for the manifest are constructed from canonical constants rather than trusted from event payloads or response fields; response URLs are checked for consistency only.

No event payload (`repository_dispatch` `client_payload`), user input, or third-party mirror is trusted for version, filename, size, checksum, or download URL.

## 6. Semantic version policy

- Accepted tags: `v` followed by three numeric identifiers without leading zeros (`v1.3.0`). `1.3.0`, `v1.3`, `v1.3.0-rc.1`, `v1.3.0+build`, `V1.3.0`, and `v01.2.3` are rejected.
- Accepted versions: `X.Y.Z` with the same numeric rules; tag and version must agree.
- Pre-releases and drafts are never selected. They are skipped during selection; any published entry with an invalid tag fails discovery instead of being guessed around.
- Downgrades are refused: a remote candidate older than the local manifest fails planning (`Refusing downgrade`). Re-delivering the same version with different metadata is also refused as ambiguous.
- A downgrade resolved token in a plan artifact is rejected again during delivery.

## 7. Installer verification

For the selected release, exactly one asset named `ECHO.Knowledge_<version>_x64-setup.exe` must exist, with a positive integer `id`, `state: "uploaded"`, a positive safe-integer `size` within the 512 MiB safety limit, and optional `digest` in `sha256:<64 hex>` form.

Download/verification behavior:

- The download starts only from the canonical URL `https://github.com/dharunram-lgtm/Echo_Knowledge/releases/download/<tag>/<filename>`.
- Redirects are handled manually (maximum 5) and only to `github.com`, `objects.githubusercontent.com`, or `release-assets.githubusercontent.com` over HTTPS with no credentials/port. Other hosts, schemes, or missing `Location` headers fail.
- Content is written to a fresh OS temp directory outside the repository (refused if the temp directory resolves inside the repo); filename is the validated canonical installer filename.
- SHA-256 is computed while streaming. The response `Content-Length` (when present) must equal the expected size; the streamed byte count must not exceed or fall short of the expected size; the temporary file size is checked against streamed bytes.
- If GitHub publishes a `digest`, the computed hash must equal it exactly (case-insensitive hex comparison). If no digest is published, the computed hash from the verified byte stream is still recorded and reported with `digest checked: no`.
- HTTP errors, rate limits, network failures, stream failures, timeouts (default 180 s for the download, 20 s per API request), and size/hash mismatches fail with actionable messages.
- The temp directory and installer are always removed in `finally`, including failure paths. Installers are never stored in the repository, never uploaded as artifacts, and never served by the site.

## 8. Authentication and rate limits

Optional authentication is read from `GITHUB_TOKEN` or `GITHUB_API_TOKEN` (in that order). Tokens are sent only as `Authorization: Bearer <token>` to the official GitHub API; they are never logged, written to artifacts, manifests, PR bodies, or reports, or sent to download hosts. Values containing line breaks or whitespace-only strings are rejected. Delivery error messages redact token values.

- The workflow `plan` job uses the ephemeral `${{ github.token }}` with `contents: read`; this is sufficient for public release discovery and base-tree reads.
- The workflow `deliver` job uses the same ephemeral token with `contents: write` and `pull-requests: write`; the token is passed only as a step environment variable, never interpolated into commands or artifacts.

HTTP 401, 403, 404, 429, 5xx, unexpected redirects, and invalid JSON produce explicit errors. Rate-limit responses report reset time (`x-ratelimit-reset`) or `retry-after` when available. ERSE does not loop-retry aggressively; if limits are hit, re-run later or let the workflow retry on a later trigger.

## 9. Security model and threat boundaries

- Network destinations are allowlisted and URLs are constructed canonically; event payloads and API-supplied download URLs are not trusted as targets.
- No secrets are stored in the repository, manifest, plans, artifacts, or tests.
- Plan/candidate output must be outside the repository; an `--out` inside the repo (including via a symlinked parent) is refused before tests or network calls.
- HTML rendered from templates escapes values and rejects markup/control characters in templates and titles; marker fields are constrained to explicit elements/attributes.
- Page writes occur only after the entire proposed site validates, using staged temp files and rename with best-effort rollback.
- Delivery changes only `data/release.json` plus the seven marked pages; any other path is rejected before any remote write.
- Plan artifacts are independently revalidated during delivery: plan schema, canonical fields, manifest/verification agreement, proposed file set, deterministic re-render equality, allowed-file boundary, and stale-base detection against the current checkout.
- The deliver job runs only when the plan reports a verified update; no-change runs exit successfully before any branch/PR or remote write.
- The API client rejects redirects, validates JSON response shapes, rejects unexpected PR list pagination instead of risking duplicate PRs, and fails closed on branch/commit/PR mismatches.
- The deliver job never pushes through git, force-pushes, merges, deploys, creates releases, configures dispatch senders, or uploads installers.
- Tests use fake installer bytes and mocked fetch/streams; they never download real installers for automated checks. A local `--plan` run performs a real installer verification but mutates no remote state.

## 10. CLI reference

```text
node scripts/sync-release.mjs                          # same as --check (offline, read-only)
node scripts/sync-release.mjs --check                  # offline manifest + 7-page validation
node scripts/sync-release.mjs --check-remote           # official discovery + installer verify + compare
node scripts/sync-release.mjs --candidate --out <path> # verify and write candidate manifest outside repo
node scripts/sync-release.mjs --apply <manifest-path>  # render a validated manifest into marked pages
node scripts/sync-release.mjs --plan --out <dir> [--site-root <dir>]
                                                       # dry-run delivery plan, zero remote mutations
node scripts/sync-release.mjs --deliver <plan-dir> [--site-root <dir>]
                                                       # validate plan and create/update one PR
node scripts/sync-release.mjs --help
node scripts/validate-release.mjs                      # strict offline validator
```

Common options: `--manifest <path>` (default `data/release.json`), `--site-root <dir>` (default repo root for checks/apply/plan/deliver), and `--out <path|dir>` (`--candidate`: file path; `--plan`: new or empty directory). `--apply` cannot be combined with `--manifest`; `--plan`/`--deliver` validate mutually exclusive modes. `--deliver` requires `GITHUB_TOKEN` or `GITHUB_API_TOKEN` only when the plan contains an update (no-change returns `0` without a token). `--plan` runs the regression test suite itself before building the plan.

Exit codes: `0` success/synchronized/applied/delivered/no-change; `1` validation, verification, network, delivery, or usage error; `2` verified update available for `--check-remote` only. `--check-remote` reports drift; `--plan` exits `0` with `plan.json` whose `status` is `update` or `no_change`; `--apply` prints `NO CHANGE` when nothing needs modification and makes zero writes on a second run; `--deliver` exits `0` for `no_change`, `created_pr`, or `updated_pr`.

## 11. Rendering model

Only explicit current-release targets change:

- Text markers: `data-release-field` on plain-text elements: `version`, `version-number`, `release-date` (on `<time>`, also synchronizes `datetime`), `installer-filename`, `installer-architecture`, `installer-size`, `installer-size-detailed`, `sha256`.
- Attribute markers: `installer-download`, `release-url`, `release-notes-url` on `<a href>`; `sha256-copy` on `<button data-copy-text>`.
- Templates: `data-release-template="..."` renders plain text using `{tag}`, `{version}`, `{version-number}`, `{title}`, `{date}`, `{datetime}`, `{filename}`, `{architecture}`, `{size}`, `{sizeDetailed}`, `{sha256}`, `{downloadUrl}`, `{releaseUrl}`, `{releaseNotesUrl}`. Unknown tokens, unmatched braces, markup, and control characters are rejected.
- Attribute overrides: elements such as `<meta name="description" content="...">` and image `alt` attributes use `data-release-field`, `data-release-attr="content|alt|title|aria-label"`, and `data-release-template`. The attribute value is rendered and HTML-escaped; only the target attribute is replaced.

Markers are not allowed to overlap/nest, be placed on invalid elements, or appear as raw text outside a tag. Each page has an expected marker-count contract (`PAGE_CONTRACT` in `release-core.mjs`); missing, duplicate, or unexpected markers fail validation. Unrelated markup, formatting, indentation, line endings, scripts, styles, and whitespace are preserved byte-for-byte outside replaced values.

## 12. JSON-LD synchronization

All `<script type="application/ld+json">` blocks on all seven pages are parsed and must remain valid JSON. Current-release fields are synchronized only for the configured node types:

- Homepage `SoftwareApplication`: `softwareVersion`, `datePublished`, `downloadUrl`, `installUrl`.
- Documentation `TechArticle`: `dateModified`, `headline`, `description`; the historical `datePublished: "2026-11-13"` is preserved and validated.
- Privacy `WebPage`: `dateModified`, `name`, `description`; related `WebSite` nodes remain unchanged.
- Changelog `WebPage`: `dateModified`, `description` (mentions the current tag and historical v1.2.1/v1.2.0).
- Three feature pages `WebPage`: `dateModified`.

Updates prefer literal targeted replacements so unrelated JSON-LD formatting is preserved; deterministic reserialization is a fallback only when needed.

## 13. Checksum copy integration

The homepage checksum block keeps the existing `script.js` clipboard system. The copy control remains a `data-copy-text` button whose value is the exact 64-character uppercase SHA-256 from the manifest, synchronized through the `sha256-copy` attribute marker; `data-copy-target` points at the displayed checksum element. Validation checks that the displayed checksum (`#checksum-value`), the copy attribute, the manifest, and the marker contract agree. No competing clipboard library, event handler, or fallback was added; existing feedback, fallback, and accessibility behavior in `script.js` is untouched.

## 14. Validation

`node scripts/validate-release.mjs` (and `sync-release.mjs --check`) validates:

- Manifest JSON/schema, semver tag/version agreement, timestamp/date formats, product/channel/repo, canonical URLs, installer filename/architecture/size range, and 64-hex checksum.
- All seven pages' marker counts against the contract, duplicate/unexpected fields, marker placements/templates, and stale or conflicting marker values.
- JSON-LD parseability, expected current-release fields, and absence of unexpected target node types.
- Displayed checksum and `sha256-copy` consistency.
- Historical preservation: changelog `v1-2-1` and `v1-2-0` sections and their release links, no release markers inside them, homepage v1.2.1 archive reference, and documentation `TechArticle.datePublished` `"2026-11-13"`.

Delivery planning adds gates before any artifact is accepted: candidate manifest validation, allowed-file boundary (`data/release.json` + seven pages only), isolated render, full proposed-site validation, idempotence check, deterministic re-render equality on reload, and regression-test pass (`status: "PASS"`, `failed: 0`).

Failures exit `1` and print file/field/reason details (for example `index.html: field="version" expected ...`). Offline checks make no network calls or writes.

## 15. Idempotence and atomic writes

`renderSite` renders all pages in memory, rejects any marker/JSON-LD error, validates the full proposed output, and only then stages and renames changed files. A second `--apply` with the same manifest reports `NO CHANGE` and performs zero file writes. Plan artifacts are deterministically rendered: loading and rebuilding them produces byte-identical proposed files, and a second delivery run reuses the verified automation branch and updates the single existing PR instead of creating duplicates. Pushing the automation branch cannot trigger `sync-release.yml` (no `push`/`pull_request` trigger) or a loop.

## 16. Historical and manual content preservation

Current-release synchronization deliberately excludes historical changelog sections, previous-release notes, version-specific prose such as "OCR is not included in v1.3.0", documentation `datePublished`, TOC labels/anchors, screenshots, and manual release-note bullets. The changelog latest-entry heading/date and release links are synced, while the release-note body and `Commit 71de783` line remain human-maintained; reviewers update those manually when promoting a candidate. The marker contract lives on the seven pages; assets and copy behavior are untouched.

## 17. Workflow triggers and delivery flow

`.github/workflows/sync-release.yml` (`Release Sync`) runs on:

- `repository_dispatch` with type `echo-release-published`;
- a daily schedule (`cron: '23 5 * * *'`);
- `workflow_dispatch`.

Neither trigger is `push`- or `pull_request`-based, so pushing the automation branch cannot re-trigger it.

Job `plan` (`contents: read`, `timeout-minutes: 20`):

1. Checks out `main` with `persist-credentials: false` and sets up Node.js 24.
2. Runs offline `node --test tests/release-sync/*.test.mjs`.
3. Runs offline `node scripts/sync-release.mjs --check` and `node scripts/validate-release.mjs`.
4. Runs `node scripts/sync-release.mjs --plan --out "$RUNNER_TEMP/erse-plan"` with the read token; this re-verifies the official release/installer and builds/validates the isolated plan.
5. Writes `status` and `has_update` from `plan.json` to step outputs, exposes them as job outputs (`outputs.has_update`, `outputs.status`, read from `steps.plan.outputs`), and appends `report.txt` to the step summary.
6. Uploads plan artifacts (`always()`): `plan.json`, `report.txt`, `candidate/release.json`, and for updates `proposed/*` and `pr-body.md`, plus the plan command output, retained 14 days.

Job `deliver` (`needs: plan`, `if: needs.plan.outputs.has_update == 'true'`, `contents: write` + `pull-requests: write`, `timeout-minutes: 10`):

1. Checks out `main` with `persist-credentials: false`; no git credentials are persisted.
2. Downloads the plan artifact for the same run.
3. Runs `node scripts/sync-release.mjs --deliver "$RUNNER_TEMP/erse-plan" --site-root "$GITHUB_WORKSPACE"`, which revalidates the plan against the current checkout and official remote base, then creates or updates exactly one automation branch and PR (see sections 20–21).
4. Appends delivery output to the step summary and uploads `erse-delivery.txt` (`always()`).

Neither job commits to `main`, force-pushes, merges, deploys, creates releases, dispatches other repositories, or uploads installer bytes.

## 18. Permissions, concurrency, and artifacts

- Workflow default `permissions: contents: read`; `plan` keeps `contents: read`; `deliver` requests only `contents: write` and `pull-requests: write`.
- No `pages: write`, `id-token: write`, `actions: write`, or `deployments: write`.
- `concurrency: group: release-sync, cancel-in-progress: false` serializes plan+delivery runs so overlapping triggers cannot race on the same branch or PR; a queued run waits rather than cancelling an in-flight delivery.
- `timeout-minutes`: 20 for plan, 10 for deliver; API requests time out after 20 s; installer downloads after 180 s.
- Artifacts via `actions/upload-artifact@v4` (14-day retention): plan artifacts (`erse-plan-<run_id>`: `plan.json`, `report.txt`, `candidate/release.json`, `proposed/*`, `pr-body.md`, and command output) and delivery log (`erse-delivery-<run_id>`). Installer bytes live only in a cleaned OS temp directory and are never uploaded. Token values and temp paths never appear in artifacts or the PR body.

## 19. Dry-run / plan mode

`node scripts/sync-release.mjs --plan --out <dir> [--site-root <dir>]` is the local dry run for delivery:

1. Preflights the output directory before any tests or network calls: it must resolve outside the website repository, not traverse a symlink, and be new or empty. Nothing is written on failure.
2. Runs the regression test suite itself (Node `node:test`) and requires a passing result.
3. Discovers the latest official stable release, verifies the installer (size, streamed SHA-256, official GitHub digest when present), and cleans up installer bytes.
4. Diagnoses `no_change` or `update` (or fails on downgrade/ambiguity/invalid verification), renders the candidate in an isolated temporary checkout of the allowed files, validates the seven pages, JSON-LD, no-JS static content, historical preservation, idempotence, and file boundary.
5. Writes `plan.json`, `report.txt`, and `candidate/release.json`; for updates it also writes `proposed/*` (all 8 allowed files) and `pr-body.md`. It prints the report and exits `0`.

`--plan` makes **zero remote Git mutations**: it performs only read-only GitHub API requests and an installer download from official hosts, and never modifies the actual repository checkout or site pages. A `no_change` plan writes no `proposed/` tree or PR body. This is the recommended way to test the delivery payload locally.

Verification taxonomy (do not conflate these):

- **YAML syntax/static workflow checks**: parse `.github/workflows/sync-release.yml` and static tests on triggers/jobs/permissions/commands.
- **Mocked delivery tests**: Node tests drive `publishReleaseDelivery`/CLI gates against a mocked GitHub REST API and fake HTTP responses; they prove branch/PR/guard/escaping logic without touching GitHub.
- **Local isolated integration**: `--plan` against the real official release, plus applying the resulting candidate to a temp copy and validating it with `--apply`/`validate-release.mjs`.
- **Actual GitHub Actions execution**: NOT TESTED locally; requires a pushed workflow run and is never claimed as production-verified until observed on GitHub. Real `--deliver` against GitHub is likewise not run in local-only sessions.

## 20. PR delivery protocol

`publishReleaseDelivery` runs only after `loadAndValidatePlanArtifacts` accepts the plan against the local checkout and the allowed-file boundary.

Constants and identifiers:

- Allowed changed files: `data/release.json` plus exactly the seven marked pages: `index.html`, `documentation/index.html`, `privacy/index.html`, `changelog/index.html`, `features/knowledge-graph/index.html`, `features/local-knowledge-management/index.html`, `features/web-clipper/index.html`.
- Deterministic branch: `automation/echo-release-v<version>` (for update plans only; derived from the validated candidate version, e.g. `automation/echo-release-v1.4.0`).
- Commit and PR title: `chore(release): sync ECHO Knowledge v<tag>` (e.g. `chore(release): sync ECHO Knowledge v1.4.0`).
- Commit author/committer: `github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>`.
- PR base: `main`; head: the automation branch; non-draft; body recomputed from the validated plan/checks (never trusted from the artifact's `pr-body.md` text).

Remote base and stale-plan protection:

- Reads remote `main` ref and its commit/tree (rejects truncated trees).
- Compares the Git blob SHA-1 of every allowed file in remote `main` against the local checked-out `--site-root`; any mismatch fails with "Remote main file ... differs from the local checked-out base used for the plan; regenerate the plan." Local `data/release.json` must also equal the validated plan's base manifest.
- No remote blob contents are fetched or trusted, and no files outside the allowed set are considered.

Branch handling:

- If the deterministic branch does not exist: creates a tree from the remote `main` tree with the eight allowed files replaced, creates one commit whose parent is remote `main` and whose message/authorship match the expected constants, then creates `refs/heads/automation/echo-release-v<version>`. Creation failure stops delivery; it never force-pushes or updates an existing ref.
- If the branch exists: inspects its head commit and tree; it must have exactly one parent equal to remote `main`, exact expected commit message, exact bot author/committer name+email, and every allowed file must match the expected proposed content for changed files / remote base content for unchanged files. Unexpected commits, messages, authorship, modified files outside the allowed set, or wrong content fail closed with manual cleanup required. A valid existing branch is reused without creating commits or refs.

Pull request handling:

- Lists open PRs and filters for the automation branch as head. The PR list is paginated and any `Link` `rel="next"` fails closed as "pull request list is paginated" rather than risking a missed duplicate.
- The PR preflight runs before any branch/tree/commit creation: an unexpected or paginated PR list fails closed first, so an existing PR never leads to new remote objects. An open PR whose automation branch is missing or unexpected fails closed instead of creating objects. This narrows the race window but does not remove GitHub's own concurrency races; `concurrency: group: release-sync` still serializes runs.
- More than one matching open PR fails closed before any write.
- Exactly one matching open PR: updates its title/body via `PATCH`; the returned PR must still be open with expected base/head.
- Zero matching open PRs: creates one PR (`POST`) with expected title/body/base/head; the returned PR must be open with expected base/head.
- All writes are limited to `/git/trees`, `/git/commits`, `/git/refs` (new branch only), `/pulls`, and `/pulls/<n>` (open PR update). The client never calls merge endpoints, deployment endpoints, release endpoints, `PATCH /git/refs`, or any `main` ref write, and never runs `git push`.

## 21. PR body

The PR body is rebuilt deterministically from the validated manifest, verification summary, allowed changed-file list, validation checks, and current warnings. It contains:

- A short statement that the PR was generated from the official stable release and requires human review (not merged/deployed/force-pushed).
- A compact previous/new table: version, official tag, release title, publication timestamp, release-notes URL, installer filename, architecture, installer size (`bytes` formatted), and SHA-256.
- Official release URL and installer verification block: PASS status, isolated temp download/verification and cleanup statement, verified bytes, verified SHA-256, and official GitHub digest comparison result.
- Changed files block with version/date, file count, synchronized page count (`7 of 7`), and the explicit list of the eight files.
- Validation results block: manifest/schema/canonical URLs, seven-page static validation, historical-content preservation, static no-JS content, JSON-LD, regression tests (counts/command), and file boundary.
- Warnings/deferred checks: manual changelog release-note prose and latest commit line, screenshots/visual assets untouched, and browser visual/keyboard/no-JS runtime checks not performed by the workflow.
- A human review checklist (confirm manual prose, confirm no unrelated changes, approve/merge normally, let `Deploy GitHub Pages` publish after merge).

All interpolated metadata and warnings are escaped (HTML entities, markdown table pipes, inline code/links) so release titles or warnings cannot inject markdown/HTML. The body never includes tokens, authorization headers, temp filesystem paths, installer bytes, or unverified metadata.

## 22. Failure handling, concurrency, and duplicate events

- **No update**: plan status `no_change`; `deliver` job is skipped (`has_update` false); CLI `--deliver` exits `0` without a token and makes zero GitHub API requests. No branch, PR, or repository mutation is made.
- **Verification or validation failure**: plan exits non-zero; no plan artifacts beyond preflight, no `deliver` job, no remote mutation. A failed plan never modifies the site checkout.
- **Duplicate events / concurrent triggers**: workflow concurrency (`group: release-sync`, `cancel-in-progress: false`) serializes runs; if two updates still overlap, the second run reuses the valid deterministic branch and updates the single PR, or fails closed on any unexpected state or duplicate open PR.
- **Existing branch modified manually or unexpectedly**: delivery fails safely with guidance for manual cleanup; it never overwrites or force-pushes.
- **Remote changed after planning**: base blob comparison fails, requiring a fresh plan run.
- **GitHub API errors/timeouts/rate limits/redirects**: explicit errors with token redaction; delivery stops before subsequent writes.
- **Rollback/recovery**: no destructive action is attempted against remote state or local checkout. On failure, inspect the error, rerun the workflow (`workflow_dispatch`) or clean up the automation branch/PR manually if it is in an unexpected state; never force-push. Local temp sites and installer directories are cleaned up by the code and tests.

## 23. Review, merge, and Pages deployment

1. A human reviews the PR metadata, body, changed-file list (8 files), and diff; the PR body lists manual items that ERSE does not derive (release-note prose, latest changelog commit line, screenshots, version-specific manual prose).
2. Manually adjust non-ERSE prose/assets on the branch only if needed and approved.
3. Ensure required checks pass, then approve and merge the PR through normal protected-branch controls.
4. Merge to `main` triggers the existing `.github/workflows/deploy-pages.yml` unchanged; ERSE does not deploy, dispatch Pages workflows, or merge.

## 24. Cross-repository dispatch

The product repository may notify this website repository by sending a `repository_dispatch` event of type `echo-release-published` **after** its own release is published. ERSE does not configure, trigger, or send dispatches from this repository. Requirements for the sender side:

- A credential allowed to create repository dispatch events on `dharunram-lgtm/echo-knowledge-website` (for example a fine-grained PAT scoped to that repository with contents read/write permission for dispatch, or a GitHub App installation token with equivalent access), stored only as a secret in the **product** repository, for example `WEBSITE_DISPATCH_TOKEN`.
- An HTTP call to `POST https://api.github.com/repos/dharunram-lgtm/echo-knowledge-website/dispatches` with `Accept: application/vnd.github+json`, `Authorization: Bearer <token>`, and body `{"event_type":"echo-release-published"}`.
- The website workflow does not trust any `client_payload`; it always re-discovers from the official API.

## 25. Example sender workflow (documented, not configured here)

Illustrative snippet for the product repository only; do not add it to this repository and do not commit real tokens:

```yaml
name: Notify website
on:
  release:
    types: [published]
permissions:
  contents: read
jobs:
  dispatch:
    runs-on: ubuntu-latest
    steps:
      - name: Send echo-release-published dispatch
        env:
          DISPATCH_TOKEN: ${{ secrets.WEBSITE_DISPATCH_TOKEN }}
        run: |
          curl -fsS -X POST \
            -H "Accept: application/vnd.github+json" \
            -H "Authorization: Bearer $DISPATCH_TOKEN" \
            -H "X-GitHub-Api-Version: 2022-11-28" \
            https://api.github.com/repos/dharunram-lgtm/echo-knowledge-website/dispatches \
            -d '{"event_type":"echo-release-published"}'
```

Consider gating the dispatch to stable, non-prerelease releases; the website side re-verifies everything regardless. Rotate/revoke the secret if exposed; never print it.

## 26. Local runbook

```powershell
# 1. Offline checks and tests (no network, no writes)
node --test tests/release-sync/*.test.mjs
node scripts/sync-release.mjs --check
node scripts/validate-release.mjs

# 2. Read-only remote check (downloads installer to OS temp, verifies, cleans up)
node scripts/sync-release.mjs --check-remote
# exit 0 = synchronized, exit 2 = update available, exit 1 = error

# 3. Dry-run delivery plan outside the repository (zero remote mutations)
$planDir = Join-Path $env:TEMP ("erse-plan-" + [guid]::NewGuid().ToString("N"))
node scripts/sync-release.mjs --plan --out $planDir
# inspect $planDir\plan.json, report.txt, candidate\release.json, proposed\*, pr-body.md

# 4. Apply the candidate to an isolated temp site copy and validate
node scripts/sync-release.mjs --apply "$planDir\candidate\release.json" --site-root "$env:TEMP\erse-site"
node scripts/validate-release.mjs --manifest "$planDir\candidate\release.json" --site-root "$env:TEMP\erse-site"
node scripts/validate-release.mjs --site-root "$env:TEMP\erse-site"   # after copying candidate to temp site manifest
```

## 27. Troubleshooting and recovery

- **HTTP 403/429 rate limit:** wait for the reported reset/retry time or provide a read-only `GITHUB_TOKEN`/`GITHUB_API_TOKEN`; never commit tokens.
- **SHA-256 mismatch / size mismatch:** treat as a hard stop; confirm the official release asset digest and rerun. Do not edit the checksum manually without independent verification.
- **Pagination incomplete / loop / >20 pages:** the API response is unexpected; investigate before trusting any candidate.
- **Network `fetch failed`:** transient local/DNS/proxy failures can abort `--plan`/`--check-remote` before artifacts are written; rerun. No remote mutation occurred.
- **Marker contract error:** a page has an added, removed, or duplicated `data-release-field`, or a template error; update the page or the contract intentionally in code, not by bypassing validation.
- **`--apply` refuses to write:** marker/JSON-LD/contract validation failed; no files were changed.
- **`--out` refused (`inside the website repository` / `new or empty`):** choose a new or empty directory outside the repository.
- **Tampered/expired plan (`does not match`, `base manifest does not match`, `does not match changedFiles`, `unexpected file outside`):** regenerate the plan against the current checkout; never hand-edit plan artifacts.
- **`Remote main file ... differs` or `Local base manifest differs`:** the branch advanced or the checkout changed after planning; rerun the plan.
- **`Existing automation branch ...` unexpected state:** someone or another process modified `automation/echo-release-v<version>`. Inspect the branch/PR manually, then delete or repair it before rerunning; ERSE will not overwrite or force-push it.
- **`Multiple open pull requests` / `pull request list is paginated`:** close duplicates manually or inspect the paginated PR list; delivery stops before writing.
- **`delivery requires GITHUB_TOKEN or GITHUB_API_TOKEN`:** set the token only for update deliveries; no-change deliveries need no token.
- **GitHub Actions plan outputs missing:** check that `plan.json` was produced and the step's inline Node command parses `status`/`has_update` into `$GITHUB_OUTPUT`; inspect the uploaded `erse-plan-<run_id>` artifact and step summary.

## 28. Testing and verification

Run all ERSE tests with Node 24 built-ins only:

```bash
node --test tests/release-sync/*.test.mjs
node --check scripts/lib/release-core.mjs
node --check scripts/lib/release-remote.mjs
node --check scripts/lib/release-delivery.mjs
node --check scripts/sync-release.mjs
node --check scripts/validate-release.mjs
node --check script.js
```

Current suite (56 tests): semver parsing/comparison; manifest schema negatives; template/marker/attribute/JSON-LD rendering and idempotence; historical preservation; marker contract failures; no-partial-write behavior; validation errors; CLI modes/exit codes/temp-site round trips; GitHub API discovery pagination/completeness/duplicates/errors/rate/timeouts; token header handling/redaction; installer streaming/redirect host allowlist/size/digest/temp cleanup; candidate manifest building/comparison; delivery allowed-file boundary and branch/PR title derivation; isolated delivery plan and repository preservation; no-change/downgrade/ambiguous-metadata/bad-verification rejection; plan artifact writing/reloading/tamper/stale-base rejection; PR body metadata/escaping/no-secrets; mocked GitHub delivery creating one branch/commit/PR without touching main; no-change zero requests; existing verified branch reuse and PR update; duplicate PR/pagination/unexpected branch/stale remote base/truncated tree failures; token validation and error redaction; CLI `--plan`/`--deliver` preflight and token gates; workflow static trigger/job/permission/command assertions. Network tests use mocked fetch/streams and fake bytes; no real installer is downloaded by tests.

A local Stage 6 isolated integration (outside the repository) verified real v1.4.0 discovery/download/SHA-256/size/URLs, candidate manifest, isolated rendering of the seven pages, navbar/downloads/date/filename/architecture/size/checksum/copy attribute/JSON-LD/history/assets/links/duplicate IDs/no-JS, idempotence, and zero unrelated file changes, without modifying the actual v1.3.0 checkout. Negative cases (prerelease, draft, downgrade, invalid checksum, partial download, no-change) are covered by automated tests. Actual GitHub Actions execution and real PR creation remain NOT TESTED until run on GitHub with approval.

## 29. Current status (working tree only)

As of 2026-12-24, Stage 5 and Stage 6 changes are present in the local working tree only (unstaged/uncommitted) on `main` at `753624f`: ERSE core/remote/delivery libraries, CLI, validator, tests, `data/release.json` (v1.3.0 canonical snapshot), marked pages/JSON-LD updates for v1.3.0, `.github/workflows/sync-release.yml` (`plan` + `deliver`), and docs. The actual site manifest/pages remain at v1.3.0 even though the official latest stable product release is v1.4.0; the verified candidate is intentionally not applied. The workflow has never run on GitHub, `deploy-pages.yml`/`script.js`/styles/assets are untouched, and no branch, commit, push, PR, dispatch, or deployment has been performed by Stage 6. `docs/PROJECT_CONTEXT.md` records the same state.

## 30. Limitations and non-goals

- No automatic merge, push to `main`, deploy, release creation, or cross-repo dispatch.
- No release-note authoring or commit-hash derivation; manual changelog prose remains reviewed content.
- No screenshot recapture or visual diffing; screenshots remain manual.
- No browser-based visual, keyboard, or no-JS runtime verification in automated tests; those remain manual or deferred.
- Real GitHub Actions execution, real PR creation, and GitHub API behavior variations are not verified in local-only sessions; mocked tests cannot prove repository settings such as branch protection or bot permissions.
- No third-party dependencies, package manager, lockfile, bundler, or backend.
- GitHub API schema/API changes or repository renames require updating the constants and tests.
- The installer is verified only insofar as size, byte count, SHA-256, and GitHub-published digest checks allow; Authenticode signature validation and malware scanning are out of scope.
- Delivery assumes the workflow's ephemeral token can create refs and PRs on the repository (`contents: write`, `pull-requests: write`); protected-branch rules on `main` must still allow human merges only and will naturally restrict direct pushes.

## 31. Maintenance and versioning

- `schemaVersion` is `1` for the release manifest; `PLAN_SCHEMA_VERSION` is `1` for plan artifacts; breaking changes require coordinated updates to writer, loader, tests, and docs.
- Product repository and filename/architecture conventions are constants in `scripts/lib/release-core.mjs`; website repository, base branch, allowed file set, automation author, branch/PR naming, and plan schema are constants in `scripts/lib/release-delivery.mjs`, with tested negatives in `tests/release-sync/`.
- `PAGE_CONTRACT` counts and JSON-LD rules in `release-core.mjs` must be updated deliberately whenever page markers are added/removed; tests and `--check` enforce the contract.
- Action versions in the workflows can be pinned to commit SHAs as a separate supply-chain hardening step.
- `docs/PROJECT_CONTEXT.md` records release state, stage status, and deferred work; keep it updated alongside future operations.
