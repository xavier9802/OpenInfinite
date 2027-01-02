# Contributing to OpenInfinite

Thank you for your interest in contributing to **OpenInfinite**! Whether you are fixing a bug, improving documentation, optimizing self-hosting UX, or building OpenInfinite plugins, your help is welcome.

## Development Setup

### Prerequisites
- **Node.js 22** (`>=22.16.0 <23`, see `.nvmrc`)
- **pnpm 10** (`corepack enable && corepack prepare pnpm@10.11.0 --activate`)
- **Python 3** (for host/updater script unit tests)
- **Docker** (optional, required only for container packaging / runtime testing)

### Install & Run Locally

```bash
git clone https://github.com/xavier9802/OpenInfinite.git
cd OpenInfinite
pnpm install --frozen-lockfile
pnpm dev
```

### Run Verification Suites

Before opening a Pull Request, run the relevant test suites:

```bash
pnpm typecheck
pnpm test:local
pnpm test:installer
pnpm test:selfhost
pnpm test:updater
pnpm test:license
pnpm license:check
pnpm build
```

## Pull Request Guidelines

1. Branch from `main` using a descriptive name (`feat/...`, `fix/...`, `docs/...`, `chore/...`).
2. Keep changes focused and preserve backward compatibility for existing self-hosted deployments (GHCR image names, `AILAB_*` env vars, PostgreSQL schema migrations, and Plugin ZIP 2.0 contracts).
3. Never commit secrets, personal domains, real tokens, `.env` files, or unverified third-party binaries.
4. Any new npm dependency must pass `pnpm license:check` with an allowlisted OSI-approved license and license text.
5. Ensure all GitHub Actions CI checks (`checks`, `verify`, `bundle`, `licenses`) pass cleanly.

## Building & Sharing Plugins

You do not need to modify the OpenInfinite core repository to build apps for OpenInfinite:
- **Zero-Memory Static AI Plugins (`0 MiB` RAM)**: Use built-in Remote MCP (`/api/mcp`) or `node scripts/ailab.mjs init <slug> --static --spa --with-ai --with-data`.
- **Next.js Standalone Full-Stack Plugins**: Use `node scripts/ailab.mjs init <slug> --full`, build, pack (`ailab pack`), verify (`ailab verify`), and upload the resulting Plugin ZIP 2.0 in Admin Console.
- See [APP-DEVELOPMENT-STANDARD-V0.8.0.md](docs/APP-DEVELOPMENT-STANDARD-V0.8.0.md) and [PLUGIN-ZIP-2.0.md](docs/PLUGIN-ZIP-2.0.md).

## Licensing of Contributions

By submitting a contribution to OpenInfinite, you agree that your contribution will be licensed under the **Apache License, Version 2.0** (see [LICENSE](LICENSE)).
