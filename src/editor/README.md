# VS Code editor integration / VS Code 编辑器集成

`context.ts` captures the most recently active open local text editor on request. It takes the primary selection or the full buffer, including unsaved changes. It checks workspace trust and canonical paths for the source project and the task's verified worktree. `contextData.ts` validates the 16 KiB UTF-8 attachment and redacts configured credentials and common credential patterns before sending it to the Webview or saving it. Review the preview before use.

`context.ts` 按用户请求读取最近活动且仍打开的本地文本编辑器。优先取主选区，无选区时取完整缓冲区，包括未保存改动。宿主核对工作区信任和规范路径，将来源限定在项目及已验证的任务工作树。`contextData.ts` 校验 16 KiB UTF-8 限制，在返回 Webview 和保存前遮盖已配置凭据及常见凭据格式。使用前请核对预览。

Task requirements store their attachment in the draft and pin it at execution start. Chat stores its attachment with the message ID. The model receives the saved attachment as reference data when it processes that request. Conversation and run records keep the attachment available for history and recovery.

需求附件随任务草稿保存，开始执行时固定为运行快照。聊天附件随消息 ID 保存。模型处理对应请求时收到已保存的附件作为参考资料。会话和运行记录保留附件供查看历史和故障恢复。

`../git/taskFileDiffs.ts` compares the task baseline with the bound worktree. It validates file paths and checks an up-to-date preview token. A preview requires regular UTF-8 text up to 2 MiB per side. `diffDocuments.ts` opens two fixed read-only snapshots in VS Code and supports up to 16 open task diffs. **Open Task Artifacts** returns to the corresponding task for commit, merge and conflict confirmations.

`../git/taskFileDiffs.ts` 比较任务基点与绑定的工作目录，校验文件路径和成果令牌。差异支持每侧不超过 2 MiB 的 UTF-8 普通文本文件。`diffDocuments.ts` 在 VS Code 中打开两份固定的只读快照，最多可同时打开 16 个任务差异。**打开任务成果**会定位对应任务并展开成果面板，供确认提交、合入和冲突处理。

[Usage](../../docs/en/usage.md#editor-context-and-file-diffs) · [使用说明](../../docs/zh/usage.md#编辑器上下文与逐文件差异) · [Approved designs / 已审核图稿](../../docs/design/v0.0.9/README.md)
