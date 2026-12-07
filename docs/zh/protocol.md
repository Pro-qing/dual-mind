# 宿主与 Webview 通信协议

[English](../en/protocol.md) · [文档索引](./README.md)

[工具错误处理与前端统一接入](./tool-errors.md)已实现：结果分层、批次失败跳过、三次重复暂停及完整生命周期页面。

**当前功能：**[工作树、上下文摘要与成果收尾](./task-lifecycle.md)及[工具错误处理](./tool-errors.md)的宿主与前端自 0.0.6 起提供。[场景 30–34](./task-lifecycle-proposal.md)与[场景 35–37](./tool-errors-proposal.md)保留原审核和实现记录。

**当前源码版本 0.2.1 · 2026-12-07 在本地准备。** [版本说明](./release-notes-0.2.1.md)

## 页面状态与错误兼容

Webview 本地导航为 `{view: "home"}`、`{view: "task", taskId}` 或 `{view: "api" | "defaults" | "execution" | "roles", returnTo}`；`returnTo` 只能指向主页或任务。它独立于任务存储的 `selectedTaskId`，不触发后台执行。旧页面状态和失效任务有主页回退。

任务保存成功的 `result` 另带 `savedTaskId`，桥接将其附到 `ActionReply`；创建后的导航使用该 ID，不受同时发生的任务选择影响。

共享 `AppError` 包含 `code`、可选 `params`（字符串或数字）和可选 `details`（脱敏原始文本）。`execution.result`、`result`、`fatal` 以及 `RunSummary`、`RunEvent` 支持可选 `fault` 字段。原有错误字段仍被兼容读取，持久化版本不变。前端优先使用 `fault`，再将旧文本作为原始详情显示；不会按英文文本猜测错误标识。

执行桥接保留 45 秒超时，超时消息要求先确认当前执行状态再重试，不表示任务已经取消。工作台关闭拒绝等待中的请求。角色协议历史继续使用原有工具结果结构；公开工具和检查事件另附错误信息供本地化显示。原始命令输出保持原文。错误参数与详情在写入日志及宿主发送前脱敏；若读取凭据失败，不发送可能包含凭据的详情。

当前内部协议支持本地工作台，不属于稳定公开 API。类型在 `src/shared/model.ts`，校验和持久化在 `src/core/store.ts`，传输在 `src/workbench.ts` 与 `webview/src/bridge.ts`。

## 入口

- `dualMind.openWorkbench`：打开或定位一个面板，React 渲染宿主快照后命令完成。
- `dualMind.showStatus`：本地化就绪提示。
- `dualMind.language`：应用／用户设置，可选 `auto`、`zh-CN`、`en`；自动模式依据 VS Code 显示语言解析。

## 消息

| 方向      | 消息结构                                             | 行为                                   |
| --------- | ---------------------------------------------------- | -------------------------------------- |
| UI → 宿主 | `ready`                                              | 请求初始状态                           |
| UI → 宿主 | `rendered`                                           | 确认 React 首次渲染                    |
| UI → 宿主 | `request`，含 `requestId` 和 `action`                | 提交需校验的操作                       |
| 宿主 → UI | `snapshot`                                           | 初始化或设置变化后刷新状态             |
| 宿主 → UI | `result`，含对应 `requestId`、`ok`，以及快照或错误码 | 确认持久化成功，或返回可本地化的错误键 |
| 宿主 → UI | `fatal`，含错误码                                    | 报告初始状态加载失败                   |

快照包含解析后的语言、语言选择、工作区可用性／名称、任务、选中任务 ID、连接摘要、智能体默认绑定，以及当前语言的 Reviewer 预设。连接摘要仅含 `hasKey` 布尔值，不含凭据。

## 已支持操作

| 范围          | 操作                                                                      |
| ------------- | ------------------------------------------------------------------------- |
| 任务          | `task.save`（创建／编辑任务）、`task.select`、`task.delete`               |
| 连接          | `connection.save`、`connection.delete`、`connection.key`、`defaults.save` |
| Reviewer 角色 | `role.save`、`role.reset`、`role.delete`                                  |
| 环境          | `language.set`、`workspace.open`                                          |

编辑和删除携带对应项目 ID，破坏性操作要求请求中明确确认。宿主只提取支持的字段，校验文本、URL、正整数轮次和引用 ID，拒绝未知操作，并检查工作区可用性。界面收到宿主确认后才将保存视为成功。

## 数据与语言规则

任务保存角色快照，包括稳定 ID、内置／自定义标识、名称、用途、指令和语言（`en`、`zh-CN`、`original`）。编辑任务保留其快照，即使对应预设已修改或删除。任务数据保持版本 1 和 `status: draft`，实际执行状态由独立执行摘要提供。

内置角色的编辑和恢复明确指定语言，不能重命名或删除内置角色。自定义文本按录入内容保存。切换语言改变界面标签和默认定义，不改写任务内容。通过界面选择器切换前，未保存的角色编辑由“保存／放弃修改／取消”弹窗处理。

密钥录入请求由宿主打开原生密码输入框，宿主通过 `ExtensionContext.secrets` 保存密钥，只返回是否存在。Webview 操作不接受原始密钥；密钥不进入快照、日志或普通配置。

## 模型查询契约

当前开发分支已实现；已发布的 0.0.1 制品保持原样。

| 方向      | 消息                                               | 含义                                                           |
| --------- | -------------------------------------------------- | -------------------------------------------------------------- |
| UI → 宿主 | `models.query`、`requestId`、`connectionId`        | 明确查询已保存的连接                                           |
| 宿主 → UI | `models.result`、`requestId`、`connectionId`、`ok` | 成功返回 `result.models`、`result.fetchedAt`；失败返回 `error` |
| 宿主 → UI | `models.invalidated`、`connectionId`               | 取消并清除该连接的缓存结果                                     |

宿主读取已保存的地址和密钥；查询消息不含凭据或任务内容。OpenAI 兼容连接使用 Bearer 认证；Anthropic 使用 `x-api-key` 和 `anthropic-version` 并按游标分页；Command Code 使用其兼容 API 的 Bearer 认证，并按所选协议及模型 `supported_endpoints` 元数据筛选。模型 ID 仍由用户手动选择或输入。每个连接最多一个在途请求，超时 20 秒、响应上限 2 MiB，消息桥兜底超时 30 秒。重定向和无效正文返回经过过滤的错误码。

成功修改地址／密钥或删除连接使结果失效。请求及连接 ID 防止迟到响应恢复旧数据。修改名称／默认模型保留结果。列表只临时缓存，不进入快照；存储版本和历史任务保持兼容。刷新不选择模型或改写已保存 ID。空列表与错误保留手动输入。成功只验证列表访问，不验证推理。

## 剩余协议工作

专用 worktree 成果处理已有宿主接口，页面入口已接入；多任务并行执行仍属于后续工作。[保留的设计参考](./design.md)说明目标界面。已实现的异步执行消息关联任务及执行实例；活动任务删除等待停止确认，失败时保留记录。只读示例使用界面内数据，不发出任务修改请求。

宿主、存储及[场景 38](./review-workbench-proposal.md)设置界面均提供 Provider／协议字段。设置页开放三种协议及 Command Code 兼容入口；地址、Provider 或协议改变后须先保存再查询，成功保存使旧查询结果失效。旧客户端省略 Provider、协议或模型窗口字段时保留原配置。

## 角色交接边界

执行服务现已实现下列交接约定。原任务存储仍为版本 1，执行记录独立保存，不迁移任务。

- 每个工作区、任务及执行实例分别维护 Worker／Reviewer 历史。共享连接、模型或缓存的模型列表不能合并历史。
- 两者收到同一份固定的任务需求和验收条件，各自使用执行开始时固定的角色指令及配置。之后编辑预设或默认值不影响当前执行。
- Reviewer 的规划和审查仅提供只读检查工具；只有 Worker 可取得源文件写入、删除及命令执行工具。Reviewer 读取已有命令／检查结果，不自行运行命令。
- Worker → Reviewer 只交接当前成果和测试证据；Reviewer → Worker 交接结论、问题及修改要求。交接关联任务、执行实例、轮次、发送方和接收方，由宿主核对工作区归属。
- 交接排除完整会话、内部分析、无关工具记录和凭据。交接文本是需要评估的内容，不能替换接收方角色指令。
- 按执行实例和角色分发结果及取消事件。已取消或被替代的执行不能将迟到输出追加到任一历史。重试必须能够区分尝试身份，避免旧尝试的迟到结果覆盖当前尝试或进入另一个角色。

模拟服务测试捕获 Chat Completions、Responses 和 Anthropic 请求，验证 Command Code 能力筛选、角色历史隔离、Reviewer 只读权限及 Pair 式完成条件。验收不读取个人 API 凭据或发起付费请求。

## 内部 Git 工作目录服务

开发分支新增仅宿主调用的 `prepare(taskId)` 和 `files(taskId, role)`，它们仍由执行服务在宿主内部调用，增加可选任务 Git 策略字段。宿主解析已保存任务、源仓库及存储目录，仅接受指定模式的已有本地分支名称，不接受任意路径或 Git 命令。返回的文件接口在生命周期内固定宿主选定的角色；两个角色都有列表、读取、状态及差异访问，内部提供指纹和经校验的目录解析能力（不代表可执行命令），Worker 额外具有写入能力。审查通过不能修改文件或触发合并。

准备返回登记的基准、分支、目录和阶段，递归任务同时返回各仓库的绑定信息。错误区分缺少子模块对象、布局变化、目录有修改和归属变化，同时保留 Git、存储及运行错误。失败时保留意图记录及部分资源，错误指出关联位置，不直接返回 Git 原始 stderr。删除任务或变更工作区／绑定后撤销文件访问。

旧客户端删除任务保留 Git 记录、worktree 和分支。新宿主支持显式保存清理及删除请求中的可选 cleanup；页面入口已接入，详见[生命周期说明](./task-lifecycle.md)。仅专用 worktree 可按此流程人工清理（不可删除直接模式的当前项目）：先检查并保存任务成果（包括未跟踪及忽略文件），再运行不带强制参数的 `git -C <源仓库> worktree remove <任务目录>`；只有 Git 确认已安全合并时，才使用 `git -C <源仓库> branch -d <任务分支>` 删除分支。如果命令拒绝，则保留资源并先处理剩余成果。历史登记记录保留作为恢复信息；服务不会接管未知分支／目录，也不会自动重建缺失的就绪目录。

## 执行消息与持久化

`execution.request` 将请求 ID 与配置保存、开始／重新执行、暂停／继续／停止、暂停时反馈、历史分页、差异预览或打开任务目录操作关联。`execution.result` 返回执行快照及可选历史页，或经过过滤的错误。`execution.update` 批量推送摘要和公开事件；事件关联任务 ID、执行 ID、序号，以及适用时的角色／请求 ID。界面去重事件，任务聊天贯穿多次执行，原始历史接口继续按执行读取。模型请求和命令运行不占用设置存储队列。

宿主将命令预设保存到 `dualMind.execution.config`，并在工作区扩展存储中按运行原子替换 `run-summaries/<runId>.json`。首次使用时会从 `dualMind.execution.v1` 导入已有运行摘要并读取原命令预设。每次运行的事件写入 `runs/<runId>.jsonl`，每页最多 80 条。删除任务会清理对应的运行元数据、历史和对话日志，已保存的 Git 成果仍可恢复。API 密钥和私有推理内容不写入日志。连接接受可选 `provider: openaiCompatible | commandCode` 与 `protocol: chatCompletions | responses | anthropic`；旧记录不迁移，缺省解释为 OpenAI 兼容 Chat Completions。请求保留网关前缀，不自动切换 Provider 或协议。Anthropic 使用 Messages 流式接口和原生工具调用／结果块；Command Code 使用兼容 API，查询模型时要求协议能力元数据，不按模型名称猜测兼容性。

状态包括 preparing、planning、worker、checking、reviewer、answering、pausing、paused、stopping，以及终态 answered／stopped／completed／roundLimit／failed／interrupted。answered 仅表示答疑完成，不是验收通过。暂停仍占用工作区名额；停止须在取消请求和命令结束后确认。宿主重载将未完成执行标记中断，手动重新执行创建新执行 ID，不重放旧调用。宿主拒绝编辑活动任务及修改关联连接的地址／协议／密钥。删除活动任务先停止执行，再移除可见执行历史，保留 Git 成果。

初始规划通过 `submit_plan` 下发方案，`finish_work` 提交成果，`submit_review` 返回包含证据、置信度、风险和下一步的 `pass`／`fail` 结论。任务以工具调用中的结论为准。宿主执行并记录已启用的附加检查。命令失败、未逐项引用验收条件及 Worker 报告的未解决项供 Reviewer 判断。Reviewer 使用只读工具。结束任务时提交 `pass`、`nextStep.action: "finish"` 和不低于 0.8 的置信度，并省略 `nextPlan`。宿主在记录验收前检查待处理反馈和审查时的成果指纹。`continue` 需要提供 Worker 可执行的完整后续方案。只剩人工提交或合入时，Reviewer 结束验收，并在 `nextStep.instructions` 中记录交接步骤。双方各自保留历史。

## 任务分支选择

`TaskInput.git`／`TaskDraft.git` 为可选字段：`{mode: "managed"}`、`{mode: "current"}` 或 `{mode: "branch", branch: "已有本地分支名"}`。旧任务缺省按专用模式解释；编辑时省略字段保留已有选择。宿主拒绝准备后的策略变更，不接受任意路径、版本表达式或 Git 命令参数。

`git.branches` 返回当前分支、提交、已有改动状态、本地分支和近期提交。`git.base.resolve` 读取本地对象并将唯一的提交哈希解析为完整 ID。专用策略可带 `branchName` 和 `baseCommit`，后者与 `baseBranch` 互斥。执行快照按任务返回 `activities`、`startingTaskIds` 和 `gitOperationTaskIds`。原地运行保存实际基点与启动改动指纹。`binding` 校验保存的目录、分支和 HEAD。

删除任务保留登记及成果。上文 worktree 人工清理步骤只适用于专用模式，不可对用户当前项目执行；直接模式不会自动还原文件或切回原分支。

## 方案、成果和命令证据

ExecutionConfig 新增可选 customCommandsEnabled；缺省按原命令数组是否非空归一化，不改变存储键。关闭只停止使用附加命令，不清空内容。默认执行不要求检查数组非空。

TaskPlan 包含宿主分配的 version、objective、requirements、steps、criteria 和 revisionReason。每个验收项包含稳定 id、description、verification（command／reading）、evidence 及 reason；reading 必须说明原因。方案最多 40 个步骤和 40 个验收项。修订必须说明原因并保留已有验收 ID 与验证方式。

Worker 的 `finish_work` 包含 `summary`、`completedSteps`、可选的 `evidence` 和 `unresolved`。宿主补充 `planVersion` 与成果指纹。已提供的 `commandIds` 必须与本次运行中宿主记录的命令输出 ID 完全一致；未知 ID 会在 Reviewer 验收前拒绝整个工具批次。空 `commandIds` 仍然有效，包括阅读型验收项；自由文本证据仍可使用。Reviewer 的 `submit_review` 包含 `pass`／`fail`、`risk`、`confidence`、`issues`、`evidence`、`reasoning`、`summary` 和 `nextStep`。同一审查轮次和方案版本允许一次自动纠正。第二次无效回复触发 `reviewCorrectionExhausted` 暂停，只读检查保留当前计数。

`unresolved` 用于向 Reviewer 说明 Worker 报告的阻塞事项。旧 `evidenceInvalid` 记录继续可读；消息封装和存储版本保持兼容。模型／工具计数不设累计上限，恢复时保留。存在未完成且被跟踪的子进程时，命令返回 `backgroundIncomplete` 并保留 `actualExitCode`，供 Reviewer 判断。

`run_command` 接收 name、command（shell 文本）、可选 cwd（默认 dot）、purpose（prepare／verify／explore）、criterionIds 和可选 timeoutSeconds（默认 180）。Worker 用 `explore` 进行只读探索；只有方案中标记为 `command` 的验收项可以用于 `verify`。配对错误时，宿主诊断会指出验收项类型和正确操作。只有 Worker 获得此工具；规划／答疑保持只读。宿主填写证据 ID、agent、phase、planVersion（尚无方案时为 0），并记录 shell、指纹、输出及结果。Reviewer 可通过 `read_command_output` 读取既有结果，但不能发起验证命令。读取未知 ID 时，宿主返回可恢复提示和精确的已记录 ID，不会猜测或替换。旧预设保留 program／args，缺少 agent 的历史命令按 Worker 解释。见[通用 shell 执行](./shell-execution.md)。

RunSummary 可选 plan、submission、review 保存当前展示所需内容。RunEvent 新增 plan／submission 种类及可选 detail 判别联合（plan、submission、review、command），完整历史保留各版本。旧字段及旧记录继续可读；planning 是新增可暂停阶段。各角色仅收到阶段允许的工具，完整工具批次的嵌套类型与限制先校验后执行。

命令启动新增 commandNotFound、commandPermissionDenied、commandStartFailed 和 commandPlatformUnsupported 结构化错误，参数包含适用的命令名称和程序路径；详情沿用脱敏规则。非零退出、超时、输出超限和停止仍使用既有错误标识。旧 systemd 错误表仅用于读取历史记录，不再由新运行器生成。运行响应、方案及证据的存储字段均保持兼容，不迁移数据。

## 任务消息与独立分页

新增执行动作：

| 动作              | 参数与结果                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `message.send`    | `taskId`、客户端 UUID `messageId`、1–50,000 字符 `text`；先持久化再确认，相同 ID 重试不会再次启动                          |
| `messages.resume` | `taskId`；用户明确继续处理停止／中断后保存的消息，不自动恢复手动暂停                                                       |
| `conversation`    | `taskId`、可选不透明 `before`；返回 `conversation: {messages, requests?, before?}`，最多 40 条                             |
| `evidence`        | `taskId`、可选 `runId`、`through` 序号及不透明 `before`；返回 `evidence: {events, requests?, before?}`，最多 80 条分组记录 |

`TaskMessage` 包含稳定 `id`、`taskId`、`time`、`role`、`kind`、`text`，以及可选 `userRequestId`、`status: pending | processing | handled`、`runId`、`sequence`、`round`、`detail`、`fault`。每条用户请求单独处理，答复与执行事件都保留该请求 ID 以供归组。消息文本、参数和详情均先脱敏；模型与命令原文不自动翻译。`conversationVersion` 通知前端消息更新，分页读取不覆盖更新到的执行状态。

`RunSummary` 增加可选 `kind: conversation | execution`、`previousRunId` 与 `sourceMessageIds`。`answering` 可暂停，`answered` 为纯答复终态，不能当作验收通过；旧运行省略 kind 时仍作为执行。原来的执行、历史和配置接口保持兼容。新增 `messageInvalid`、`messageConflict`、`continuationUnavailable`、`conversationUnavailable` 使用统一双语错误表。

`submit_answer` 参数为非空 `answer`，仅在消息处理阶段提供；同一工具批次不能混用两个完成工具。该阶段也可提交完整 `submit_plan`，活动方案修订仍须保留验收项并说明原因。模型处理历史继续按角色隔离；公开交接包含原始需求、用户补充、上次方案／成果／验收和真实命令信息，旧命令记录不得验证新运行成果。

## 编辑器集成

- `editor.capture` 接受可选 `taskId` 并返回 `editorContext`。宿主确定可信本地编辑器，并校验文件属于项目或绑定工作树。返回值包含 `source`、相对 `path`、从 1 开始的 `startLine` 和 `endLine`、`dirty` 及不超过 16 KiB UTF-8 的脱敏 `text`。
- `task.save` 接受可选 `input.editorContext`，`message.send` 接受可选 `editorContext`。同一消息 UUID 重试时，脱敏文本和附件必须一致。`TaskMessage` 和 `RequestSummary` 携带可选附件。初始请求取运行元数据，聊天请求取已记入日志的消息。旧记录没有附件。
- `editor.diff.files` 接受 `taskId`，返回 `taskFileChanges: {token, files}`。每项含相对 `path`、变更 `status` 及可选的 `previousPath` 或 `unavailable` 原因。`editor.diff` 接受对应的 `taskId`、`path` 和 `token`。宿主复查任务绑定和差异令牌，再打开固定的只读文档。文件正文留在 VS Code 编辑器中。修改成果仍使用已有操作令牌及确认流程。
- 编辑器标题栏操作通过宿主的差异文档登记确定任务。带有 `artifacts: true` 的一次性 `navigationRequest` 选中对应任务并展开成果面板。

## 原生 shell 命令

Worker 和宿主检查共用[通用 shell 执行层](./shell-execution.md)，自动继承环境；Reviewer 保持只读并判断已有命令结果。无需语言专用设置。已配置 macOS 和 Windows 原生 CI，须观察到实际通过后才能标记为已验证。历史验证报告保留当时范围。

## 可选活动状态与公开过程接口

`ExecutionSnapshot.activity` 是可选的临时字段，包含 `id`、`taskId`、`runId`、`agent`、`phase`、`stage`、`startedAt`，以及可选 `requestId`、`userRequestId`、`tool`、`commandId`、`label`。stage 为 waiting／receiving／tool／command。快照与订阅只包含脱敏元数据，不含模型私有协议或原始命令参数。活动不存入执行记录，宿主重启后不恢复。

`conversation` 请求增加可选布尔 `includeProcess`，默认 false 兼容现有客户端。开启后 `TaskMessage.kind` 可为 `process`，包含 `requestId` 和 `userRequestId`。公开文本按运行、用户请求、角色和模型请求归并，从完整运行历史投影后再分页，不依赖最近 80 个事件。首个事件提供稳定 ID／时间，sequence 更新为最后包含的事件以定位证据。缺少角色的旧文本仍只在证据中展示。原日志不重写，答复和提交仍是独立消息；已审核聊天界面发送 `includeProcess: true`，旧客户端继续使用默认投影。

`TaskWorkspaces.prepare(taskId, strategy?, taskName?)` 接收宿主读取的任务标题，旧内部调用者默认 `task`。新专用绑定增加可选版本 2 命名元数据；无元数据的旧绑定保留原名称。伪造任务后缀、不匹配的命名元数据和登记分支变化均被拒绝。

`EvidencePage.summary` 可选包含 `{records, errors}`，统计所请求范围内分页前的全部归并记录。同一记录的流式块只计一次；结构化错误、error 类型或失败命令证据计入错误。面板最小化时界面继续读取全范围计数，与面板上次打开时的记录数比较，不改变用户当前证据范围；需要时另行读取范围内的显示列表。

## 故障恢复

宿主现已保存角色、阶段、操作结果和执行位置，支持失败及重载后从原运行继续，使用当前模型连接并保持原方案、工作轮次和未提交文件。只读 `read_operation` 可读取旧操作；恢复不依赖最近 80 条界面事件。普通工具失败仍返回模型；尚未收到有效流事件的临时连接故障最多请求三次，含等待共用 120 秒预算。认证、额度和协议问题不自动重试。

带播放图标的**继续执行**可接续暂停及符合条件的失败／中断运行。固定恢复提示显示角色、阶段、保存位置和阻塞原因，证据面板最小化时仍可查看。恢复检查与可取消的重试等待使用宿主真实状态和请求次数，倒计时仅在界面更新。“重新执行”仍创建新运行。设计见[已审核恢复界面](./recovery-proposal.md)，日志、进程与证据限制见[恢复说明](./execution-recovery.md)。

## 侧栏页面连接与迁移

`dualMind.tasks` 是原生 WebviewView。`AppSnapshot.initialViewState` 是可选的白名单显示状态，包含版本、导航、每任务展开及最小化偏好，不包含凭据、原始环境或恢复上下文。已有页面 state 优先，其次工作区镜像，再次旧页签状态；旧客户端忽略新增字段。

UI → 宿主 `view.state` 镜像显示状态，`navigation.ack` 使用导航请求 ID 标记已消费。`rendered` 可附带显示状态，宿主保存成功后才完成初始化握手及旧页签关闭。状态写入串行化，页面替换后旧回调不能回复新页面。`ready` 重试仍请求最新快照。隐藏期间执行留在宿主，显示时补齐快照和分页聊天。执行请求、运行记录及恢复格式未改变。

## 已归档的本地生命周期接口

新增消息仍使用 `execution.request/result`，宿主解析所有目录与引用，不接受前端传入任意路径。操作 UUID 用于幂等重试，`token` 是上次查询的状态令牌。

| 操作                             | 输入与结果                                                             |
| -------------------------------- | ---------------------------------------------------------------------- |
| `git.artifacts`                  | `taskId` → `artifact`，含文件、排除项、分支、令牌、验收及待完成操作    |
| `git.commit`                     | `taskId, operationId, token, message` → 更新的成果状态                 |
| `git.merge`                      | `taskId, operationId, token, targetBranch` → 合入或冲突状态            |
| `git.merge.check/complete/abort` | `taskId, operationId`，只操作登记的本次合并                            |
| `git.openMerge`                  | 宿主核对登记后打开合并工作目录                                         |
| `git.cleanup`                    | `taskId, operationId, token`，保存成果后清理专用工作树                 |
| `git.saved`                      | 返回独立保存的 `savedArtifacts` 清单，包括失败后仍需检查的保存状态     |
| `git.restore`                    | `snapshotId, operationId, input` → `createdTaskId`；从快照创建新任务   |
| `task.followup`                  | `taskId, operationId, input` → `createdTaskId`；从所选基点创建后续任务 |

`task.delete` 可选 `cleanup: {operationId, token}`；缺省保留原目录。连接新增 `contextWindows: Record<modelId, tokenWindow>`，managed 策略新增可选 `baseBranch`。旧字段省略时保持兼容；存储版本保持 1。派生任务 ID 使用创建操作 UUID，并校验输入哈希，重试不重复创建。

`RunSummary.context` 分角色提供窗口、是否估算、输入预算、请求字节数与摘要次数；`ExecutionActivity.stage` 增加 `compacting`。`RecoveryState.contexts` 保存摘要检查点引用，摘要在独立文件中刷盘保存。`ExecutionSnapshot.artifacts` 和 `gitOperationTaskId` 提供已清理任务及成果操作状态；成果记录使用独立 `dualMind.git.artifacts.v1`。

## 工具结果与前端接入修订

`RunEvent.tool` 与 `RecoveryOperation.outcome` 可选携带 `ToolOutcome`：调用／请求／操作 ID、工具名称、`execution`、`status`、结构化 `fault`、关联 `commandId` 及跳过原因 `causedBy`。`CommandEvidence.toolOperationId` 关联工具父操作，聚合时只计一次；旧记录仍按原字段显示。

命令新增可选 `stdout`、`stderr`、`durationMs`、`termination` 和 `actualExitCode`（未知为 null），旧 `exitCode` 与 `ok` 继续兼容。`ToolBudget` 增加 `calls` 与失败身份计数，`RunSummary.toolPause` 保存暂停原因、预算键、操作及次数。仅明确继续清理纠错观察计数，总调用预算保留。`EvidencePage.summary.blockers` 独立提供验收阻塞数，不从历史错误总数推断。

`RepositoryInfo` 增加只读 `dirty` 和 `branchHeads`；`git.merge` 可选 `expectedTargetHead` 校验预览后的目标变化。成果状态增加结构化 `changedFiles`、待提交说明及恢复操作标识。`context`／`artifacts` 设置路由保留返回位置；新任务由宿主先发布包含任务的快照与导航请求，再通知创建结果。

## 内置工具环境摘要

`ExecutionEnvironmentSummary.bundledTools?` 是可选数组，项包含 `name`（`rg`／`fd`／`jq`）、内置 `version`、`status`（`available`／`unavailable`）及可选 `reason`（`unsupportedPlatform`、`unconfigured`、`missing`、`integrity`、`architecture`、`permission`、`unreadable`）。它描述备用工具，不是 PATH 实际选择结果；旧快照缺失该字段时保持兼容。环境值不持久化，恢复重建当前运行环境，模型工具和命令结果协议保持不变。详见[内置命令](./bundled-tools.md)。

## 本机 Python 身份摘要

`ExecutionEnvironmentSummary.python?` 包含 `complete` 和 `interpreters`。每个候选保留 `path`（调用路径）、`source`（`project`／`virtualenv`／`conda`／`path`）、`label`、`status`（`available`／`unavailable`／`skipped`）。成功时附加 `major`、`version`、`implementation` 和解释器报告的 `executable`；不可用时用 `reason` 记录 `missing`、`permission`、`startFailed`、`timeout`、`outputLimit`、`probeFailed`、`invalidResponse`、`unsupportedVersion` 或 `budget`。`complete: false` 表示发现未完成，不能据此认定未列出的解释器不存在。旧快照没有该字段时兼容读取。

每个探测复用独立的 `environment` 恢复操作类型，不新增模型工具或 Webview 请求。其 `result` 仅含脱敏身份／状态，原始 stdout／stderr 不入日志。内部 `runProcess` 可选输出上限用于将探测限制为 4 KiB；普通命令仍采用共享 2 MiB 上限。发现结果不是第三方包可用性或业务验收证据。详见[本机 Python](./local-python.md)。

聊天和证据分页增加可选 `requests: RequestSummary[]`，按当前页涉及的请求提供 ID、原文、时间、消息状态及关联运行状态；原消息不在当前页时也可得到标题。首次需求来自已脱敏运行元数据，原 JSONL 不改写；仅缺失旧元数据时使用可识别的无原文标题。证据分页包含方案、提交和审查，保留命令／工具输出聚合及历史错误计数。`ChatView` 新增可选 `taskPanel`、`conversationGroups` 和 `evidenceGroups`；保持版本 1，只持久化面板枚举、ID 与布尔折叠偏好，不持久化消息正文。

运行事件和对话消息带可选 `turnId` 与 `turnPhase`，在同一需求下按实际阶段折叠。分页前为旧事件推导稳定分组，展开偏好按任务和面板保存。
