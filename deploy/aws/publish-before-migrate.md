# Publish before a control-plane migration

Use this procedure when a reviewed release requires a database schema change.
Never run the application migration in the GitHub runner or grant it database
credentials.

1. Confirm a tested recovery backup of the database and separately retain the
   existing encryption keyring. Inspect table and schema ownership. Plan a
   maintenance window; schema changes can take locks. If a migration is not
   backward compatible, stop and plan a coordinated upgrade.
2. Dispatch the AWS dashboard workflow from main with the reviewed full SHA and
   **publish-only** (the default). Leave image_digest empty. Approve the protected
   environment only after reviewing the revision. The job tests, builds, pushes,
   scans and reports the immutable digest. It does not invoke SSM or alter EC2.
   If an image was published but scanning failed, run **verify-existing** with
   that same SHA and digest; it checks the release tag and completes the scan
   without rebuilding or invoking SSM, provided the digest is a single image
   manifest. An older OCI index/manifest list cannot be Basic-scanned; rerun
   publish-only with image_digest empty to obtain a new Linux/AMD64 digest.
   The new build disables embedded attestations and uses platform-specific
   push, preserving the release SHA label on the scan/deployment image.
3. Verify a successful scan and record the image digest and release SHA. On EC2,
   pull that exact digest using its existing ECR pull role, and verify the
   org.opencontainers.image.revision label. Follow the release's database
   migration guide (for v0.4 B-C, deploy/sources.md on the release branch).
   Run the release image's migration command in an isolated disposable
   container with the verified migration owner and CA, not the application
   runtime role; do not mount unrelated runtime secrets. Grant the required
   privileges to the actual runtime role using the owner. Keep credentials
   out of shell history, GitHub, build arguments and logs.
4. Verify schema migration markers, new relations and runtime role privileges.
   Confirm the existing app and earlier user identities are still healthy.
5. Dispatch the same workflow from main with the same full SHA, mode
   **deploy-existing**, and image_digest equal to the exact published digest.
   It verifies that the ECR digest carries an immutable tag for the requested
   release, checks the scan, and invokes only the restricted SSM deployment
   document. It does not build a different image. Approval is still required.
6. Use **publish-and-deploy** only for subsequent releases whose schema is already
   compatible. Both deployment modes retain the normal EC2 preflight, health
   checks and rollback behavior. A failed preflight does not initiate migrations.

The GitHub role must include ecr:StartImageScan for only the ops-dashboard
repository (see the current IAM policy example). The workflow waits briefly for
scan-on-push and requests a Basic scan once if no scan record exists. Existing
completed scans are reused; critical findings and unavailable scans block release.
No access keys or host script changes are required. Keep immutable ECR tags.
