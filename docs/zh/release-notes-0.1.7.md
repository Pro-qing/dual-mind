# DualMind 0.1.7 — 大型 Git 仓库支持

[English](../en/release-notes-0.1.7.md) · [文档索引](./README.md)

**2026-12-02 在本地准备的源码版本。** 扩展 ID 为 `Pro-qing.dual-mind`。

## 变更

- 新建任务和执行准备检查子模块或未提交改动时，逐条读取 Git 索引、提交树和状态记录。读取 diff 等完整结果时，stdout 与 stderr 的合计上限为 2 MiB。
- 停止执行会取消正在准备工作区的 Git 命令。中断的准备记录可供重试。Git 错误会记录命令类别、阶段、已读取字节数和适用上限。[架构说明](./architecture.md)

## 验证

回归测试使用索引和提交树输出均超过 2 MiB 的临时干净仓库，覆盖新建任务读取仓库信息及执行准备。实现在 Ubuntu 20.04、Node.js 24.22.3 和 Git 2.25.1 环境下通过 `npm run check`。
