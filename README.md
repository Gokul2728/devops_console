# OpsDeck

First reviewable build of the DevOps Portal. This release is an interactive demonstration using fixture data. Changes are kept in the current browser. It makes no authenticated requests to AWS, DigitalOcean, GitHub, PostgreSQL or MongoDB. The installable web app uses the same responsive UI on desktop and mobile.

## Run locally

From the project root, run `python3 -m http.server 8000 --directory dist` and open `http://localhost:8000`.

## Implementation

- `dist/app.js` renders the console, inventory, query workspace, incidents and operation queue.
- `dist/demo.js` holds fixtures and the bounded, read-only demo query interpreter and operation transitions.
- `dist/sw.js` serves the cached demo shell if the network is unavailable. The UI disables operational changes offline.

## Integration work

A connected release needs authenticated API endpoints and a durable job queue, workspace and resource authorization, independent approvals enforced server-side, private network runners, real provider and database adapters, secrets storage, and telemetry and notification services. Replace fixture reads and local operation transitions with these APIs before using production data. CapRover is a candidate for the first non-GitHub deployment adapter. The current mobile build is a progressive web app. Native packaging, mobile push delivery and device-bound sessions are separate release work.

## Local DigitalOcean pilot

Run `node server/local.mjs` and open `http://127.0.0.1:8000`. Set `DIGITALOCEAN_TOKEN` in the server process environment through your local secret manager. Use a custom token with `droplet:read` and its required read scopes. Then select **Infrastructure → Load Droplets**. The local server binds only to loopback, only calls the DigitalOcean Droplets listing endpoint, and never sends the token to the browser. Keep this server single-user and local. Live inventory stays in memory and is presented independently of sample resources. See [DigitalOcean Droplet read scopes](https://docs.digitalocean.com/reference/api/scopes/droplet/read/).
