# OpenInfinite 合规与开源门禁说明

## 1. 开源协议与许可边界（Apache License 2.0）
- **仓库与官方镜像可见性**：主仓 `xavier9802/OpenInfinite`、正式 GitHub Releases（`ailab-release.json` + SLSA v1 来源证明）以及 GHCR 三大核心镜像（`ccvv-ailab-core`、`ccvv-ailab-worker`、`ailab-node22-v1`）均为 **Public**，可供查看、自由自托管、二次开发与商用。
- **原创代码开源许可**：本项目原创源码自 **v1.3.0** 起正式采用 **Apache License 2.0**（见根目录 `LICENSE` 与 `NOTICE`）。二次分发或衍生作品须保留 `LICENSE` 与 `NOTICE` 归属声明，品牌与商标使用遵循 `TRADEMARK.md`。
- **第三方依赖归属**：源码与镜像内均完整保留上游第三方许可文本、版权与归属说明（见 `NOTICE`、`THIRD_PARTY_LICENSES.md` 与 `licenses/`）。

## 2. 依赖与许可自动化门禁
- 依赖安装后，在工程根目录执行 `pnpm license:inventory`（清单）及 `pnpm license:check`（严格门禁）。无依赖的 DevKit 可直接 `node scripts/license-audit.mjs --gate`。`pnpm test:license` 运行测试。
- 许可工具使用 Node 内置模块、读取 pnpm lock 记录、已安装 `package.json` 和许可文件。报告及 SPDX 2.3 格式锁定包清单输出到 `compliance/output/`。并非完整运行时 SBOM，不包含镜像、bundled dependencies、源码相似性或商标检查；自动化工具报告不构成法律意见。
- MIT、ISC、BSD-2/3-Clause、Apache-2.0、PostgreSQL 等按策略允许但必须保留实际许可文本。复杂 SPDX 表达式、Unlicense、GPL/LGPL/AGPL/MPL 等进入人工专项审核；未知、无授权、未安装锁定项、缺失许可文本、冲突或未锁定包默认阻断。未安装跨平台可选包不可自动通过。
- `compliance/reviews.json` 默认空数组。审核人员可添加精确 `key` (`name@version`)、`status` (`REVIEW/NOT_INSTALLED/MISSING_TEXT`)、`license`、`reviewer`、`reason`、`evidence`、`expires` (`YYYY-MM-DD`)；必须有真实证据、版本匹配及有效期，不可为了通过而填虚假授权。`UNKNOWN/UNLOCKED/CONFLICT` 不可通过该例外绕过。
- GitHub Actions `license-check.yml` 与正式发版工作流 `.github/workflows/release-images.yml` 均强制运行真实依赖安装与 `pnpm license:check` 门禁，通过后方可执行正式镜像推送与 GitHub Release SLSA 签发。

## 3. OCI / 系统组件合规审查
对正式发行的不可变镜像 digest（`core`、`worker`、`ailab-node22-v1` 及宿主机使用的 `postgres`、`traefik`、`nginx` 基础镜像），企业级分发方在二次打包时应按需使用固定版本 Syft 等工具补充镜像级 SPDX/CycloneDX 扫描与上游基础镜像归属核查。

## 4. 商标边界
依据 Apache License 2.0 第 6 条，代码开源许可不包含品牌商标授权，详见 [TRADEMARK.md](TRADEMARK.md)。
