# Endpoint monitoring

## Deploy

Before starting this image, back up the control plane and run `node team/admin.mjs migrate` from the reviewed image with the database migration identity. The additive migration installs schema version 3. The standard staging migration applies the staging grants. For a custom runtime role, apply the new permissions from [staging-runtime-grants.sql](../team/migrations/staging-runtime-grants.sql) to that role. Readiness checks for migration 3 and the required monitoring table permissions.

On AWS, use the existing publish, migrate and deploy sequence. The prior v0.4 D image can use the same additive schema. Keep its digest and Compose rollback copy. [AWS release procedure](aws/publish-before-migrate.md)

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

## Verify the incident flow

1. Sign in to the intended workspace. Select the registered environment and check that Monitoring and Overview show a recent healthy observation for the endpoint.
2. On a designated staging service, reproduce a 502 from its test upstream. Verify that the configured number of consecutive failures opens one incident. Further failures should update its last failure.
3. Open the incident and verify the response code, time and latency. Acknowledge as an owner, admin or operator and refresh to confirm the acknowledgement persists. A viewer should be able to open the incident and read its evidence.
4. Switch workspace or environment and verify the alert disappears from the list. A direct incident link requires membership in the incident's workspace.
5. Restore the staging upstream. Verify the configured number of healthy checks records recovery on the same incident and reduces the active count in Overview.

Run `npm test` with `OPSDECK_TEST_DATABASE_URL` set to an isolated PostgreSQL database to exercise migration readiness, collector leases, incident deduplication, acknowledgement and workspace scoping. Record staging observations separately from automated test results.
