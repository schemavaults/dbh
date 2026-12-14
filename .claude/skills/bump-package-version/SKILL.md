---
name: bump-package-version
description: Bumping the @schemavaults/dbh package version and keeping the version examples in README.md in step with it. Use whenever you change the `version` field in package.json, prepare a release, or finish a change that should ship in a new published version of the package. Also use when the user says "bump the version", "release", "publish" or "cut a new version".
---

# Bumping the @schemavaults/dbh version

Every push to `main` runs `.github/workflows/build-test-and-publish.yml`, which:

- publishes the package to npmjs (https://www.npmjs.com/package/@schemavaults/dbh) and GitHub Packages, and
- pushes `ghcr.io/schemavaults/dbh/postgres-ws-proxy` tagged `latest` and with the `package.json` version.

npm refuses to publish a version that already exists, so a change meant to ship
needs a new version. README.md is also the package's page on npmjs.com, so its
examples must name the version being published. **A version bump is not done
until README.md matches it.**

## Steps

1. **Find the latest published version.**

   ```bash
   npm view @schemavaults/dbh version
   ```

   Compare it with `version` in `package.json`. If `package.json` is already
   ahead of npm, an unpublished bump is pending (earlier on this branch or on
   `main`). Keep it unless the change you're shipping needs a bigger bump. Either
   way, still check README.md (step 4).

2. **Choose the new version.** The package is pre-1.0. Follow the repository's
   history:
   - **minor** (`0.15.x` → `0.16.0`): new features, new CLI commands or options,
     breaking changes, dependency or runtime upgrades that consumers notice.
   - **patch** (`0.15.0` → `0.15.1`): bug fixes and documentation-only changes.

   Never reuse a version that is already on npm.

3. **Update `package.json`.** Change only its `version` field. `bun.lock` does
   not record the root package's version, so it does not need to change.

4. **Update every README.md example that pins the package version.** Today this
   is the docker-compose mapping under "Usage → In your docker-compose.yml":

   ```md
   # NPM Package: @schemavaults/dbh@X.Y.Z => ghcr.io/schemavaults/dbh/postgres-ws-proxy:X.Y.Z
   ```

   Both halves must carry the new version, because the proxy image is tagged
   with the package version. Find every pinned reference with:

   ```bash
   grep -nE '@schemavaults/dbh@[0-9]|postgres-ws-proxy:[0-9]' README.md
   ```

   Also search README.md for the old version string, in case an example pins it
   some other way.

   Leave these alone:
   - the npm version badge at the top of README.md, which updates itself;
   - versions of other software, such as `postgres:17.7`, `Bun >= 1.4.4` and
     `Node.js >= 22.15`;
   - `latest` tags.

   If you add a README example that pins the package version, use the version
   from `package.json`. If the grep pattern above would not find it, extend the
   pattern in this skill.

5. **Verify.** This should print nothing:

   ```bash
   VERSION=$(bun run --silent version)
   grep -nE '@schemavaults/dbh@[0-9]|postgres-ws-proxy:[0-9]' README.md | grep -v -F "$VERSION"
   ```

6. **Commit the bump with the change it ships**, on the same branch or pull
   request. Use a message like `Bump version to X.Y.Z`, or mention the bump in
   the change's own commit message.
