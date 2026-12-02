# Hostnmeet OpsDeck delivery roadmap

The dashboard layout from the prototype is the **live signed-in workspace at `/`**. Its sidebar opens workspace-scoped views for Overview, Infrastructure, Databases, Deployments, Monitoring, Alerts, Storage, Operations, Audit log and Settings. The backend supplies provider evidence, grants and availability. The sample preview at `/demo` uses fictional data and links back to the live workspace.

Commit [`45fe410`](https://github.com/trapnexadmin/devops_console/commit/45fe410d4e4aa6d6987d8d7ee0a241e84a9333ff) added the database and GitHub readers to the Team runtime. The live console puts those readers behind the Databases and Deployments pages in the same dashboard. Confirm the deployed revision before recording any staging result.

| Release | Deliver through the signed-in dashboard | Evidence required to advance |
| --- | --- | --- |
| v0.4 A | Overview and Infrastructure show authorized DigitalOcean snapshots, counts, freshness and refresh controls | Compare owner and viewer scope, check grant/revoke, and verify a provider refresh on the designated sandbox connection |
| v0.4 B | Databases opens the enrolled PostgreSQL and MongoDB explorers with metadata and query grants | Query a seeded table and collection, verify TLS and demonstrate bounds, cancellation and denied writes/access |
| v0.4 C | Deployments opens selected GitHub App repository history and individual job attempts | Match run, ref, commit, attempt and conclusion against a real sandbox repository |
| v0.5 | Monitoring and Alerts provide the incident investigation flow and supply real overview summaries | Diagnose and recover a staging HTTP 502 while the underlying Droplet remains healthy |
| v0.6 | Operations and Storage provide approved sandbox/staging actions and durable progress | Two distinct users request and approve changes. Record provider acceptance and separately verify the effect |
| Later A–D | Add isolated recovery, governed database edits, maintenance and the native on-call companion | Demonstrate each package independently with connected or physical-device evidence |

## v0.4 - Live console release gate

- **One workflow after sign-in.** Use the workspace picker across all pages. Overview displays connection and readable-source counts from the scoped APIs. Infrastructure displays each DigitalOcean snapshot separately. Database and GitHub views use the existing registered-source catalog and grants. Place integration management, member roles and audit evidence in their corresponding pages. Show a no-access, unavailable or unconnected state when the evidence warrants it.
- **Keep workspace scope on navigation.** A page change fetches only the data it needs. Switching workspaces, signing out or leaving an explorer disposes its reads and clears its results. Existing `#/sources/<workspace>/<source>` links resolve through the authorized catalog. Returning from the preview opens the signed-in dashboard. Open the preview in a browser and verify it only uses fixtures.
- **Keep the two PostgreSQL roles distinct.** The control-plane database stores sessions, workspace data and encrypted credentials. Browsable databases use separate registered endpoints, verified TLS and dedicated read-only identities. Use the [source guide](deploy/sources.md) for registry mounts, credential rotation, vault rekey and required B–C migration/runtime grants.

| Gate | Required staging evidence | Current evidence |
| --- | --- | --- |
| Archive and readiness | Back up the control-plane database and encryption keyring. Verify schema versions `1` and `2` and the runtime grants, deploy the revised archive to `ops-dashboard`, record its image and `/healthz`, and retain the previous v0.4 A image. | Pending on CapRover |
| A and navigation | Sign in as owner and viewer. Confirm the existing Droplet count and timestamp, grant/revoke and role-scoped refresh. Navigate the shared sidebar, switch workspaces, exercise a permitted and denied deep link, and verify the sample preview uses fixtures. | Owner/viewer browser walkthrough passed locally with a disposable PostgreSQL control plane and provider fixtures. Staging walkthrough pending |
| B1 PostgreSQL | On a dedicated DigitalOcean test database, verify target CA, metadata, table browsing, permitted SQL, column restrictions and engine-level read-only enforcement. Reproduce sanitized `42501` guidance for missing schema `USAGE`. Verify scope denial, rotation, rekey and capacity limits. | Local sandbox evidence reported for `45fe410`. Managed target pending |
| B2 MongoDB | On an enrolled test target, verify TLS and hostname, metadata/indexes, filter/projection/sort, canonical Extended JSON and absent versus null fields. Verify denial of unsupported operations, timeout, cancellation and revoked access. | Local MongoDB TLS sandbox evidence reported for `45fe410`. Enrolled target pending |
| C GitHub Actions | Install an Actions-read GitHub App on selected sandbox repos. Match a real workflow ref, SHA, status and conclusion. Inspect original and rerun attempts and jobs. Verify rate-limit feedback and selected/revoked installation scope. | Mocked suite passed at `45fe410`. Connected GitHub App evidence pending |

Both explorers use ceilings of **30 seconds, 1,000 records and 5 MiB** per request with bounded concurrency. Audits retain checked scope, fingerprint and result evidence. Record the approved target, role and redacted timestamps or provider IDs when each live check passes. Roll back using the [source upgrade procedure](deploy/sources.md#upgrade-from-v04-a), with the previous dashboard image and preserved database and keyring.

## v0.5 - Explain a real 502

Start after the v0.4 staging gate. Add connected data to **Monitoring**, **Alerts** and the **Overview** summary in the existing console. Keep the active workspace visible as an operator pivots between an incident, its Droplet and GitHub history.

1. **Collect:** record host, workload, and registered endpoint observations separately, with source, units, observed/ingested times, cadence and retention. Start with DigitalOcean and an enrolled endpoint (DNS, TLS, HTTP status, latency). Add CPU/network and agent-dependent metrics only where available; add CloudWatch only after an authorized Team AWS integration. Preserve zero vs. unknown vs. stale vs. collection error.
2. **Investigate:** ingest read-only CapRover/Swarm service and task state, restart counts and redacted, time-bounded logs via an enrolled connector. Keep the Docker daemon private. Build one incident timeline linking endpoint, host, workload, recent verified GitHub release, owner and runbook. A nearby deploy is correlation, not proof of cause.
3. **Notify and respond:** scoped rules with threshold, duration, severity, no-data policy, cooldown, hysteresis and expiring silences. Maintain one incident per persistent condition. Support acknowledge, assign, note and resolve. Persist in-app and one external delivery route (email first absent another adapter) with deduplication, retry and visible failures. Keycloak verification mail is not an OpsDeck alert channel.
4. **Gate:** use an explicitly enrolled staging fixture; remove its upstream, observe an actual 502 with a healthy Droplet, then restore it. Record evidence on the same timeline; verify acknowledgement survives refresh and recovery closes the condition without duplicate notifications. Report detection-to-in-app latency against **p95 <= 30 seconds** when sample volume supports it; report sampling lag separately. Test disconnected connectors, expired silences, rate limits, redaction and revoked or cross-workspace access.

## v0.6 - Controlled operations, sandbox/staging only

Build policy and durable jobs behind **Operations**, then expose authorized entry points on **Infrastructure**, **Deployments** and **Storage**. Owner/admin can configure policy, not bypass it. Operators request explicitly granted actions on assigned targets; independent approvers review; viewers and auditors see only authorized summaries or evidence. No self-approval. Apply step-up where required.

- Preview the exact target, revision, inputs, impact and cost. Bind approval to an immutable request, fingerprint, reason, policy version, expiry and idempotency key. Recheck session, grants, capability, environment and target state at request, approval and dispatch. A changed input or revision requires new approval.
- Atomically store approved action, enqueue intent and append-only audit in PostgreSQL. Workers claim exclusive renewable leases and lock per target. Persist attempts, provider references, status and postchecks in the Operation Center. Distinguish queued, running, rejected, expired, failed, canceled, succeeded and **outcome unknown**. On a timeout or crash around dispatch, reconcile first; never blindly repeat a possibly completed action.
- **Adapter order:** sandbox Droplet reboot and eligible standalone container restart; staging GitHub deployment pinned to immutable SHA/digest and separately approved rollback; one supported storage snapshot with consistency/retention evidence. Swarm-managed workloads stay read-only pending an orchestrator-aware adapter. AWS EC2 reboot/EBS snapshot follow verified onboarding, least-privilege IAM and an available sandbox.
- **Gate per adapter:** capture requester, independent approver, provider ID and observed effect (service health, executed revision, or discoverable snapshot). Test two workers racing, duplicates, lease loss, altered inputs, revocation, approval expiry, rollback compatibility and ambiguous provider responses. A snapshot is not a verified restore.

## Later - Four separate packages

| Package | Dependency and delivery | Exit evidence |
| --- | --- | --- |
| A. Verified recovery | Use v0.6 approvals/jobs and a supported backup or PITR adapter. Restore to a private isolated target with separate credentials, masking, expiry, cost and named cleanup owner. Cutover is a separate approval. | Seed known records; compare timestamps, counts/checksums and read-only smoke tests. Record actual RPO/RTO, source integrity, revocation, failure and cleanup. |
| B. Governed database edits | Extend v0.4 explorers with separate write identities and v0.6 approvals. Stage first; bind exact typed diff and expected version to one verified identity (all composite key columns or BSON `_id`). Recheck field permissions and use atomic comparisons. | One approved edit per engine; test null/type errors, stale diffs, field denial, disconnect/retry without duplicate writes, and redacted audit of commit/conflict/uncertain result. |
| C. Maintenance windows | Combine v0.5 silence policy and v0.6 jobs. Store timezone and UTC occurrences; scope named runbook steps, pre/postchecks and permitted targets. A window restricts timing; it never grants access. | Demonstrate a staging runbook; test DST, boundaries, window close, partial completion and retry without repeating completed targets. |
| D. Native on-call | Consume stable incident and approval APIs. If no native stack exists, use SwiftUI and Kotlin/Compose for Home, Resources, Alerts, Approvals and Profile. Use system-browser OIDC + PKCE, platform credential stores, per-device APNs/FCM, minimal push previews, and reauthorized deep links. No offline writes or approvals. | On physical iOS and Android devices, receive a real staging alert, acknowledge it, approve an eligible request, and observe job completion. Cover duplicate taps, expiry, revocation, sign-out/cache clearing, background resume, VoiceOver/TalkBack and signed release builds. |

Browser terminal access remains a **separate backlog decision**, not part of an explorer, connector, or approved-operation pilot.

## Frontend review for each release

Use the same navigation and shared styles for the connected workflows. Apply the [Unslop](https://github.com/heydamir/unslop) review to one signed-in page per phase with sanitized fixtures for both unavailable and connected states. Make workspace, scope and observation time visible where decisions are made. Test keyboard focus, narrow layouts, contrast and reduced motion. Review incident source evidence in v0.5, approval and outcome states in v0.6, and recovery and conflict states in the later packages.

## Handoff for every phase

- Start each session with one slice, baseline revision/deployed image, dependencies, affected files and an acceptance case. Start with the existing PostgreSQL-backed Team integration tests and a browser walkthrough as owner and viewer.
- Enforce membership and resource grants server-side on every lookup, stream reconnect and job. Use registered destinations, verified TLS, vault references, constrained egress and authenticated connectors for private networks. Bound DNS/redirect handling, time, size and concurrency. Keep credentials, raw logs, sensitive values and query results out of browser persistence, offline caches, fixtures, and audit exports.
- Run `npm test` and the applicable isolated integration suites. Record **fixture**, **connected sandbox**, and **device** results separately; use **Not run** with the prerequisite, owner and repeatable procedure if access is missing. Attach redacted IDs, timestamps, role-denial cases and UI/API evidence; a mock result does not pass a live gate.
- Verify migrations with the migration identity, then smoke-test with the runtime identity. Document rollback or forward recovery, previous image availability, disabling new actions and reconciling in-flight jobs. Carry evidence and open blockers to the next release; do not enable consequential operations for production by default.
