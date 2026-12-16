# Staging server operations

Migration 6 adds the request ledger. Follow the existing publish-before-migrate procedure. Run the scanned candidate's migration as the migration owner. For the custom runtime role apply:

```sql
GRANT SELECT, INSERT, UPDATE ON opsdeck_operations TO ops_user;
```

With the migration document configured, run **migrate-existing** in GitHub Actions to apply migration 6, grant the runtime privileges, and check readiness as `ops_user`. [AWS migration workflow](aws/publish-before-migrate.md)

Check readiness as the runtime role for migrations 1–6. Keep the v0.6A registry with its image for rollback.

## Authorize a staging server

In the existing protected target registry, add an entry to the top-level `operationGrants` array. Replace all placeholders with exact identifiers. The operator must also hold whole-connection access to this staging connection.

```json
{"workspace":"WORKSPACE_UUID","connection":"CONNECTION_UUID","operator":"MEMBER_UUID","server":"INSTANCE_OR_DROPLET_ID","actions":["start","stop","reboot"]}
```

Reload the application after registry changes. The operator requests an action on the Operations page. A different member with the approver role has 15 minutes from request creation to review it. Review checks current membership, connection access, registry permissions and server inventory. Removing a connection grant or changing the requester's role cancels pending and approved operations.

## Dispatch one approved request

Run the reviewed image as a separate staging executor with the control-plane database settings, the current protected target registry and a protected JSON file mounted at `OPSDECK_EXECUTOR_BINDING_FILE`. Keep provider write credentials exclusively on the executor. Provide one binding for the connection to be operated:

```json
{"workspace":"WORKSPACE_UUID","connection":"CONNECTION_UUID","provider":"aws","region":"ap-south-1","roleArn":"arn:aws:iam::222222222222:role/OpsDeckStagingActions"}
```

The executor workload assumes this dedicated role using external ID `opsdeck-WORKSPACE_UUID-CONNECTION_UUID`. Trust only the executor principal. Limit the target role to approved staging instance ARNs and start, stop or reboot permissions. The worker additionally limits the STS session to the requested instance and action. For DigitalOcean use a dedicated token with the required Droplet action scopes, supplied via a read-only mount:

```json
{"workspace":"WORKSPACE_UUID","connection":"CONNECTION_UUID","provider":"digitalocean","tokenFile":"/run/secrets/staging-droplet-actions"}
```

Copy the request UUID from Operations and execute once:

```bash
node team/dispatch-operation.mjs REQUEST_UUID
```

A database transaction rechecks the approval and access, and claims the request before contacting the provider. Submitted requests show the provider receipt. Verify the actual state in Infrastructure after refreshing. For a reboot, confirm the guest boot time or the provider's action history. A lost response is marked uncertain. A worker crash can leave a request dispatching. In either case inspect provider history and state before requesting any further action. The worker refuses to replay the original request.

## Current scope

This release slice covers staging EC2 and Droplet start, graceful stop and reboot. Dispatch is explicit. Automatic outcome reconciliation, volume snapshots and create/resize previews are subsequent v0.6B work. Record a real two-person staging exercise and its provider receipt for each provider before wider rollout.

## GitHub workflow requests

Migration 8 adds the workflow request ledger. Apply it with the existing **publish-only → migrate-existing → deploy-existing** workflow; **migrate-existing** also grants the runtime privileges. For a custom runtime role applied by hand:

```sql
GRANT SELECT, INSERT, UPDATE ON opsdeck_workflow_operations TO ops_user;
```

Run `node team/admin.mjs check-db` as the runtime role and expect migrations 1–8 with no missing relations or grants. Earlier images reject the `workflowGrants` registry key, so remove it from the registry before rolling back to v0.7. The additive table can stay.

### Allowlist a workflow

Add a top-level `workflowGrants` array to the protected target registry. Each entry lets one member request actions on one workflow of an already registered GitHub source:

```json
{"workspace":"WORKSPACE_UUID","source":"release-history","environment":"staging","operator":"MEMBER_UUID","workflow":45678,
 "actions":["dispatch","cancel","rerun"],"refs":["main"],
 "inputs":{"target":{"values":["droplet","ec2"]},"image":{"format":"digest"}}}
```

- `source` is a GitHub target ID from `targets` in the same workspace and environment. `workflow` must appear in that target's `workflows` map.
- `refs` lists the exact branch or tag names a dispatch may use. Dispatch grants need at least one ref. Cancel and re-run grants take none.
- Each permitted input either enumerates its allowed `values` or requires a `format`: `sha` for a 40-character commit SHA or `digest` for a `sha256:` image digest. Unlisted inputs are rejected and omitted inputs use the workflow defaults. Keep inputs constrained. Workflow inputs that reach `run:` steps can inject shell commands.
- The member must hold the operator role and a read grant on the enrolled source under **Source access**.

Reload every replica after a registry change. Editing a grant changes its policy digest, so pending and approved requests made under the previous grant fail closed and must be requested again.

### Request and approve

The operator opens **Operations → GitHub workflow requests**, chooses the action with its ref and inputs or run ID, and selects **Request approval**. A different member with the approver role has 15 minutes from the request to review it. Review rechecks the requester's role, source read grant, registry grant and source registration. Revoking the source grant, disconnecting the source or changing the requester's role cancels their pending and approved requests.

### Configure the executor App

Register a second GitHub App for execution with the repository permission **Actions: Read and write**, and install it on only the selected repositories. Keep its private key on the executor alone, never on the dashboard. The executor refuses to act with the read-only source App. Mount a protected binding file at `OPSDECK_WORKFLOW_EXECUTOR_BINDING_FILE`:

```json
{"workspace":"WORKSPACE_UUID","source":"release-history","appId":222222,"installationId":333333,"privateKeyFile":"/run/secrets/opsdeck-actions-executor.pem"}
```

Run the reviewed image with the control-plane database settings and the current registry, then execute one approved request:

```bash
node team/dispatch-workflow.mjs REQUEST_UUID
```

The executor reads only the GitHub targets and `workflowGrants` from the registry. It does not need the dashboard's App key or database CA files. It claims the request in a transaction that rechecks the approval, roles, source grant, registration and policy digest, mints an Actions write token limited to the source repository, and for cancel or re-run confirms the run belongs to the approved workflow. It then sends the change once.

### Outcomes

| Status | Meaning |
| --- | --- |
| `submitted` | GitHub accepted the change. A dispatch records the created run ID, and Operations links to the run. Verify its conclusion in Deployments. |
| `failed` | GitHub rejected the change, or the executor stopped before sending it. Nothing changed. Fix the cause and request again. |
| `uncertain` | The change was sent but no definitive response arrived. Check the workflow runs on GitHub before requesting again. |
| `dispatching` | The executor stopped after claiming the request. Treat it as uncertain. |

The executor never replays a request and records each outcome with an audit event (`workflow.dispatch`, `workflow.cancel` or `workflow.rerun`) naming the reviewer, workflow, ref and run.

### Verify in staging

With two people, request and approve a dispatch that deploys a pinned image digest to a staging Droplet and EC2 instance. Trace the recorded run ID in Deployments and compare the observed health. Cancel a running staging run and re-run a failed one. Confirm that an unassigned workflow, ref, input value or repository is unavailable, that a revoked source grant cancels a pending request, and that a policy edit stops an approved request before it reaches GitHub. Record the request IDs, run IDs and outcomes with the release.
