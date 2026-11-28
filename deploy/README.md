# OpsDeck staging deployment

This Compose stack starts an OpsDeck app and a dedicated PostgreSQL 17 database on one Docker host. A migration job runs before the app starts. PostgreSQL data persists in the `postgres_data` volume. The web app binds to the host loopback interface, and PostgreSQL has no published host port.

## Configure

1. Choose a Linux staging host with Docker Compose v2, Node.js for the secret setup script, and an HTTPS domain. Use a dedicated staging hostname and register its exact `https://<staging-host>/auth/callback` URL in your existing OIDC provider. Use a confidential client with authorization code flow and PKCE S256. Include verified email in the ID token for invitations.
2. Copy `deploy/staging.env.example` to the repository root as `.env`. Replace the example origin, issuer and client ID. Set the first owner's exact `sub` for this OIDC client as `OPSDECK_BOOTSTRAP_SUBJECT`. If the host already uses port 8000, set `OPSDECK_HTTP_PORT` to a free loopback port.
3. Run the following from the repository root on the staging host. The preparation script generates the database passwords and initial encryption key and keeps any existing files. Supply the IdP client secret from a protected file.

```sh
node deploy/prepare-secrets.mjs
install -m 0444 /secure/path/oidc-client-secret .opsdeck-secrets/oidc-client-secret
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
docker compose logs migrate
```

Keep `.opsdeck-secrets/` owned by the deployment user with mode 0700. The files inside are readable through individual container mounts, including by the non-root application user. Keep this directory outside backups that are shared with application database dumps. Use your secret manager to retain a protected recovery copy.

## Route HTTPS and verify

Configure your HTTPS proxy to forward the staging hostname to the selected loopback port. `deploy/Caddyfile.example` shows a host-native Caddy setup. If your existing proxy runs in a container, use a private Docker network route to the app. A proxy container's own loopback address does not reach the staging app on the host. Preserve the original public origin and omit request bodies, cookies and OIDC callback query strings from access logs.

```sh
curl --fail --silent --show-error http://127.0.0.1:8000/healthz
```

Use your configured port for the health check. A healthy app reports `{"status":"ready"}`. Open the staging HTTPS URL, sign in as the owner, remove the bootstrap subject from `.env`, and recreate the app with `docker compose up -d app`. Invite a second verified user as a viewer, add a staging Droplet-read token in the app, and confirm the viewer can see the inventory after the owner grants access. Confirm the viewer cannot rotate the token or refresh inventory. Revoke the grant and check the viewer loses access.

## Database roles and lifecycle

Initial volume creation provisions three different PostgreSQL logins. The database administration password is mounted only in the database container. The one-shot migration job uses `opsdeck_migrator` to own the app tables. The app uses `opsdeck_runtime`, which can read and write the application data it needs, with insert and read privileges for the audit table. Each service receives only the credential files it consumes.

Back up the PostgreSQL data and retain the connection encryption keyring separately. Test restoration before relying on deployment backups. Retain the volume across routine restarts and upgrades. After database initialization, changing a generated password file alone does not change the corresponding PostgreSQL login password. Rotate both together and recreate the affected service. Use the project’s rekey command and retain old keys during encrypted connection key rotation.
