# DualMind 0.0.10 — Reviewer 结构化验收

[English](../en/release-notes-0.0.10.md) · [文档索引](./README.md)

**2026-12-01 在本地准备。** 扩展 ID 为 `Pro-qing.dual-mind`。

## 变更

- 有效的 `submit_review` 即可结束任务。宿主在记录验收前检查反馈及审查时的成果指纹。
- 缺少审查工具调用或提交无效结论时，Reviewer 可以自动纠正一次。第二次失败会暂停，历史记录保留具体错误。
- 点击**继续执行**，可从已保存的审查阶段继续，复用原有的 Worker 提交与证据。[恢复说明](./execution-recovery.md)

## 本地安装包

安装包为 `release/dual-mind-0.0.10.vsix`，校验文件为 `release/dual-mind-0.0.10.vsix.sha256`。[交付记录](./releasing.md#0010-本地交付) · [验证记录](./development-log.md#2026-12-01--0010-本地版本准备)
