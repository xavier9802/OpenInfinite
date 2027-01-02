# OpenInfinite Verification & CI Matrix (V1.3.0)

Every Pull Request targeting `main` and every tagged release (`v*`) is gated by automated Linux CI workflows under `.github/workflows/`.

---

## 1. Automated GitHub Actions Gates (`Protect main`)

| Check | Workflow | What It Verifies |
| --- | --- | --- |
| `checks` | `.github/workflows/app-management-checks.yml` | Frozen dependency install, TypeScript `typecheck`, `next build`, unit tests (`test:local`), installer/memory-governance/MCP/Plugin ZIP 2.0 tests (`test:installer`), selfhost script tests (`test:selfhost`), updater tests (`test:updater`), and release-system tests |
| `verify` / `bundle` | `.github/workflows/fleet-foundation.yml` | Fleet agent, contract schemas, and packaging verification |
| `licenses` | `.github/workflows/license-check.yml` | `pnpm test:license` and strict `pnpm license:check` SPDX 2.3 dependency allowlist & license-text gate |
| `test` (path-scoped) | `.github/workflows/deployment-center.yml` | Go unit/race/vet checks, static binary build, and disposable-runner systemd/Traefik upgrade fixture when `infra/deployment-center/**` or `infra/updater/agent.py` changes |
| `verify-and-publish` (tags `v*`) | `.github/workflows/release-images.yml` | Re-runs full quality & license gates, builds multi-stage `linux/amd64` GHCR images (`core`, `worker`, stable `ailab-node22-v1`), generates `ailab-release.json`, signs SLSA Build Provenance, and publishes GitHub Release |

---

## 2. Local Verification Commands

Run from the repository root with Node.js 22 (`>=22.16.0 <23`), pnpm `10.11.0`, and Python 3:

```bash
pnpm typecheck
pnpm test:local
pnpm test:installer
pnpm test:selfhost
pnpm test:updater
pnpm test:release-system
pnpm test:license
pnpm license:check
pnpm build
```

> Note on Windows hosts: a small number of POSIX permission tests (`chmod 0600`, directory `fsync`, symlink fixtures, and `openssl` CLI tests) require Linux/macOS and are always verified authoritatively on Linux GitHub Actions runners before merge.

---

## 3. Live Self-Hosted Host Diagnostics

On any deployed Linux server, run the built-in host diagnostic command:

```bash
sudo bash /opt/next-platform/infra/selfhost/scripts/ailab-host.sh doctor
```

This checks OS/arch, Docker/Compose, `.env` permissions, `NP_HOST_PROFILE`, pinned Runtime digest, running containers, `ailab-updater.service`, HTTPS `/api/ready`, and disk usage.
