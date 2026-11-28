# OpsDeck

OpsDeck v0.3 has a private **Connected** workspace for read-only cloud discovery. The **Demo** workspace retains the sample dashboards, editors, alerts, approvals, and rehearsals.

## Hosted pilot

Use **Connected → Connect DigitalOcean** with a custom token limited to Droplet read and its required read scopes. The portal checks the token by retrieving inventory before saving it. The AWS connection accepts temporary role credentials for one commercial region and performs only EC2 DescribeInstances. Use a role limited to EC2 discovery.

The Sites sign-in gateway provides the viewer identity. The API scopes records to that identity and accepts settings changes only from the portal origin. Provider credentials are encrypted in the hosted database using the runtime secret `OPSDECK_CONNECTION_KEY`. `OPSDECK_SITE_ORIGIN` contains the canonical HTTPS origin. Keep the encryption key stable across deployments. Removing a connection deletes its saved credentials from OpsDeck. To revoke the provider token itself, use the issuing provider.

The workspace shows the time and resource count from the last successful read. Refresh loads inventory on demand. Layout and sample preferences are browser-local. Connected credentials and results are excluded from browser storage and offline caching.

Provider references: [DigitalOcean Droplet read scopes](https://docs.digitalocean.com/reference/api/scopes/droplet/read/), [AWS DescribeInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeInstances.html).

## Local development

Run `node server/local.mjs` from the repository root and open `http://127.0.0.1:8000`. This keeps the v0.2 local read-only controls in the demo navigation. Configure `DIGITALOCEAN_TOKEN` for DigitalOcean. For AWS, install AWS CLI v2 and use a scoped profile or role, with `OPSDECK_AWS_REGIONS` set to a comma-separated region list. For GitHub, set `OPSDECK_GITHUB_REPOSITORY` and `OPSDECK_GITHUB_TOKEN` to a single repository and a token with Actions read access. Keep local runs single-user and bound to loopback.

Run `node scripts/build.mjs && node --test` on Node.js 24. The build embeds the browser assets in the Sites Worker artifact. Tests cover the built artifact, authentication boundaries, credential encryption and rotation, and simulated provider APIs. Database migrations are in `drizzle/`.
