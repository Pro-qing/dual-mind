# DualMind 0.1.0 — 命令证据引用校验

[English](../en/release-notes-0.1.0.md) · [文档索引](./README.md)

**2026-12-02 在本地准备。** 扩展 ID 为 `Pro-qing.dual-mind`。

## 变更

- 宿主按本次运行的命令输出记录核对 Worker 提交中的证据 ID。遇到未知 ID 时，宿主拒绝该工具批次并返回可用 ID。
- 验证命令只能关联采用命令验证的验收项。Reviewer 可用宿主返回的 ID 纠正未知的输出引用。[宿主／界面协议](./protocol.md)

## 本地安装包

安装包为 `release/dual-mind-0.1.0.vsix`，校验文件为 `release/dual-mind-0.1.0.vsix.sha256`。[交付记录](./releasing.md#010-本地交付)
