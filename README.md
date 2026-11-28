# OpsDeck

OpsDeck v0.2 is a private, interactive web and mobile demo. Demo actions, preferences, and rehearsal progress stay in the current browser. The local runtime adds optional read-only provider connections and presents their data alongside clearly labeled demo resources.

## Run locally

Use Node.js 22 or later. From the project root, run `node server/local.mjs` and open `http://127.0.0.1:8000`. With no credentials you can use the full demo. For browser-only development, serve `dist/` with any static HTTP server.

Run `node --test` to exercise provider adapters with simulated responses, HTTP boundaries, and demo rehearsal guardrails.

## Enable a read-only pilot

Set configuration in the server process environment. Use a local secret manager for tokens. Keep the server bound to loopback for single-user testing.

| Provider | Setup | In OpsDeck |
| --- | --- | --- |
| DigitalOcean | Set `DIGITALOCEAN_TOKEN` to a custom token with `droplet:read` and its required read scopes. | **Infrastructure → Load Droplets** |
| AWS | Install AWS CLI v2 and sign in using a scoped profile or role with `ec2:DescribeInstances`. Set `AWS_PROFILE` where needed and set `OPSDECK_AWS_REGIONS` to a comma-separated list, for example `ap-south-1,us-east-1`. | **Infrastructure → Load EC2 instances** |
| GitHub | Set `OPSDECK_GITHUB_REPOSITORY` to `owner/repository` and `OPSDECK_GITHUB_TOKEN` to a fine-grained token with Actions read access for that repository. | **Deployments → Load workflow runs** |

The browser receives only inventory or run metadata. Successful responses are cached in server memory for one minute. AWS discovery displays separate regional results. Each region is capped at approximately 1,000 instances, and GitHub history shows the latest 25 runs. After removing or rotating credentials, restart the server and reload the portal to clear prior in-memory results.

Provider references: [DigitalOcean Droplet scope](https://docs.digitalocean.com/reference/api/scopes/droplet/read/), [AWS EC2 inventory via CLI](https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-instances.html), [GitHub workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository).

## Rehearsals

Open **Operations → Recovery and maintenance drills**. The sample restore covers a recovery point, an isolated target, integrity and masking checks, and cutover with a second demo identity. The maintenance drill returns three per-host outcomes. Retry the confirmed failure and reconcile the uncertain result separately.

## Connected release work

Shared workspace identity, authorization, durable jobs, approvals and audit need a deployed control plane. Private PostgreSQL and MongoDB connections need a suitable network runner. Live storage, recovery, releases, infrastructure changes, native packaging and push notifications are pending. The hosted site is the installable demo web app.
