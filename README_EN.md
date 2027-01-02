<div align="center">

<img src="docs/assets/openinfinite-banner.png" alt="OpenInfinite — The Self-Hosted Super-Container for AI-Native Applications" width="100%" />

<br /><br />

# OpenInfinite

**The Self-Hosted Super-Container for Personal & Team AI-Native Applications**

[![License](https://img.shields.io/badge/license-Apache--2.0-111111.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v1.3.0-2458d3.svg)](https://github.com/xavier9802/OpenInfinite/releases/tag/v1.3.0)
[![Runtime](https://img.shields.io/badge/runtime-Node.js%2022%20%2B%20Static%200MB-16a34a.svg)](#dual-engine-plugin-runtime)
[![Delivery](https://img.shields.io/badge/delivery-Plugin%20ZIP%202.0%20%2B%20MCP-525252.svg)](docs/PLUGIN-ZIP-2.0.md)

[简体中文](README.md) · **English**

[Quickstart (2 Commands)](#two-command-self-hosted-quickstart) · [Built-in Remote MCP](#deploy-via-ai-agents-built-in-remote-mcp) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

</div>

---

## Why OpenInfinite?

AI coding assistants (Cursor, Claude Code, Antigravity) can build a useful personal app in 10 minutes — yet hosting dozens of those apps safely on a small server still means repeating HTTPS routing, authentication, LLM API key security, database isolation, and fighting OOM crashes.

**OpenInfinite** (by CCVV) is a lightweight, AI-native self-hosted application platform designed to run comfortably even on a **2 vCPU / 2 GB RAM** VPS:

- **Dual-Engine Plugin Runtime**: Run **Zero-Memory Static/SPA AI Plugins** (`0 MiB` incremental RAM on shared Nginx + zero-config Traefik SPA fallback) alongside **Full-Stack Next.js 16 Standalone Containers** (non-root, read-only rootfs, isolated PostgreSQL & `/data` volumes).
- **iOS-Style Elastic Memory Governance**: Install as many apps as disk allows without manually partitioning RAM per app. Idle containers automatically hibernate after 30 minutes to free memory, LRU eviction protects the host under pressure, and incoming traffic wakes sleeping apps on demand via PostgreSQL `LISTEN/NOTIFY` with a minimal Swiss-editorial wake screen.
- **Built-in Remote Streamable HTTP MCP (`/api/mcp`)**: Configure once in Admin Console with a scoped agent key (`oi_mcp_*`), and let AI coding agents build, package, deploy, probe, and inspect logs end-to-end with zero local repo cloning.
- **Configure Once, Available Everywhere**: Centralized **Unified AI Gateway** (AES-256-GCM keyring, model aliases, provider failover, SSE streaming, per-app budgets — upstream keys never touch browsers or plugin containers), **Light BaaS** (identity, per-user JSON document store, sandboxed file storage), and **Unified SSO + WeChat Login** with Traefik `forwardAuth` per-app access policies.
- **Supply-Chain Verified Updates**: Built-in host updater verifies GitHub **SLSA Build Provenance** (`gh attestation verify`) against immutable `@sha256` GHCR digests before applying updates, with automatic backups and rollback.

---

## Two-Command Self-Hosted Quickstart

Tested on fresh Linux AMD64 servers (Ubuntu Server 24.04 LTS recommended, minimum **2 vCPU / 2 GB RAM / 40 GB disk**). Point your domain's DNS A record to the server, open TCP ports `80/443`, and ensure `docker` (Compose v2), `python3`, and official `/usr/bin/gh` are installed:

```bash
sudo git clone --branch v1.3.0 --depth 1 https://github.com/xavier9802/OpenInfinite.git /opt/next-platform
sudo bash /opt/next-platform/infra/selfhost/scripts/ailab-host.sh init --version v1.3.0
```

The idempotent installer runs host preflight checks, SLSA-verifies the official GitHub Release digests (`core`, `worker`, `ailab-node22-v1`), auto-selects `NP_HOST_PROFILE` (`lite-2c2g` / `standard-4c8g` / `pro-8c16g`), provisions HTTPS via Traefik ACME, enables Plugin ZIP 2.0, and installs the systemd host updater.

See [infra/selfhost/README.md](infra/selfhost/README.md) for non-interactive installs, diagnostics (`ailab-host.sh doctor`), and backups (`ailab-host.sh backup`).

---

## Deploy via AI Agents (Built-in Remote MCP)

1. Open **Admin Console → MCP & Dev**, issue a scoped platform Agent key (`oi_mcp_*` — stored as SHA-256 hash only, with per-scope restrictions, optional app allowlist, expiration, and a global emergency kill switch).
2. Run the generated pure-local one-line setup command for **Antigravity**, **Cursor**, or **Claude Code** (no remote shell downloads).
3. Ask your AI agent to create or update a zero-memory static AI app using `openinfinite_deploy_static`, inspect status via `openinfinite_status`, and read sanitized diagnostics via `openinfinite_logs`.

---

## Dual-Engine Plugin Runtime

### Path A — Zero-Memory Static / SPA AI Plugin (`0 MiB` RAM)

```bash
node scripts/ailab.mjs init paper-cards --static --spa --with-ai --with-data --with-files --name "Paper Cards"
```

Load `/sdk/openinfinite.js` (`const oi = window.OpenInfinite.createClient()`) for same-origin `oi.auth.me()`, `oi.ai.chat()` / `oi.ai.stream()`, `oi.db.collection()`, and `oi.files`.

### Path B — Next.js 16 Standalone Full-Stack Plugin (`node22`)

```bash
node scripts/ailab.mjs init my-tool --full --name "My Tool"
node scripts/ailab.mjs pack ./my-tool           # add --docker if native C++ addons exist
node scripts/ailab.mjs verify ./my-tool/dist/my-tool-1.0.0.zip
```

Upload the resulting **Plugin ZIP 2.0** archive in Admin Console (or push upgrades with a scoped deploy token via `ailab deploy`).

---

## Local Development

Requires **Node.js 22** (`>=22.16.0 <23`), **pnpm 10.11.0**, and **Python 3**:

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev

# Verification suites
pnpm typecheck
pnpm test:local
pnpm test:selfhost
pnpm test:installer
pnpm test:updater
pnpm test:license
pnpm license:check
```

---

## Security, Compatibility & License

- **License**: Original source code in OpenInfinite is licensed under the **[Apache License, Version 2.0](LICENSE)**. Please preserve [LICENSE](LICENSE) and [NOTICE](NOTICE) when redistributing. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) and [TRADEMARK.md](TRADEMARK.md).
- **Backward Compatibility Note**: To guarantee zero-downtime upgrades on existing deployments, GHCR container image names (`ccvv-ailab-core`, `ccvv-ailab-worker`, `ailab-node22-v1`), `ailab-release.json` `product: "ccvv-ailab"`, and `AILAB_*` environment variables are intentionally preserved.
- **Security Policy**: Report vulnerabilities privately via [GitHub Security Advisories](https://github.com/xavier9802/OpenInfinite/security/advisories/new) (see [SECURITY.md](SECURITY.md)).
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
