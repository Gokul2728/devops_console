# Hostnmeet OpsDeck delivery roadmap

**First delivery: an authenticated Team overview that answers "what can I see, and when was it checked?" using real Droplet inventory.** Build it in the Team console at `/`. Keep `/demo` as a separately labeled example. A user should never have to guess whether an alert, count, or chart describes their infrastructure.

This plan combines *Hostnmeet · OpsDeck build prompts* with the Team/Demo audit. The checkout baseline is the v0.4.0 **pilot** (`ee1a668`); the v0.4 database explorers and deployment history below are **upcoming**, not shipped. All release gates below are proposed checks, not test results. Confirm the deployed image/revision and configuration before each rollout.

| Phase | Deliver through the Team console | Evidence required to advance |
| --- | --- | --- |
| v0.4 A | Real Team overview and shared connection controls | Owner and viewer see exactly their permitted inventory; revoking a grant removes it. |
| v0.4 B | Read-only PostgreSQL and MongoDB explorers | Query a seeded table and collection within limits; demonstrate denied writes, cancellation, and grant failures. |
| v0.4 C | GitHub Actions history | Match a real run, commit, attempt, and conclusion in a selected sandbox repository. |
| v0.5 | Monitoring, alerts, and incident investigation | Diagnose and recover a staging HTTP 502 while the underlying Droplet remains healthy. |
| v0.6 | Approved operations and durable execution | Two distinct users request and approve sandbox/staging actions; verify provider acceptance and actual effect separately. |
| Later A-D | Recovery, database edits, maintenance, native mobile | Four independently reviewable packages, each with its own connected or physical-device demonstration. |

### Starting point

- **Reuse:** the [Team client](public/team.js), [workspace API](team/http.mjs), [store and grants](team/store.mjs), [credential vault](team/vault.mjs), and [DigitalOcean connection lifecycle](team/connections.mjs). Sign-in, membership, invitations, connection sharing, snapshots of Droplet inventory, and scoped audit are real. Refresh is on demand, not continuous monitoring.
- **Do not promote demo state into production:** the [Demo fixtures](public/demo.js), chart series, sample queries, and rehearsals do not represent connected systems. The hosted v0.3 Worker and the loopback server have different auth and storage. Their AWS and GitHub adapters are reference material, not enabled Team providers.
- **Two meanings of database:** the existing PostgreSQL database stores OpsDeck sessions, workspace data, and encrypted credentials. A database an operator is allowed to browse must be **separately enrolled**, with a separate identity and grants. Never default an explorer to the control-plane URL.

## v0.4 A - The first live overview

1. Start with one owner, one viewer, one workspace, and one shared development connection. Build the overview from `GET /team/api/workspaces/:workspaceId/connections`; do not add a second provider call on page load. Group by connection and environment. Show the provider count, visible rows, last successful check, and refresh/access error. Don't sum overlapping credentials as unique machines or infer a running count from a truncated list.
2. Keep the existing owner/admin connection controls, scoped operator refresh, viewer reads, and member/audit workflows. Distinguish "no connections configured," "none shared with you," "provider returned zero," and "couldn't load inventory" without revealing ungranted resources. Show "Not connected" for unavailable integrations; do not render a zero count, invented alert, or synthetic health chart.
3. **First acceptance:** open Team as each user, grant then revoke access, switch workspaces, and test refresh failure. Counts must agree with the authorized connection response and remain labeled with their observation time. After revocation, a fresh API read must deny access and the UI must clear the data. A failed request must not look like a successful empty workspace. `/demo` must still work without reading Team data.

**Implementation:** [Team shell](public/team.html), [workspace loader](public/team.js), [inventory view](public/team-inventory.js) and [Team styles](public/team.css). No schema migration, new provider scope, or background collector.

**Fixture evidence:** the full test suite passed with isolated PostgreSQL. In a browser using test identities and a three-Droplet fixture, the viewer went from no shared connections to three visible rows after a grant, and back to none after revocation. Switching workspaces cleared the prior rows. A failed overview read cleared the results and offered retry; a failed provider check kept and labeled the last successful snapshot. Reloading the overview did not call the provider. Demo navigation issued no Team API requests.

**Connected staging gate: not run for this revision.** The staging owner should record the prior CapRover image, deploy the dashboard (not the SSO app), and verify `/healthz`. Use a designated test connection and viewer: compare the owner and viewer counts and timestamps against their authorized connection responses before/after grant and revoke, using **Reload overview** in the viewer session. Use **Refresh from provider** as the owner to check the enrolled sandbox, not merely the cached snapshot. Record redacted timestamps and grant/revoke audit IDs; keep all existing CA, OIDC, and database settings. To roll back, restore the previous dashboard image; no data rollback is required. Native device testing does not apply to this web slice.

## v0.4 B-C - Read-only data and deployment history

**Shared prerequisite:** the [initial schema](team/migrations/001_team.sql) restricts connections to DigitalOcean. Add a versioned migration, provider-specific configuration, scoped grants, and vault-backed credentials; do not edit the already-applied migration. Exercise a clean install **and** an upgrade including the runtime SQL grants. Preserve old Droplet connections, key versions, and rotation/revocation. Validate replacement credentials before switching them.

| Slice | Implement | Acceptance |
| --- | --- | --- |
| B1. PostgreSQL | Admin enrolls a TLS-verified destination; separate manage, metadata, and query grants. Browse approved schemas, tables/views, columns, indexes and constraints; open a grid or run a highlighted selection as one parsed, permitted read in a read-only transaction. Restrict routines and columns at the engine. | Show real rows using a read-only identity. Reproduce DigitalOcean `42501` for missing schema access even though OpsDeck sign-in works. Have the DBA correct the scoped schema and table grants; demonstrate permitted reads and denied writes. |
| B2. MongoDB | Browse approved namespaces, indexes and BSON-preserving document/tree or table views. Offer structured filter, projection and sort. Allow aggregation only for stages whose nested operations and namespaces can be constrained. | Read a seeded collection; reject unsupported commands, writes and out-of-scope reads at the appropriate layers. Verify cursor cleanup on cancellation and revocation. |
| C. GitHub history | Enroll a GitHub App installation for selected repositories with Actions read access. Adapt [the loopback reader](server/github.mjs), not its global token configuration. Sync runs, attempts and authorized job summaries; filter by repo, workflow, ref, status and time. Map a release to an environment only when evidence supports it. | Compare branch/ref, SHA, run ID, attempt and conclusion against GitHub. Test paging, rate limits, unselected repositories, removal of access, and freshness. If webhooks are included, verify signatures, deduplicate deliveries, and reconcile with the API. |

Both explorers use pilot ceilings of **30 seconds, 1,000 rows/documents, and 5 MiB serialized output per request**, enforced during retrieval, not after buffering. Bound input, concurrency, pools, cursors and pagination; use stable sort keys where available. Enforce server and driver timeouts, including PostgreSQL lock waits. Show truncation reason, duration, cancellation outcome and freshness. Expire or stop affected work on revocation. Pause opt-in refresh on hidden views and back off on failure. Audit fingerprints and outcomes, not raw query values or result sets. GitHub work can proceed alongside the explorers once the connection and grant contract is stable.

## v0.5 - Explain a real 502

1. **Collect:** record host, workload, and registered endpoint observations separately, with source, units, observed/ingested times, cadence and retention. Start with DigitalOcean and an enrolled endpoint (DNS, TLS, HTTP status, latency). Add CPU/network and agent-dependent metrics only where available; add CloudWatch only after an authorized Team AWS integration. Preserve zero vs. unknown vs. stale vs. collection error.
2. **Investigate:** ingest read-only CapRover/Swarm service and task state, restart counts and redacted, time-bounded logs via an enrolled connector. Keep the Docker daemon private. Build one incident timeline linking endpoint, host, workload, recent verified GitHub release, owner and runbook. A nearby deploy is correlation, not proof of cause.
3. **Notify and respond:** scoped rules with threshold, duration, severity, no-data policy, cooldown, hysteresis and expiring silences. Maintain one incident per persistent condition. Support acknowledge, assign, note and resolve. Persist in-app and one external delivery route (email first absent another adapter) with deduplication, retry and visible failures. Keycloak verification mail is not an OpsDeck alert channel.
4. **Gate:** use an explicitly enrolled staging fixture; remove its upstream, observe an actual 502 with a healthy Droplet, then restore it. Record evidence on the same timeline; verify acknowledgement survives refresh and recovery closes the condition without duplicate notifications. Report detection-to-in-app latency against **p95 <= 30 seconds** when sample volume supports it; report sampling lag separately. Test disconnected connectors, expired silences, rate limits, redaction and revoked or cross-workspace access.

## v0.6 - Controlled operations, sandbox/staging only

**Build policy and durable jobs before enabling any mutating button.** Owner/admin can configure policy, not bypass it. Operators request explicitly granted actions on assigned targets; independent approvers review; viewers and auditors see only authorized summaries or evidence. No self-approval. Apply step-up where required.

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

## Frontend track - `/unslop` during the phases, not a standalone redesign

Apply the [Unslop](https://github.com/heydamir/unslop) review to the **authenticated Team workflow** as each slice becomes usable. No frontend or build dependency is needed to adopt this plan. Keep existing sign-in, callback, focus handling and role checks. Don't restyle the Worker or wire Demo to production data.

**Design brief for the first review:**

| Decision | OpsDeck direction |
| --- | --- |
| Product | Help an on-call engineer answer what changed, where, and how recently it was observed. |
| Character | Quiet, precise, compact. |
| World | A night-shift operator's instrument panel: graphite surfaces, restrained borders, tabular figures and one selection accent. |
| Moments | Inventory with source and last check first; an incident timeline with evidence and gaps once v0.5 exists. Reserve semantic colors for actual states, always paired with text. |
| Signature | A consistent source + observation-time label beside each count, result or status. No green pulse implying a cached value is live. |

The pilot puts count, last check and token expiry into a single line, uses the same feedback treatment for success and failure, and gives Demo a prominent shortcut. Address those specific issues in A. In B-C, prioritize picker, editor, results, freshness and cancellation; in v0.5, the incident timeline; in v0.6 and Later, exact-target previews and unmistakable approval, conflict, unknown and recovery states.

**Repeatable review:** run `/unslop` on one screen with sanitized fixtures; capture the baseline, agree on the direction, then review spacing, color, icons, copy, type, layout, detail, visuals and motion. Compare before/after at narrow and desktop widths with keyboard navigation, visible focus, contrast and reduced motion. Prefer useful text and tables over decorative KPIs. For example: `/unslop the Team overview only; make scope and freshness obvious, preserve grants and sign-in, keep Demo separate, and propose the direction before editing.`

## Handoff for every phase

- Start each session with one slice, baseline revision/deployed image, dependencies, affected files and an acceptance case. For A, start with the existing PostgreSQL-backed Team integration test and a browser walkthrough of the same workspace as owner and viewer.
- Enforce membership and resource grants server-side on every lookup, stream reconnect and job. Use registered destinations, verified TLS, vault references, constrained egress and authenticated connectors for private networks. Bound DNS/redirect handling, time, size and concurrency. Keep credentials, raw logs, sensitive values and query results out of browser persistence, offline caches, fixtures, and audit exports.
- Run `npm test` and the applicable isolated integration suites. Record **fixture**, **connected sandbox**, and **device** results separately; use **Not run** with the prerequisite, owner and repeatable procedure if access is missing. Attach redacted IDs, timestamps, role-denial cases and UI/API evidence; a mock result does not pass a live gate.
- Verify migrations with the migration identity, then smoke-test with the runtime identity. Document rollback or forward recovery, previous image availability, disabling new actions and reconciling in-flight jobs. Carry evidence and open blockers to the next release; do not enable consequential operations for production by default.
