# DualMind 0.0.9 — 编辑器集成

[English](../en/release-notes-0.0.9.md) · [文档索引](./README.md)

**2026-12-01 在本地准备。** 扩展 ID 为 `Pro-qing.dual-mind`。

## 变更

- 任务和聊天可附加编辑器的选区或当前文件，包括未保存的改动。宿主遮盖凭据，每份 UTF-8 快照上限为 16 KiB。请求排队、重试和恢复时复用原快照。
- 可在 VS Code 原生只读差异编辑器中按任务固定基点逐文件审查。差异标题栏可返回对应任务的成果面板，在面板中显式确认提交和合入。
- 随包提供 42 组已审核的 SVG／PNG，包括编辑器附件和原生差异场景 41–42。[已审核图稿](../design/v0.0.9/README.md)

## 本地安装包

本地安装包为 `release/dual-mind-0.0.9.vsix`，对应的校验文件为 `release/dual-mind-0.0.9.vsix.sha256`。[交付记录](./releasing.md#009-本地交付)

验证使用模拟模型和临时 Git 仓库，覆盖附件草稿保留、脱敏、快照复用和原生差异审查。[开发日志](./development-log.md)
