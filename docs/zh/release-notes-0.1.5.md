# DualMind 0.1.5 — 验收交接与 Worker 恢复

[English](../en/release-notes-0.1.5.md) · [文档索引](./README.md)

**2026-12-02 在本地准备。** 扩展 ID 为 `Pro-qing.dual-mind`。

## 变更

- 成果通过审查且只剩人工提交或合入时，Reviewer 结束验收，并在审查卡片说明下一步。使用独立工作树时，在**任务成果**面板确认提交和合入。合入时会核对已提交内容与验收记录是否一致。[使用说明](./usage.md)
- Worker 回复中缺少工具调用时，宿主自动提醒一次用 `finish_work` 提交已有成果。同一轮次和方案版本第二次漏调时暂停。点击**继续执行**后，从保存的 Worker 阶段恢复并复用已有文件和证据。[恢复说明](./execution-recovery.md)

## 本地安装包

安装包为 `release/dual-mind-0.1.5.vsix`，校验文件为 `release/dual-mind-0.1.5.vsix.sha256`。[安装说明](./usage.md#安装本地-015-包)
