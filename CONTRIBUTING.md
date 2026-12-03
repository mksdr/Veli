# Contributing to Veli

Use the Node version in `.nvmrc` and install dependencies with `npm ci`.
Before opening a PR, run the verification commands in the README.

## Conventional Commits

PR titles must follow Conventional Commits:

```text
<type>(<optional scope>)!: <description>
```

Scope and `!` are optional. Descriptions may be English or Korean. Allowed types:
`feat`, `fix`, `perf`, `revert`, `docs`, `style`, `refactor`, `test`, `build`, `ci`,
`chore`. Examples:

```text
feat(keys): add key export
fix(crypto): 잘린 암호문 거부
chore(deps): update development tools
chore(master): release 3.2.4
```

The `conventional-pr-title` check validates titles, including Renovate and
release PRs. Individual branch commits do not need this format because PRs are
squashed. Use **Squash and merge**. By default, use the PR title and body as the
squash commit title and body. For a Renovate update that needs a release, follow
the squash commit title rules under [Dependency updates](#dependency-updates).
Do not replace the title with a generic merge message.

## Versions and compatibility

Veli uses SemVer (`MAJOR.MINOR.PATCH`): `feat` increases MINOR; `fix` and `perf`
increase PATCH. Other types alone do not create a release. Breaking changes of
any type increase MAJOR. Mark breaking changes with `!` in the title or a
`BREAKING CHANGE:` footer in the PR body, and explain migration steps:

```text
feat(keys)!: change the key export interface

BREAKING CHANGE: Explain the compatibility change and required migration here.
```

A PR should represent one logical change. Release Please selects the largest
required bump across merged PRs.

`package.json` is the source of the application version. The UI reads it directly.
Do not manually bump versions or rewrite past changelog entries. Release Please
updates package metadata, the lockfile, its manifest, and the changelog in a
release PR. The changelog starts at v3.0.0 and uses `## vX.Y.Z` headings without
dates; the release workflow applies this format to newly generated entries.
Review and merge that PR when ready to publish.

Application versions do not change hat.sh file signatures or the encrypted file
format. File-format compatibility changes require explicit compatibility review.
See [Release operations](docs/releases.md) for setup and recovery.

## Dependency updates

Renovate opens routine update PRs on Mondays (UTC). Use the Dependency Dashboard
issue to approve individual major updates before Renovate opens their PRs.
Vulnerability-fix PRs can open outside that schedule without dashboard approval.
Review and squash-merge update PRs after the required checks pass.

Renovate uses `chore(deps)` for routine updates and `fix(deps)` for
vulnerability-fix PRs. Renovate may reset a manually edited PR title. In the
**Squash and merge** dialog, verify the final commit title before confirming.
Use `fix(deps): ...` for a dependency fix that needs a release, or add `!`
after the type and scope for an application compatibility break.

PR checks require the Node version in `.nvmrc` to match the builder image tag
in `Dockerfile`. For a Node major upgrade, update both files and `engines.node`
in `package.json` together in a manual PR.
