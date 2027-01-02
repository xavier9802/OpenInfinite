# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.3.x` | Yes |
| `1.2.x` | Security fixes via upgrade to `1.3.x` |
| `< 1.2.0` | No |

## Reporting a Vulnerability

Please **do not** disclose security vulnerabilities in public GitHub Issues or Pull Requests.

Instead, please report them privately via **GitHub Security Advisories**:
- Go to https://github.com/xavier9802/OpenInfinite/security/advisories/new and submit a private vulnerability report.

Include as much detail as possible:
- Affected component (Core web, Selfhost Worker, Traefik gateway / `forwardAuth`, Remote MCP `/api/mcp`, AI Gateway, Identity/SSO, or Host Updater)
- Reproduction steps or proof of concept
- Expected vs. actual security boundary impact

We aim to acknowledge reports within **72 hours** and coordinate remediation before public disclosure.

## Security Architecture Highlights

OpenInfinite is designed around defense-in-depth for self-hosted personal and team servers:
- **Container isolation**: Native Next.js plugins run as non-root read-only containers with strict CPU/memory ceilings, `--oom-score-adj`, and isolated per-app PostgreSQL roles.
- **Secret isolation**: Upstream LLM API keys and WeChat OAuth secrets are encrypted at rest with AES-256-GCM (`NP_DATA_ENCRYPTION_KEY`) and never enter browser bundles or plugin containers.
- **Remote MCP isolation**: `/api/mcp` rejects `Cookie` authentication (`403 MCP_NO_COOKIE`), uses SHA-256 hashed scoped keys (`oi_mcp_*`), blocks native container overwrite and silent capability escalation, and supports a one-click global kill switch.
- **Supply chain verification**: Official platform updates enforce GitHub SLSA Build Provenance verification (`gh attestation verify`) against immutable `@sha256` digests before applying any update.
