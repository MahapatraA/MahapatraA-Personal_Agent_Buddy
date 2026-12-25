# M25 — Pre-release security and source-publication review

**Snapshot:** 2026-12-25, merged M24 (`2c37d4c7f5c4d653849aed386707c8cac321f3b3`). Results are point-in-time, not a certification, independent penetration test or guarantee of safety. No changes to repository visibility, tags, history or license were made in this milestone.

## Findings

| Priority | Evidence | Status / next action |
|---|---|---|
| P0 | Repository metadata reported public visibility and no selected license. | Maintainer must confirm the intended publication state and select a license before announcing a licensed open-source release. |
| P0 | Historical content screening: 32 branch refs, zero tag refs, 60 reachable commits, 39 distinct trees, 615 unique file blobs, 261 unique paths. All enumerated blobs were screened (578 verified by matching local Git blob IDs and sizes, 37 fetched remotely). No configured signature or credential-filename matches. | Targeted screen passed for enumerated content; repeat with an independent history-aware scanner and inspect private/hidden refs or retained content not returned by the API. Revoke/rotate any exposed credential; removal alone is insufficient. |
| P1 | Commit metadata contains non-no-reply email addresses. | Maintainer should approve the exposure and decide whether to use a GitHub-provided no-reply email for future commits. No historical rewrite performed. |
| P1 | Main was reported unprotected; no repository rulesets returned. | Maintainer should require PR review and successful Backend, Mobile and Deployment CI before merging; restrict force-push and deletion. Administration settings were not changed. |
| P1 | CI used mutable action tags and default checkout credential persistence. | Pinned the existing v4 actions to the observed commit SHAs, disabled persisted checkout credentials and bounded CI duration. Dependency updates require review and CI. |
| P1 | Tracked-file guard had limited signatures and silently skipped some files. | Expanded credential patterns and names; fail closed on unreadable, oversized, binary or non-UTF-8 files pending deliberate review. Added local history screen and regression tests, including a deleted credential on another branch. |
| P1 | npm audit reported zero known advisories in both lockfiles at the review time. Ten Dependabot PRs were open. | Do not merge upgrades blindly; review each separately, preserve Expo/native version alignment and run all checks. |
| P1 | Dependency declarations: 358 backend and 673 mobile lockfile entries; every entry has a declared license. | Inventory available via script; maintainer must verify upstream license/notice texts and distribution obligations. No blanket compatibility finding or project license decision. |
| P2 | 31 returned PR records and available issue/PR-comment collections were screened; no configured matches. Six M24 PR/main CI job logs were screened; no configured matches. No available Actions artifacts or GitHub releases returned. | Older Actions logs (242 listed workflow runs at review time), review texts and hidden/removed content were not exhaustively inspected. Review privately as appropriate. |

## Reproduce locally

Use a complete, authorized clone or mirror and fetch all intended refs before screening. The local script inspects refs present in that clone, not remote-only refs or GitHub metadata. Do not publish private audit output.

```sh
node scripts/check-repository-secrets.mjs
node --test scripts/secret-rules.test.mjs
node scripts/audit-git-history.mjs
node scripts/dependency-license-inventory.mjs
node scripts/dependency-license-inventory.mjs --full
(cd backend && npm audit --audit-level=moderate)
(cd mobile && npm audit --audit-level=moderate)
```

A match or unreviewed file must be inspected privately, even if it appears to be a fixture. No scanner is complete: generic passwords, personally identifying content, embedded content and secrets without distinctive signatures need manual/independent review. The script prints rule IDs and paths/object IDs, never matching credential values. Inspect GitHub settings and content separately.

## Declared dependency license inventory

Most entries declare MIT, Apache-2.0, ISC, BSD or 0BSD. Review other declarations explicitly, including MPL-2.0 (lightningcss and platform packages), CC-BY-4.0 (caniuse-lite), BlueOak-1.0.0, Python-2.0, Unlicense and dual-license expressions such as node-forge's BSD-3-Clause OR GPL-2.0. Lockfile metadata is not authoritative proof of licensing; inspect actual upstream notices, bundled/native dependencies, Docker base images, and any redistributed assets. No third-party notices or license texts are represented as cleared merely by this inventory.

## Release decision

Source publication approval: **pending maintainer approval** (visibility already public at snapshot). Stable/service distribution: **not approved**. Follow [RELEASE.md](RELEASE.md), including live provider and device validation, account/data lifecycle controls, verified deployment and independent security review. For reporting, use [SECURITY.md](SECURITY.md).
