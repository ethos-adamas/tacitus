---
name: release
description: >-
  Cut and publish a Tacitus version release whenever a feature or bug fix is
  completed, or when asked to bump version, tag, update CHANGELOG.md, or
  publish a GitHub Release.
---

# Tacitus Release Workflow

Execute every step in order whenever shipping a feature, bug fix, or release on Tacitus.

## 1. Pick the next SemVer version

Inspect current tags and published GitHub Releases:

```bash
git tag -l --sort=-v:refname | head -n 5
gh release list --limit 5
```

Choose `X.Y.Z` with **no leading `v`** (enforced by `.github/scripts/release-title.mjs`):
- **Patch** (`X.Y.(Z+1)`): bug fixes only.
- **Minor** (`X.(Y+1).0`): backwards-compatible features.
- **Major** (`(X+1).0.0`): breaking changes.

**Done when:** `X.Y.Z` is strictly greater than both the latest git tag and the latest GitHub Release.

## 2. Bump all version manifests and lockfiles

Set `version` to `X.Y.Z` in every workspace manifest:
- `frontend/package.json` (`frontend/src-tauri/tauri.conf.json` reads from it)
- `backend/Cargo.toml`
- `protocol/Cargo.toml`
- `frontend/src-tauri/Cargo.toml`
- `frontend/src-tauri/plugins/identity/Cargo.toml`

Refresh both Cargo lockfiles offline so external dependencies stay pinned:

```bash
cargo update --workspace --offline
cargo update --manifest-path frontend/src-tauri/Cargo.toml --workspace --offline
```

**Done when:** all 7 manifests/lockfiles match `X.Y.Z` and `git diff Cargo.lock frontend/src-tauri/Cargo.lock` shows only Tacitus workspace crates updated.

## 3. Update root `CHANGELOG.md` for end users

Add `## X.Y.Z` at the top of `CHANGELOG.md` with a concise lead paragraph and bullet points written in plain, everyday Italian. Because the app renders `CHANGELOG.md` directly inside *Novità e versioni* and publishes the same section as GitHub Release notes, describe strictly what changes for the person using Tacitus — express every benefit in user terms and omit software, protocol, library, storage, or architectural internals.

**Done when:** `## X.Y.Z` sits at the top of `CHANGELOG.md` and `npx vitest run src/domain/__test__/changelog.test.ts` (in `frontend/`) passes.

## 4. Verify build, tests, and Rust workspace

Run the full verification suite:

```bash
cd frontend && npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

Run `cargo check --workspace` from repo root, plus the relevant Playwright E2E specs (`npx playwright test ...`) for UI or behavioral changes.

**Done when:** every check exits 0 and `frontend/dist/version.json` reports `"version": "X.Y.Z"`.

## 5. Commit, create annotated SemVer tag, and push

Stage only the intended tracked/new release files explicitly (`git add <paths>`) so unrelated untracked files stay untouched.

```bash
git commit -m "chore(release): release Tacitus X.Y.Z (<short summary>)"
git tag -a X.Y.Z -m "Tacitus X.Y.Z"
git push origin main X.Y.Z
```

**Done when:** `git log -1 --decorate` shows `main`, `origin/main`, and tag `X.Y.Z` pointing to the release commit.

## 6. Publish the GitHub Release and verify package workflows

Extract the exact `## X.Y.Z` section body from `CHANGELOG.md` and publish the GitHub Release via `gh`:

```bash
node -e '
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const ver = process.argv[1];
const md = fs.readFileSync("CHANGELOG.md", "utf8");
const head = new RegExp(`^## ${ver.replace(/\./g, "\\.")}(?:\\s+—.*)?\\r?\\n+`, "m").exec(md);
if (!head) throw new Error(`Missing CHANGELOG.md section for ${ver}`);
const rest = md.slice(head.index + head[0].length);
const nextIdx = rest.search(/^## /m);
const notes = (nextIdx === -1 ? rest : rest.slice(0, nextIdx)).trim();
execFileSync("gh", ["release", "create", ver, "--title", ver, "--notes", notes, "--latest"], { stdio: "inherit" });
' X.Y.Z
```

(Pass `--latest=false` instead of `--latest` only when backfilling an older tag.)

Confirm the published release and check that the `Release title`, `Frontend`, and `Backend` GitHub Actions workflows (which build and push the `ghcr.io/ethos-adamas/tacitus-fe` and `ghcr.io/ethos-adamas/tacitus-be` packages) run cleanly:

```bash
gh release view X.Y.Z
gh release list --limit 5
gh run list --limit 6
```

**Done when:** `gh release list --limit 5` shows `X.Y.Z` marked `Latest` with matching `CHANGELOG.md` notes, and CI package workflows for the release commit are queued or green.
