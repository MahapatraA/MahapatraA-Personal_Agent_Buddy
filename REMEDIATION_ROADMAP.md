# Frozen Buddy V1 remediation roadmap

Owner-approved documentation setup: 2026-12-31. This is a remediation sequence, not a replacement feature roadmap. Original F1–F21 titles and historical implementation evidence remain in RELEASE_ACCEPTANCE.md. No feature or deferral is added by this document.

## Baseline
F20 independent audit: [Buddy-F20-audit.html (owner's ChatGPT Library)](https://chatgpt.com/library?file_id=libfile_fde3_f-673eca69fe8481919abe6ebc1cb96b64_cb5b53b2f3548191aefab0b20dd7a49f&account_id=personal).
Audited main: aba5dd9eacb5865b1eec25a3a6a311e2d8e7741e; merged PR #97, verified head 5983aebc7fd35c976ead8fd59cd4fe2bedcc3fc3.
The 98 exact recovered rows are now persisted in [F20_BASELINE.md](F20_BASELINE.md); the independent live status register is [F20_CURRENT.md](F20_CURRENT.md). Read both rather than repeating the full audit. Do not treat the older ledger as a substitute for the independent audit. Preserve its original titles and evidence. One historical wording criterion is unverified.

| Feature | Fulfilled | Partial | Missing | Device | Unverified |
|---|---:|---:|---:|---:|---:|
| F1 | 2 | 2 | 0 | 0 | 0 |
| F2 | 2 | 1 | 0 | 0 | 0 |
| F3 | 2 | 1 | 0 | 0 | 0 |
| F4 | 3 | 3 | 0 | 0 | 0 |
| F5 | 3 | 6 | 0 | 0 | 0 |
| F6 | 2 | 1 | 0 | 0 | 0 |
| F7 | 2 | 2 | 0 | 0 | 0 |
| F8 | 2 | 1 | 0 | 0 | 0 |
| F9 | 5 | 7 | 0 | 0 | 0 |
| F10 | 1 | 2 | 0 | 0 | 0 |
| F11 | 2 | 1 | 0 | 0 | 0 |
| F12 | 1 | 0 | 0 | 2 | 0 |
| F13 | 4 | 3 | 0 | 1 | 0 |
| F14 | 3 | 0 | 0 | 1 | 0 |
| F15 | 1 | 1 | 0 | 2 | 0 |
| F16 | 2 | 0 | 0 | 1 | 0 |
| F17 | 5 | 0 | 0 | 1 | 0 |
| F18 | 7 | 2 | 0 | 1 | 0 |
| F19 | 1 | 4 | 1 | 0 | 1 |
| Total | 50 | 37 | 1 | 9 | 1 |

PLATFORM_BLOCKED: 0 entire criteria. Total 98; 38 feasible software/evidence gaps. Counts are not product completion percentages. See F20_CURRENT.md for the current register; P1 PR #99 was verified and merged. This baseline table is immutable.

## Fixed sequence
Phase IDs below are local execution labels, not new feature IDs. R1–R14 refer to F20 findings, not earlier PR milestone labels. Exact criterion mapping must be recovered from section 03 and findings section 05 before implementation. Cross-phase criteria remain partial until all obligations are met. PR numbers are assigned by GitHub, not fixed.

| Phase | Scope | Exit gate |
|---|---|---|
| P1 | R1–R5: origin-bound refresh, Actions consent, Memory revocation, timezone replay, cross-path action deduplication | Production security/replay paths tested |
| P2 | R8, F5–F6: oldest unread, efficient incremental retrieval, checkpoints, pagination, history/sender filters, prioritization, presented vs scanned, declared secondary identity | All seven partial F5/F6 rows resolved or owner decision |
| P3 | R6–R7, F1–F4/F13: semantic routing, grounded web answers, context, dates, token/retention efficiency, authorized private queries | Reproduced conversational failures and scope regressions addressed |
| P4 | R9/R11, F7–F9/F18: calendar conflicts/zones, deadlines, briefing dedup/coverage, recurring selection, reconciliation and partial failures | Connected workflows verified |
| P5 | R10/R12, F9–F18: authorized missed calls, incoming calls, listening/rearming, locked continuity, provider recovery | Feasible software gaps closed; native gates preserved |
| P6 | R13/R14, F19: connected integration, actual production consent wiring, native lifecycle, deployment/exact revision assurance, historical recovery | Five F19 software gaps addressed; unknown wording remains explicit if unrecoverable |
| P7 | F20 final verification against same 98 rows | No unresolved feasible software gaps without explicit owner deferral |
| P8 | F21 physical acceptance using V1_DEVICE_ACCEPTANCE.md and audit section 10 | All current device-dependent criteria (original nine plus any evidenced transitions) and remaining provider/device observations recorded |
| P9 | V1 freeze and release preparation | Owner approval, security/release hygiene and honest known limitations |

No automatic resequencing. Estimates are not deadlines. Preserve accepted platform limitations: unrestricted background mic, unauthenticated locked private data, ineligible call control/history, guaranteed exact alarm/notification/background delivery under OS constraints. Supported alternatives remain in scope. No device testing or release work before the preceding gates unless owner explicitly changes sequence.

### P2 checkpoint (2026-12-31)
P2 exact-head workflow verification pending; 61 FULFILLED, 24 PARTIAL, 1 MISSING, 0 PLATFORM_BLOCKED, 11 DEVICE_VERIFICATION_REQUIRED, 1 UNVERIFIED (25 software/evidence gaps). Owner approved explicit declaration + Google-verified identity for F6.1, not broader scopes. F5.5/F5.7 precise remaining limitations in RELEASE_ACCEPTANCE.md. Continue P2 until closed or explicitly accepted; do not auto-start P3.

P2 follow-up checkpoint: F5.5/F5.7 remaining software paths implemented in PR #100; see RELEASE_ACCEPTANCE.md. Updated current counts 63/22/1/0/11/1 = 98 (23 software/evidence gaps). Candidate P2 completion requires final four-workflow verification; P3 remains pending explicit owner instruction.

P2 exit confirmed: PR #100 merged as 09f5b03fb3ce3fa3656654701f5b47a03302e4ba; [four exact-head workflows](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/100#issuecomment-8244943309) passed on e15c21b03c5b30692b05ced7ba2f27beb69c0a36. P3 owner-authorized and in progress on fix/p3-conversational-intelligence. See the P3 checklist and checkpoint in PROGRESS.md and criterion evidence in RELEASE_ACCEPTANCE.md. No new deferrals or baseline change. Current ledger remains 63/22/1/0/11/1 until P3 criteria have complete implementation and exact-head evidence. Finish P3 before P4.

P3 PR #101 checkpoint: first backend run found a real persisted draft equality defect; revised code corrects it, extends ordinary contextual proposals and protects mobile selected-reference continuation. See PROGRESS.md and RELEASE_ACCEPTANCE.md; exact-head verification and remaining P3 gaps must be resolved before P4. No baseline or scope change.

P3 third revision checkpoint: PR #101 implements additional production semantic proposal, web evidence, combined contextual schedule and device-local reference paths. Current acceptance ledger 65/20/1/0/11/1 = 98, 21 software/evidence gaps; F1.4 and F13.4 resolved in software with second-head Backend CI evidence and final-head verification mandatory. F1.2, F2.2, F4.3 and F4.4 still PARTIAL; exact residual software behaviors in RELEASE_ACCEPTANCE.md. No automatic merge or P4; no change to original roadmap or baseline.

### P3 acceptance checkpoint (2026-12-31)

The [PR #101 verification record](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/101#issuecomment-8257459738) controls the final SHA and workflow evidence. The P3 checklist in PROGRESS.md and evidence in RELEASE_ACCEPTANCE.md supersede earlier partial checkpoints for F1.2, F2.2, F4.3 and F4.4. Current ledger 69/16/1/0/11/1 = 98. The 17 partial or missing rows are F7.1, F9.2–3, F9.5–8, F9.12, F10.3, F11.3, F15.2, F18.9 and F19.2–6. No change to the baseline, sequence or device gate. Stop for owner review. P4 (R9/R11) requires a separate instruction.
