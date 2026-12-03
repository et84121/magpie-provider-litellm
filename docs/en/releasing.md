# Releasing and signature verification

繁體中文：[docs/releasing.md](../releasing.md)

All releases are built and published solely from GitHub Actions, never via `npm publish` from a laptop, so npm Sigstore provenance and GitHub build attestations trace directly to CI's OIDC identity.

## Local checks and CI

Before tagging a release, run the same checks as `.github/workflows/ci.yml` (CI runs on `ubuntu-latest` with Bun `1.4.5`):

```bash
bun install --frozen-lockfile
bun check
bun run lint
bun fmt --check src tests
bun test
```

## Tag-driven release workflow

After bumping `version` in `package.json`, push a matching `v*` tag to trigger `.github/workflows/publish.yml`:

```bash
git tag v0.1.2 && git push origin v0.1.2
```

The workflow runs three jobs in order (scoped by concurrency group `publish-<ref>`, with `cancel-in-progress: false`):

1. **`ci`**: calls `ci.yml` (`bun check`, lint, fmt, test) and stops on any failure.
2. **`publish`** (Node 24):
   - Verifies npm CLI is at least `11.5.1` (minimum for Trusted Publishing).
   - Confirms the git tag (`v<version>`) matches `package.json` `version`.
   - Runs `npm pack --pack-destination dist` to produce the tarball.
   - Runs `actions/attest-build-provenance@v4` on `dist/*.tgz` (verifiable via `gh attestation verify`).
   - Checks `https://registry.npmjs.org/magpie-provider-litellm/<version>`: if already published, skips `npm publish` (exits 0) so reruns are idempotent.
   - Otherwise runs `npm publish ./dist/*.tgz --provenance --access public` (writes `NPM_TOKEN` to `~/.npmrc` only when set; otherwise uses OIDC).
   - Uploads `dist/*.tgz` as the `package` artifact and creates the GitHub Release with the tarball attached if it does not already exist.
3. **`verify`**:
   - Polls the npm registry (up to 72 attempts × 5 seconds) until `dist.attestations.url` appears.
   - Installs `magpie-provider-litellm@<version>` (`--ignore-scripts`) in a temp directory and retries `npm audit signatures` (up to 10 attempts × 15 seconds while npm indexes the attestation).
   - Downloads the published tarball via `npm pack magpie-provider-litellm@<version>` and checks it with `gh attestation verify` against the GitHub repository.

To re-run only verification for an already-published version (skipping `ci` and `publish`):

```bash
gh workflow run publish.yml -f version=0.1.2
```

## Bootstrap and switching to Trusted Publisher (no long-lived tokens)

Before a package exists on npm, there is no package page to bind a Trusted Publisher to. One `publish.yml` handles both phases: when `NPM_TOKEN` is absent, npm CLI falls back to OIDC automatically.

### Phase 1: Initial bootstrap (completed for `0.1.0`)

1. Create a short-lived granular access token on npmjs.com: Packages → All packages, Read and write, and **tick bypass 2FA** (equivalent to a Classic automation token; without it CI stops at `EOTP`).
2. Save it as the GitHub repo secret `NPM_TOKEN`.
3. Push the tag to publish.

> npm announced that starting January 2027, bypass-2FA tokens can no longer publish directly and can only stage releases for 2FA approval ([announcement](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)). Future bootstraps will need staged publishing or an interactive 2FA first publish.

### Phase 2: OIDC Trusted Publisher (active since `0.1.1`)

1. Go to npmjs.com → package → Settings → Trusted Publisher → GitHub Actions:
   - Organization or user: `et84121`
   - Repository: `magpie-provider-litellm`
   - Workflow filename: `publish.yml`
   - Tick Allow `npm publish`
2. Delete the `NPM_TOKEN` secret from GitHub repo secrets.
3. Set Publishing access to "Require two-factor authentication and disallow tokens".

`NPM_TOKEN` has been removed from this repo; OIDC is now the only publish path.

## User-side verification

Verify provenance and signatures locally after installing or downloading a release:

```bash
# Inspect the provenance attestation URL on npm
npm view magpie-provider-litellm dist.attestations.url

# Verify registry signatures and attestations after installing
npm audit signatures

# Verify the GitHub build attestation against a release tarball
gh attestation verify magpie-provider-litellm-<version>.tgz --repo et84121/magpie-provider-litellm
```
