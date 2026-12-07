# Endpoint monitoring

## Deploy

Before starting this image, back up the control plane and run `node team/admin.mjs migrate` from the reviewed image with the database migration identity. The additive migrations install versions 3 and 4. The standard staging migration applies the staging grants. For a custom runtime role such as `ops_user`, grant the permissions from [staging-runtime-grants.sql](../team/migrations/staging-runtime-grants.sql) for the new tables to that role.

Before replacing the dashboard, run `node team/admin.mjs check-db` from the scanned candidate image with the same database settings and runtime role as the dashboard. Save the JSON result with the staging evidence. A ready result includes applied migrations `1` through `4` and empty missing-relation and missing-grant lists for the readers and monitoring. A failed result exits nonzero and reports missing migrations, tables or grants when detectable. Check connectivity and the runtime database configuration if it reports `database_check_failed`.

On AWS, publish and scan the reviewed image, migrate with that image, then deploy its exact digest. Keep the prior digest, Compose file and registry together for rollback. During a move from v0.4 D, deploy with a v0.4-compatible registry and add `monitors` after the switch. When rolling back from this release to the endpoint-only v0.5 image, restore its registry format as well. [AWS release procedure](aws/publish-before-migrate.md)

## Register an approved endpoint

Add a `monitors` array to the existing protected target registry and keep its current `targets` and limits. Use the same read-only mount and `OPSDECK_TARGET_REGISTRY_FILE` setting as [the source registry](sources.md#register-destinations). Replace the example workspace UUID and URL with your approved staging workspace and health endpoint. Restart the app to reload the registry.

```json
{
  "targets": [],
  "monitors": [
    {
      "id": "dashboard-staging",
      "workspace": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "label": "Dashboard staging",
      "environment": "staging",
      "url": "https://staging.example.invalid/healthz",
      "intervalSeconds": 20,
      "timeoutMs": 5000,
      "failureThreshold": 2,
      "recoveryThreshold": 1,
      "severity": "warning"
    }
  ]
}
```

Checks use HTTPS on port 443 and validate the destination's certificate and hostname. Each check resolves and pins a public IPv4 address. Redirects are recorded as HTTP failures. Only response status and elapsed time are collected, and the check closes the response after its headers. Use a health endpoint that accepts credential-free GET requests. The browser displays the registered label and check result.

The registry supports up to 32 endpoints. The default cadence is 20 seconds, with a five-second deadline and a small scheduling jitter. The app retains the last 240 samples per registration. Stop checking a destination by removing its registry entry and reloading the registry on every replica.

## Connect AWS evidence and email

Extend the enrolled staging monitor with the appropriate optional fields. The account IDs, resources, streams and mail addresses here are examples.

```json
{
  "aws": {
    "region": "ap-south-1",
    "roleArn": "arn:aws:iam::111122223333:role/OpsDeckMonitoringRead",
    "instanceId": "i-00000000000000000",
    "dbInstanceIdentifier": "staging-db",
    "volumeIds": ["vol-00000000000000000"],
    "workloadLog": { "group": "/opsdeck/staging", "name": "checkout-workload" },
    "releaseLog": { "group": "/opsdeck/staging", "name": "checkout-release" }
  },
  "email": {
    "region": "ap-south-1",
    "roleArn": "arn:aws:iam::111122223333:role/OpsDeckMonitorMail",
    "from": "alerts@example.invalid",
    "to": "staging-ops@example.invalid"
  },
  "runbook": "https://docs.example.invalid/checkout-health"
}
```

- Give the dashboard runtime permission to assume the two registered roles. Use a dedicated AWS role for monitoring reads and a separate role for SES. Scope both roles to the staging account and region. The monitor reads only the registered EC2 instance, RDS instance, up to four EBS volumes, fixed CloudWatch metric queries, and the named CloudWatch log streams. The role needs `ec2:DescribeInstanceStatus`, `ec2:DescribeVolumes`, `rds:DescribeDBInstances`, `cloudwatch:GetMetricData`, and `logs:GetLogEvents` on the enrolled streams. Keep `logs:Unmask` outside the role.
- Run [observe-dashboard.sh](aws/observe-dashboard.sh) on the enrolled staging host using its host monitoring identity. Send its structured workload and verified-release records to the enrolled streams through the approved log shipper. A Caddy or application log shipper can emit `{"event":"opsdeck.http","status":502}` to the workload stream. Only validated health, count, response status, revision, digest and optional workflow run fields are retained. Raw log evidence is excluded from the app API. Owners and admins can inspect the retained observations. The deploy workflow emits a verified release receipt with run and attempt after SSM reports success. An approved collector can forward that receipt to the release stream to attach those fields.
- AWS collection runs separately from HTTPS checks. Monitoring displays the latest provider observations and their timestamps. The incident window shows observations near the failure and recovery and labels a release as evidence.
- Set up an approved SES sender and staging recipient. Restrict the mail role to the registered sender and recipient. An owner or admin can then enable email in the monitor's alert rule. Incidents and recovery persist even when email fails. SES throttling is retried up to three attempts. An uncertain send is marked unknown for review. Rule silences suppress email until expiry while leaving in-app incidents visible.

## Acceptance evidence

| Gate | Record in staging |
| --- | --- |
| v0.4 console | Owner and viewer flows on `/` and `/demo`, workspace switch, revoked access, fixture isolation at `/preview`, and a scoped DigitalOcean observation. |
| v0.4 live providers | PostgreSQL and MongoDB permitted and denied reads over verified TLS, and real GitHub Actions workflow ref, SHA, outcome and attempt through the enrolled read-only App. |
| v0.5 release | RDS backup, migration versions and runtime grant check, release SHA, scanned digest, deployment run and `/healthz` result. |
| v0.5 incident | A real enrolled staging `200 → 502 → 200` with EC2 and RDS status, available workload and release evidence, persisted acknowledgement, assignment and notes, and one notification sequence. Record maximum collection lag and report p95 detection-to-in-app latency when sample volume supports it. |

Keep this evidence scoped to test workspaces and redact connection details and credentials in attachments.

## Verify the incident flow

1. Sign in to the intended workspace. Select the registered environment and check that Monitoring and Overview show a recent healthy observation for the endpoint.
2. On a designated staging service, reproduce a 502 from its test upstream. Verify that the configured number of consecutive failures opens one incident. Further failures should update its last failure.
3. Open the incident and verify the response code, time and latency. Acknowledge as an owner, admin or operator and refresh to confirm the acknowledgement persists. A viewer should be able to open the incident and read its evidence.
4. Switch workspace or environment and verify the alert disappears from the list. A direct incident link requires membership in the incident's workspace.
5. Restore the staging upstream. Verify the configured number of healthy checks records recovery on the same incident and reduces the active count in Overview.

Run `npm test` with `OPSDECK_TEST_DATABASE_URL` set to an isolated PostgreSQL database to exercise migration readiness, collector leases, incident deduplication, acknowledgement and workspace scoping. Record staging observations separately from automated test results.
