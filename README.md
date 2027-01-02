<div align="center">

<img src="docs/assets/openinfinite-banner.png" alt="OpenInfinite — 个人与团队 AI 应用的自托管超级容器" width="100%" />

<br /><br />

# OpenInfinite

**AI Native 时代，个人与团队自研 AI 应用的超级自托管容器**

[![License](https://img.shields.io/badge/license-Apache--2.0-111111.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v1.3.0-2458d3.svg)](https://github.com/xavier9802/OpenInfinite/releases/tag/v1.3.0)
[![Runtime](https://img.shields.io/badge/runtime-Node.js%2022%20%2B%20Static%200MB-16a34a.svg)](#双引擎插件运行时)
[![Delivery](https://img.shields.io/badge/delivery-Plugin%20ZIP%202.0%20%2B%20MCP-525252.svg)](docs/PLUGIN-ZIP-2.0.md)

**简体中文** · [English](README_EN.md)

[两行命令一键部署](#新服务器两行命令一键部署) · [内置远程 MCP 接入](#ai-agent-一句话上线内置远程-mcp) · [插件开发规范](docs/APP-DEVELOPMENT-STANDARD-V0.8.0.md) · [Plugin ZIP 2.0 契约](docs/PLUGIN-ZIP-2.0.md) · [更新日志](CHANGELOG.md)

</div>

---

## 为什么做 OpenInfinite？

在 AI Coding 时代，用 Cursor、Claude Code、Antigravity 写一个好用的小工具只需要 10 分钟——但真正把这些应用**安全、体面、省内存地部署到自己的服务器上长期使用**，往往要反复折腾域名、HTTPS、登录鉴权、大模型 API Key 保管、数据库隔离与内存爆炸问题。

**OpenInfinite**（CCVV 出品）是一座面向个人开发者、小团队与 AI Coding Agent 的轻量级自托管应用平台：
- 借鉴 **Discuz! 插件式安装体验** 与 **iOS 式弹性内存调度**，让你在一台最低 **2 核 2G** 的入门云服务器上，同时安装并运行数十个 **0 内存静态 AI 插件** 与 **Next.js 全栈隔离应用**；
- 后台**一次配置**统一 AI 大模型网关与统一身份认证（含微信公众号/开放平台扫码登录），所有插件开箱即用，上游 API Key 永不进前端与插件容器；
- 原生内置 **Remote Streamable HTTP MCP (`/api/mcp`)**，AI Agent 一句话就能完成「写代码 → 服务端打包 → 安全上线 → 实时探针诊断」全闭环。

---

## 核心特性（V1.3.0）

| 模块 | 能力一览 |
| --- | --- |
| **双引擎插件运行时** | **零内存静态/SPA AI 插件**（`runtime: "static"`，共享 Nginx，单个应用 `0 MiB` 常驻内存 + 零配置 Traefik SPA 路由）与 **Next.js 16 Standalone 全栈容器**（`runtime: "node22"`，非 root 只读根文件系统、独立只读凭据与健康探针） |
| **iOS 式弹性内存治理** | `2C2G` 宿主机不设僵硬应用数上限；按空闲时长（默认 30 分钟）自动休眠释放容器内存、内存承压时 LRU 智能换出，用户访问时经 PostgreSQL `LISTEN/NOTIFY` 毫秒级触发唤醒并展示 CCVV 极简卡尺唤醒页 |
| **内置远程 MCP（`/api/mcp`）** | 零本地路径、配一次管全部：管理后台签发限权 Agent 密钥（`oi_mcp_*`），一条纯本地命令接入 Antigravity / Cursor / Claude Code；支持 `openinfinite_deploy_static` 一句话直发应用，具备防 CSRF、防覆盖容器应用、防静默扩权与一键全局熔断 |
| **OpenInfinite 轻 BaaS** | 同域身份（`/api/app-sdk/me`）、按 `(appId, userId)` 强隔离的云端轻数据（`/api/app-sdk/data`）与沙箱轻文件（`/api/app-sdk/files`，强制 `CSP: sandbox`），配套零依赖 `/sdk/openinfinite.js` |
| **统一 AI 大模型网关** | 一次配置 OpenAI 兼容服务商，AES-256-GCM 独立密钥环加密（支持零停机轮换）；服务端与同域浏览器双通道、模型场景别名（`default` / `fast` / `strong` / `embedding`）、主备故障切换、SSE 流式透传与分应用每日预算熔断 |
| **统一身份认证 & 门禁** | CCVV 哑光墨黑×纯白画册分栏统一登录页；支持 OAuth2+PKCE、微信公众号一键登录与开放平台 PC 扫码登录（UnionID 自动合并）、以及基于 Traefik `forwardAuth` 的应用级访问门禁（`public` / `authenticated` / `granted` / `admin`） |
| **独立数据库 & 文件存储** | 按宿主机策略授权的独立 PostgreSQL 实例与 `/data` 持久化卷；支持卸载保留数据、重装原子轮换凭据与备份快照 |
| **SLSA 验签一键在线更新** | 新机两行命令自动部署 HTTPS + 插件底座 + 更新代理；后续版本在后台一键检查并升级，宿主机本地通过 `gh attestation verify` 强制校验 GitHub SLSA 构建来源证明，自动备份、零插件重启、失败自动回滚 |

---

## 新服务器两行命令一键部署

支持全新 Linux AMD64 服务器（推荐 Ubuntu Server 24.04 LTS，最低 **2C2G / 40GB** 即可运行）。提前准备好域名 A 记录、放行 `80/443` 端口，并安装 `docker`（Compose v2）、`python3` 与官方 `/usr/bin/gh`：

```bash
sudo git clone --branch v1.3.0 --depth 1 https://github.com/xavier9802/OpenInfinite.git /opt/next-platform
sudo bash /opt/next-platform/infra/selfhost/scripts/ailab-host.sh init --version v1.3.0
```

安装向导会自动完成宿主机预检、SLSA 来源证明验签拉取不可变镜像摘要、自动识别宿主规格档位（`lite-2c2g` / `standard-4c8g` / `pro-8c16g`）、签发 HTTPS 证书、启用 Plugin ZIP 2.0 底座（`ailab-node22-v1`）与宿主机在线更新代理。

- 详细运维、非交互自动化部署、中断续装与备份恢复指南见：[新服务器部署与运维手册](infra/selfhost/README.md)
- 已部署老节点升级指南（含从 `xavier9802/ccvv-ailab` 迁移至 `xavier9802/OpenInfinite`）：[Updater 在线更新手册](infra/updater/README.md)

---

## AI Agent 一句话上线（内置远程 MCP）

面向个人与团队的轻量 AI 工具，无需 clone 仓库或手动打包 ZIP：

1. 登录 OpenInfinite 管理后台 → 左侧 **「MCP 与开发」**，签发一把限权 Agent 密钥（`oi_mcp_*`，仅存 SHA-256 摘要，可配置权限范围、应用白名单、有效期与一键全局熔断）。
2. 复制后台生成的**纯本地配置命令**（支持 Antigravity / Cursor / Claude Code，不下载任何远程脚本，无损保留原有 MCP 配置）在终端运行一次。
3. 直接用自然语言让 AI 调用 `openinfinite_deploy_static`、`openinfinite_list_apps`、`openinfinite_status` 与 `openinfinite_logs`，闭环创建、迭代并发布 `0 MiB` 常驻内存的静态 AI 插件。

---

## 双引擎插件开发 · Plugin ZIP 2.0

```mermaid
flowchart LR
  A["自然语言需求 / 本地开发"] --> B["0 MiB 静态 AI 插件 或 Next.js 全栈插件"]
  B --> C["远程 MCP 直发 / ailab pack"]
  C --> D["Plugin ZIP 2.0"]
  D --> E["安全校验与管理员权限确认"]
  E --> F["共享 Nginx 零内存托管 / 隔离容器按需休眠唤醒"]
```

### 1. 初始化脚手架

```bash
# 零内存静态 AI 插件（0 MiB 增量常驻内存，支持 SPA + AI 网关 + 轻数据/轻文件）
node scripts/ailab.mjs init paper-cards --static --spa --with-ai --with-data --with-files --name "论文精读卡片"

# Next.js 16 Standalone 全栈容器插件（--full 启用 DB + Auth + AI + PWA）
node scripts/ailab.mjs init my-tool --full --name "我的工具"
```

最小 `ailab.json` 仅需 3 个业务字段：

```json
{
  "slug": "my-tool",
  "name": "我的工具",
  "version": "1.0.0"
}
```

### 2. 构建、打包与校验（macOS / Windows / Linux 通用）

```bash
# 打包为标准 Plugin ZIP 2.0（检测到原生 C++ .node 依赖时加 --docker 使用 Linux AMD64 容器构建）
node scripts/ailab.mjs pack ./my-tool

# 本地运行健康探针与包结构自检
node scripts/ailab.mjs verify ./my-tool/dist/my-tool-1.0.0.zip

# 可选：通过限权令牌直接推送升级与查看在线日志
node scripts/ailab.mjs deploy ./my-tool/dist/my-tool-1.0.0.zip --server https://openinfinite.example.com
node scripts/ailab.mjs status --server https://openinfinite.example.com
node scripts/ailab.mjs logs --server https://openinfinite.example.com --lines 120
```

更多开发者资源：
- [专业开发规范（ABI 1.2.x / 1.0.x）](docs/APP-DEVELOPMENT-STANDARD-V0.8.0.md)
- [Plugin ZIP 2.0 协议契约](docs/PLUGIN-ZIP-2.0.md)
- [AI Agent Skill（`ailab-app-builder`）](.agents/skills/ailab-app-builder/SKILL.md)
- [快速开发指南](apps/platform-web/public/developer/app-zip-guide.md) · [ailab.json 示例](apps/platform-web/public/developer/ailab.example.json) · [Native Runtime SDK](sdk/native/README.md)

---

## 本地开发与测试

环境要求：Node.js `>=22.16.0 <23`（见 `.nvmrc`）、`pnpm 10.11.0`、Python 3（运维脚本测试）。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev

# 全量本地验证
pnpm typecheck
pnpm test:local
pnpm test:selfhost
pnpm test:installer
pnpm test:updater
pnpm test:license
pnpm license:check
```

## 工程目录

```text
apps/platform-web/        OpenInfinite 门户、应用中心、管理后台、统一身份、AI 网关与远程 MCP
apps/notes/               内置示例应用样板
packages/contracts/       Manifest、Plugin ZIP 2.0、宿主机容量与弹性内存治理契约
sdk/native/               Native Runtime & 统一身份 SDK
scripts/                  跨平台 CLI（ailab.mjs）、本地 stdio MCP 与依赖许可审计门禁
services/selfhost-worker/ 容器隔离安装、休眠唤醒调度与生命周期 Worker
infra/selfhost/           新服务器一键部署（ailab-host.sh）、SLSA 解析与运维脚本
infra/updater/            宿主机 systemd 在线更新与自动回滚代理
infra/deployment-center/  独立应急部署中心
docs/                     架构规范、插件契约与运维 Runbook
.agents/skills/           AI Coding Agent 专用 Skill
```

---

## 社区、安全与开源协议

- **开源协议**：本项目原创源码基于 **[Apache License 2.0](LICENSE)** 正式开源，请保留 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 归属声明。
- **品牌与兼容说明**：对外品牌为 **OpenInfinite**（CCVV 出品）；为保证已部署节点零停机升级，GHCR 镜像仓库名（`ccvv-ailab-core`、`ccvv-ailab-worker`、`ailab-node22-v1`）、更新清单 `product` 字段及 `AILAB_*` 环境变量保持向后兼容。详情见 [TRADEMARK.md](TRADEMARK.md)、[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) 与 [COMPLIANCE.md](COMPLIANCE.md)。
- **参与贡献**：欢迎提交 Issue、PR 或分享你的 OpenInfinite 插件，请查阅 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- **安全漏洞报告**：请勿在公开 Issue 中披露安全漏洞，请遵循 [SECURITY.md](SECURITY.md) 通过 GitHub Security Advisories 私下提交。
