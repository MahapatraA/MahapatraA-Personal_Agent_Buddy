# Buddy development contract

Read this file, [REMEDIATION_ROADMAP.md](REMEDIATION_ROADMAP.md), [PROGRESS.md](PROGRESS.md), and [RELEASE_ACCEPTANCE.md](RELEASE_ACCEPTANCE.md) at the start of every task, including fresh chats and model changes. The immutable F1–F21 titles in RELEASE_ACCEPTANCE.md are canonical; never substitute interim milestone labels. Read [F20_BASELINE.md](F20_BASELINE.md) for immutable audit rows and [F20_CURRENT.md](F20_CURRENT.md) for their current statuses. The linked F20 audit remains the source of record. Chat memory is not authoritative.

## Execution rules
1. Resolve latest main and verify the preceding PR was merged. Read the latest progress record. If a PR is open, resume its scope rather than starting the next phase.
2. Obtain the owner's next instruction. Generate a complete, standalone implementation prompt using the template below, the next unfinished phase and exact audit criterion IDs and wording. Do not execute a newly generated prompt until the owner authorizes implementation. A request to continue implementation is authorization only for its stated scope.
3. Before code edits, record a finite checklist mapping every assigned criterion to the defect, relevant source, expected behavior and test. Recover exact rows from the audit; if unavailable, stop and request the report rather than inventing IDs. Resolve conflicts with owner; never silently drop or broaden a requirement.
4. Preserve the modular monolith, existing OAuth/account isolation, Memory and Actions controls, approval gates, native role/permission gates and privacy boundaries. No paid dependencies, S3, job application automation, architecture rewrite, unrelated features, local APK builds or premature release preparation.
5. Fix actual production paths. Add regression tests that fail before the fix where practical; exercise connected paths, failure/retry/revocation and negative cases. Do not weaken tests or security to get green CI. Use targeted inspection and avoid repeated broad audits.
6. Update RELEASE_ACCEPTANCE.md with exact criterion ID, previous/new status, source/function/line, test and observed result, PR/head, remaining limitation. Preserve all original rows and historical baseline. Update PROGRESS.md with completed and incomplete items, next phase and resume point. Commit documentation with implementation. If interrupted, record checkpoint before claiming completion.
7. Verify relevant checks and exact-head backend, mobile, native and deployment CI for implementation PRs; report not-triggered, unavailable or failed checks separately. No invented results. A docs-only PR may have path-filtered checks; report that explicitly.
8. Do not merge without owner approval. Do not start the next phase automatically. At completion, report evidence and ask for the next instruction; then generate the next prompt from the repository state, not chat recollection.
9. Only documented unavoidable Android restrictions may be classified PLATFORM_BLOCKED. Ordinary permissions, role eligibility, engineering work and missing tests are not blanket blockers. Device evidence is separate. No private locked-screen access without authentication, silent mic restart bypass or dialer gate removal.
10. Any scope/sequence change or feasible deferral requires explicit owner approval recorded in PROGRESS.md. No deadline or token-budget pressure changes acceptance.

## Definition of done
Every assigned criterion has evidence and an explicit status. FULFILLED requires working production behavior and relevant passing tests, not merely source existence or CI. PARTIAL, MISSING, DEVICE_VERIFICATION_REQUIRED, PLATFORM_BLOCKED and UNVERIFIED remain visible. Report all six counts against the fixed 98-row denominator; no deleted or renumbered rows. New discoveries are separately tracked, not silently added to the baseline. A phase with unresolved assigned software gaps is not complete unless owner explicitly accepts a deferral.

## Next-task prompt template
- Repository and verified main SHA; previous PR merge status.
- Owner's latest instruction (preserve wording and constraints).
- Approved phase ID and exact audit criterion IDs/text; finding IDs are a separate namespace.
- Existing evidence and reproduced gaps; relevant files and dependencies.
- Finite implementation checklist, explicit exclusions and preserved invariants.
- Required positive, negative, connected and regression tests; exact-head CI.
- Ledger and progress updates, status counts, remaining blockers.
- Open PR, do not merge; stop after assigned scope and report next task.
- Use concise output and minimal necessary context. If report/requirements are unavailable, request them before implementing.
