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

## CapRover

**Upgrading from v0.4 A:** B-C requires control-plane migration version 2 before app startup, even if no sources are registered. Follow the [Team sources upgrade and enrollment guide](sources.md). Keep your existing vault keyring, database CA and verified connection settings.

Deploying with `captain-definition` builds the OpsDeck app image only; it does not start the Compose database or run migrations. Provision a PostgreSQL database reachable from the app on a private network. Before starting the app, run the migration once from a checkout on a trusted host that can reach the database:

```sh
npm ci
node --env-file=/secure/path/opsdeck-migrate.env team/admin.mjs migrate
```

Keep the migration identity's `OPSDECK_DATABASE_URL` in the protected env file. If the database is only reachable on a private, attachable Docker network, run `docker run --rm --network DATABASE_NETWORK --env-file /secure/path/opsdeck-migrate.env APP_IMAGE node team/admin.mjs migrate` instead, replacing `DATABASE_NETWORK` and `APP_IMAGE` with the actual network and built image names. Do not publish PostgreSQL just to run migrations. If the app uses a separate database role, grant it the runtime permissions described above.

1. In the app's **HTTP Settings**, set **Container HTTP Port** to `8000`. The image listens on `0.0.0.0:8000` once startup succeeds. You do not need to publish port 8000 on the host. `OPSDECK_HTTP_PORT` is only for the Compose host-side port mapping.
2. In **App Configs → Environmental Variables**, set the app's **runtime** configuration:
   - `OPSDECK_ORIGIN`: the exact public HTTPS origin, with no path. Register that origin plus `/auth/callback` with your OIDC provider.
   - `OPSDECK_OIDC_ISSUER`, `OPSDECK_OIDC_CLIENT_ID`, and `OPSDECK_OIDC_CLIENT_SECRET` (or `OPSDECK_OIDC_CLIENT_SECRET_FILE`).
   - `OPSDECK_DATABASE_URL` (or `OPSDECK_DATABASE_URL_FILE`), pointing to the migrated database with the app's database credentials.
   - `OPSDECK_ENCRYPTION_KEYS` (or `OPSDECK_ENCRYPTION_KEYS_FILE`), using the stable JSON keyring described in the [self-hosted setup](../README.md#deploy).
   - `OPSDECK_BOOTSTRAP_SUBJECT` for the first owner; remove it after the owner signs in. Set `OPSDECK_OIDC_CLIENT_AUTH` only if you need to override `client_secret_basic`.

   If you use `_FILE` variables, mount the corresponding files where the container's `node` user can read them. Do not pass credentials as build arguments or bake them into the image. The warning about unused build arguments is expected: the image reads these settings at runtime.
3. Save the settings and verify with `curl --fail --silent --show-error https://<app-host>/healthz`. Expect `{"status":"ready"}`. Open the dashboard and click **Sign in** to verify that the browser reaches your identity provider.

If CapRover reports a successful deployment but HTTPS returns 502, check the running service, not just the image build log. On the CapRover host (a Docker Swarm manager), run `docker service ls` and copy the app's exact name from the **NAME** column. It may be the app name itself or `srv-captain--APP_NAME` (two hyphens). Replace `SERVICE_NAME` below with the name you found:

```sh
docker service ps --no-trunc SERVICE_NAME
docker service logs --since 15m --tail 100 SERVICE_NAME
```

If the log says `OpsDeck team server listening.` and the task stays running, check **Container HTTP Port** first. If the task restarts, look for `OpsDeck startup failed.` followed by the missing runtime setting or failed startup check. The HTTP listener does not start until configuration, database readiness, and OIDC discovery checks pass. See [CapRover's 502 troubleshooting guide](https://caprover.com/docs/troubleshooting#app-unavailable-or-http-502) if the task is running with the correct port.
