# OpenInfinite Architecture & Development Guide (V1.3.0)

This document summarizes the current architecture, runtime boundaries, and local development workflow of **OpenInfinite V1.3.0** (Apache License 2.0).

> Note: Early CloudBase / NoSQL PoC architectures (`0.0.x–0.2.x`) have been retired and superseded by the self-hosted Linux AMD64 + Docker Compose + PostgreSQL + Traefik architecture below.

---

## 1. High-Level Architecture

OpenInfinite separates control-plane, runtime-isolation, and host-update privileges across distinct components:

| Component | Path | Responsibility |
| --- | --- | --- |
| **Platform Core (`core`)** | `apps/platform-web/` | Portal (`/`), App Center (`/applications`), Admin Console (`/admin`), Unified Identity & WeChat SSO (`/api/identity/*`), Unified AI Gateway (`/api/ai/*`), Light BaaS (`/api/app-sdk/*`), Built-in Remote MCP (`/api/mcp`), Wake Handler (`/apps/[slug]` & `/api/wake/[slug]`) |
| **Selfhost Worker (`installer`)** | `services/selfhost-worker/` | Verifies Plugin ZIP 2.0 archives, builds/binds container specs, manages Traefik dynamic routes, enforces elastic memory governance & idle hibernation, and listens to `LISTEN openinfinite_wake` for sub-second wakeups |
| **Shared Static Runtime (`installer-static`)** | `compose.yaml` (`nginx:alpine`) | Serves zero-memory static/SPA AI plugins (`runtime: "static"`, `0 MiB` incremental RAM per app) with Traefik two-tier SPA fallback |
| **PostgreSQL (`db`)** | `compose.yaml` (`postgres:16-bookworm`) | Stores platform catalog (`JSONB`), audit logs, and optional per-app isolated databases with non-superuser roles |
| **Ingress Gateway (`gateway`)** | `compose.yaml` (`traefik:v3.6`) | Automatic HTTPS (ACME), compression middleware, per-app `forwardAuth` login gates, and atomic live/wake route switching |
| **Host Updater (`ailab-updater`)** | `infra/updater/agent.py` | Root-owned host systemd agent verifying GitHub Release SLSA Build Provenance (`gh attestation verify`) against immutable `@sha256` digests with backup & rollback |

---

## 2. Dual-Engine Plugin Runtime & Elastic Memory Governance

- **Path A — Zero-Memory Static / SPA AI Plugins (`runtime: "static"`)**: Hosted on shared `installer-static` Nginx (`0 MiB` incremental RAM). Uses `/sdk/openinfinite.js` (`OpenInfinite.createClient()`) for same-origin auth, Browser AI Gateway (`/api/ai/browser/v1/*`), Light Data (`/api/app-sdk/data`), and sandboxed Light Files (`/api/app-sdk/files`). Deployable in one call via Remote MCP (`/api/mcp` → `openinfinite_deploy_static`).
- **Path B — Next.js 16 Standalone Full-Stack Plugins (`runtime: "node22"`)**: Isolated non-root (`1000:1000`), read-only rootfs containers with `--cap-drop ALL`, `no-new-privileges`, V8 heap limits, and `--oom-score-adj 300`.
- **iOS-Style Elastic Memory Pool**: Host profiles (`lite-2c2g`, `standard-4c8g`, `pro-8c16g`) govern real memory pressure via `/proc/meminfo` `MemAvailable`, automatically hibernating idle containers (default 30 min) and waking them on demand via PostgreSQL `LISTEN/NOTIFY`.

---

## 3. Security Boundaries

- **Secret Isolation**: Upstream LLM API keys and WeChat OAuth secrets are encrypted at rest with AES-256-GCM (`NP_DATA_ENCRYPTION_KEY`, `v2:<kid>` keyring supporting zero-downtime rotation) and never enter browser bundles or plugin containers.
- **Remote MCP Isolation**: `/api/mcp` rejects `Cookie` auth (`403 MCP_NO_COOKIE`), validates SHA-256 hashed scoped keys (`oi_mcp_*`), blocks native container overwrite and silent capability escalation, and enforces rate limits + a global emergency kill switch (`mcpDisabled`).
- **Supply Chain Integrity**: Platform updates require immutable `@sha256` GHCR digests and host-side SLSA provenance verification before applying changes.

---

## 4. Local Development

Requires **Node.js 22** (`>=22.16.0 <23`), **pnpm 10.11.0**, and **Python 3**:

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

For full contribution guidelines and testing commands, see [CONTRIBUTING.md](CONTRIBUTING.md) and [VALIDATION.md](VALIDATION.md). For plugin development standards, see [docs/APP-DEVELOPMENT-STANDARD-V0.8.0.md](docs/APP-DEVELOPMENT-STANDARD-V0.8.0.md) and [docs/PLUGIN-ZIP-2.0.md](docs/PLUGIN-ZIP-2.0.md).
