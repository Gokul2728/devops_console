# Security policy

## Supported versions

OpsDeck is pre-1.0. Security fixes go into the current release line only. Upgrade to the latest reviewed release instead of patching older images.

| Version | Supported |
| --- | --- |
| 0.7.x (current release) | Yes |
| Earlier than 0.7 | No |

## Report a vulnerability

Report vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/trapnexadmin/devops_console/security/advisories/new) on `trapnexadmin/devops_console`. Do not open a public issue, pull request or discussion for a suspected vulnerability.

Include:

- The affected version or commit SHA and the component: Team server (`team/`), browser console (`public/`), hosted Worker (`worker/`), local server (`server/`), or deployment scripts and workflows (`deploy/`, `.github/`).
- Steps to reproduce, and the impact you observed, such as cross-workspace access, credential exposure or an authorization bypass.
- Redacted evidence only. Never include real provider tokens, database passwords, OIDC client secrets, encryption keyrings or production data.

Maintainers acknowledge reports and coordinate the fix, release and disclosure in the private advisory. Please keep the details confidential until a fixed release is available and the advisory is published.

## Scope

In scope: authentication and session handling, workspace isolation, role and grant enforcement, credential encryption, provider and database adapters, the approval and execution flow for operations, and the release and migration tooling in this repository.

Out of scope:

- Vulnerabilities in AWS, DigitalOcean, GitHub, MongoDB Atlas or your identity provider. Report those to the provider.
- Findings that require an already compromised host, database administrator or deployment-owned registry file.
- Testing against OpsDeck instances you do not own or operate. Use a disposable deployment.

For the security model, see [Access and credentials](README.md#access-and-credentials) and the [deployment guides](deploy/README.md).
