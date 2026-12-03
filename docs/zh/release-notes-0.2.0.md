# DualMind 0.2.0 — 分支选择、并行任务与多轮对话

[English](../en/release-notes-0.2.0.md) · [文档索引](./README.md)

**2026-12-03 在本地准备的源码版本。** 扩展 ID 为 `Pro-qing.dual-mind`。

## 变更

- 使用当前检出时保留暂存、未暂存和未跟踪的改动，以及已初始化子模块的实际进度。自定义分支和 DualMind 专用分支可从 HEAD、本地分支或指定本地提交建立独立检出。[分支选择](./usage.md#开发分支选择开发版本)
- 同一工作区可并行执行多个独立任务，各自暂停、停止或恢复。DualMind 根据实际检出目录和操作涉及的 Git 引用检查跨窗口冲突。[任务生命周期](./task-lifecycle.md)
- 每条需求内依次展示 Reviewer、Worker 和系统的轮次。返工开启新轮次，恢复续接已保存的轮次，证据面板可定位到对应的折叠。[对话设计](../design/v0.2.0/README.md)

## 安装

安装前用同名 `.vsix.sha256` 文件校验 `release/dual-mind-0.2.0.vsix`。[本地安装说明](./usage.md#安装本地-020-包)
