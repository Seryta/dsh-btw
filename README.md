# DSH `/btw` 旁支问答

主任务继续运行时，基于当前会话记录回答一个临时问题。长任务里还会读取主 agent 的 compaction checkpoint、assistant reasoning 摘要、最近步骤轨迹和当前工具状态，用来回答“之前试过哪些方向、为什么换、现在在做什么、遇到什么问题”。固定使用中文；回答需要事实时可以用工具（与主会话同一 agent scope 的可见工具，步数上限 `maxToolSteps`，工具结果只进这次旁支调用）。问答只写 `plugin:dsh-btw/*` 日志，不加入主模型消息历史。参考 [Pi `/btw` 扩展](https://github.com/Seryta/pi-agents-anywhere/blob/main/examples/extensions/btw.ts)。

`lib/index.js` 是宿主插件，`lib/client.js` 是 DSH 浏览器模块。两者均为 JavaScript，无需转译。本仓库只保存独立的 `dsh-btw` 插件；AA 集成（`dsh-bridge-next` 的命令桥接与时间线投影）及其固定补丁维护在 [`Seryta/pi-agents-anywhere`](https://github.com/Seryta/pi-agents-anywhere)。

## 用法

| 输入或操作 | 行为 |
| --- | --- |
| `/btw 问题` | 后台回答；命令立即确认，主任务继续 |
| 无参数 `/btw` | 重开最近一次已完成的问答；原生输入框可按空格后提交 |
| 原生浮条 `‹` / `›` | 翻看本会话的旁支问答 |
| 原生浮条 `×` | 关闭浮条；新问题会重新打开 |

DSH 原生 Web 界面在输入框上方显示浮条，AA 中则显示独立时间线条目。当前配套组合为 Connector `2.1.0+shared.4`、Bridge `2.1.0-shared.2`；宿主 SDK 支持 DSH `0.2.1-rc.2`–`0.2.x` 与 `0.3.0-alpha.1`–`<0.4.0`（`package.json` 的 peerDependencies）。仅安装本插件不会给旧版 AA Bridge 增加命令支持。

## 侧边节点轨旁支标记

官方 `@deepseek-ai/dsh-client-ui-chat` 的侧边轮次导航（TurnNavigator）保持原样，本插件**不隐藏、不替换、不修改它的 DOM、样式与交互**，只在 `shell.overlay` 叠加一层只含旁支标记的浮层：

- 每个 `/btw` 旁支按其会话日志 `anchorSeq` 锚定到「最后一个 `seq <= anchorSeq` 的 turn」；
- 每个有旁支的 turn 在官方 mark 右端留白里显示一个青色小圆点（与 tick 末端相接）；同一 turn 有多个旁支时也只有一个圆点（不显示数字角标）；
- 只有一条时点击圆点直接打开对应旁支；有多条时点击先弹出该 turn 的旁支列表（按最新在前），再点列表里的一条直接打开；高亮跟随浮条当前选中的旁支（`‹` / `›` 翻页也同步）；hover / focus 显示预览（多条标出 ×N 与最新一条提问）；
- 仅在当前会话的官方轨存在且可见时显示（官方轨要求至少 2 个 turn；容器过窄被官方 CSS 收起时同样不显示），锚定 turn 的 mark 不在官方轨虚拟窗口内时也不显示；
- 旁支条目来自 host 端点读取的整段会话日志（分页窗口外的旧旁支也会显示圆点并可点击查看答案）；host 端点不可用时退回已加载 chat 会话快照；官方 DOM 结构若变化，标记会自动不显示，浮条本身照常可用。

## 构建、验证与安装

从仓库根执行：

```bash
docker/build-dsh-btw.sh
```

本地快速跑：`node --test test/` —— `client-*.test.mjs` 是零依赖的浏览器半部测试（自己桩掉 react 与模块表，直接跑，覆盖浮条状态机、跨插件契约与官方侧边节点轨旁的旁支标记）；`host.test.mjs` 需要 `@deepseek-ai/dsh-session` 等依赖，只在装好依赖的目录里跑得起来。

所有依赖安装、测试和打包都在 Docker 内执行。输出到 `dist/dsh-btw/`：插件 tgz、源码与打包后两份 TAP 结果、带 SHA256 的 `verification.json`。容器固定 Session / LLM SDK 版本，验证非阻塞、中文提示约束、无 tools 服务时退回纯问答 / 有工具时工具循环与结果回灌、模型历史隔离、失败落盘、重开、转录预算，以及 checkpoint / reasoning / 失败轨迹 / live 状态进入旁支上下文；另检查浏览器模块语法。它不调用真实模型，也不验证浏览器渲染。

停止目标 DSH 实例后，使用其官方插件管理器安装 tgz，然后启动实例：

```bash
dsh plugin --profile web add --ignore-scripts --save-exact \
  "$PWD/dist/dsh-btw/dsh-btw-0.2.3.tgz"
```

包自带 `cordis.patch.yml`；管理器将其登记到目标 Profile 的依赖和 bundle 列表，重启后仍会加载。插件管理器运行环境需要能找到 `pnpm`；独立 systemd 安装任务应显式提供正确 PATH。运行时注入只用于开发，不能代替持久安装。

若目标 Profile 以 `link:` 方式安装本地目录（如 `"dsh-btw": "link:<安装目录>"`），不要执行 `plugin add`（会改变依赖形态并要求重启）：按本包 `files` 清单同步 `lib/`、`cordis.patch.yml`、`dsh.plugin.json`、`README.md`、`LICENSE` 到链接目标，再通过插件管理器重新应用或触发 Profile 重算热重载。宿主代码变更需经过 HMR/reconcile 生效，Client 半部变更需刷新页面；如果实际服务入口不是 PATH 上的 `dsh`（例如 systemd 指定了 `DSH_BIN`），用对应的 DSH 入口执行 `plugin` 命令。

宿主必须与插件共享同一套 DSH SDK。0.2.x 的 `dsh-session` 同时提供 Session 与 `appendPluginRecord`/`pluginRecordOf`；0.3 把三者一起移到了 `dsh-session-store`。插件按 session-store → session 的顺序动态选择 helper，声明了四个 peer，但不会替宿主安装/链接它们：链接安装（`link:`）必须让插件解析到的 `@deepseek-ai/dsh-*` 与宿主是同一份，否则 helper 的 `instanceof Session` 检查会以 `Receiver must be an instance of class Session` 拒绝写入。不要将测试容器的 `node_modules` 打入安装包；两份 SDK 即使版本相同也可能因类私有身份不同而拒绝写入记录。通过 DSH 官方加载器运行，并在安装后验证真实命令，不能只凭 tgz 生成成功认定安装可用。

当前包为私有分发包，不发布到 npm。修改本插件后重新构建并安装新包，再重启目标 DSH。开发机器原有的本地插件安装不会随着仓库提交自动改变。

## 事件契约与 AA

| 事件 | 数据 |
| --- | --- |
| `plugin:dsh-btw/start` | `btwId, question, provider, model, startedAt` |
| `plugin:dsh-btw/end` | `btwId, question, answer 或 error, provider, model, elapsedMs, usage?` |
| `plugin:dsh-btw/reopen` | 自包含问答与 `reopenedFrom`，使用新的 `btwId` |

AA Bridge 仅在原生 registry 注册了 `btw` 时暴露命令。start/end 更新同一时间线条目；旁支不属于主 turn，主回合结束不能关闭仍在回答的旁支。Bridge 投影 v4、Connector 支持列表和 `contracts/dsh-bridge/1.0` 的同步批次及检查点 Schema 必须一起更新。

原生 client 使用公开的 Conversation Definition 和 `conversation.input.dock` 插槽；回答以纯文本展示。模型输出不作为 HTML 执行。命令生命周期记录仍会落盘，问题保存在插件记录中。

## 配置

在目标 Profile 的 `dsh-btw` patch entry 的 `config` 中设置：

| 参数 | 默认值 | 含义 |
| --- | --- | --- |
| `maxOutputTokens` | 16384 | 输出 token 上限，含 reasoning；撞上限但有正文时交截断回复 |
| `reasoningEffort` | `inherit` | 默认继承会话请求头的档位（主会话 `max` 就发 `max`）；也可显式写 `off`/`low`/`medium`/`high`/`xhigh`/`max` 覆盖 |
| `idleTimeoutMs` | 120000 | 连续这么久没有流式进展（无 chunk）才中止；每个 chunk 重置，工具执行不计入 |
| `timeoutMs` | 600000 | 整次旁支调用的总时长兜底上限（上下文 + 多轮模型 + 工具） |
| `maxConcurrent` | 3 | 本插件实例的并发旁支数 |
| `maxToolSteps` | 6 | 工具循环步数上限（0 步 = 纯问答） |
| `maxTranscriptMessages` | 30 | 最近消息数 |
| `maxTranscriptChars` | 16000 | 转录字符预算 |
| `maxToolResultChars` | 800 | 转录里单条工具结果字符上限 |
| `maxToolCallChars` | 300 | 转录里单条工具参数字符上限 |
| `maxCheckpointChars` | 6000 | compaction checkpoint 字符上限 |
| `maxTaskContextChars` | 14000 | checkpoint + 轨迹 + 当前状态总预算 |
| `maxTrajectoryChars` | 7000 | 步骤轨迹字符上限 |
| `maxTrajectorySteps` | 20 | 轨迹里保留的最近步骤数 |
| `maxIntentChars` | 500 | 每步 reasoning/text 意图摘要上限 |
| `maxActionArgChars` | 240 | 每个工具动作参数摘要上限 |
| `maxOutcomeChars` | 600 | 每个工具结果/错误摘要上限 |
| `maxCurrentReasoningChars` | 2000 | live reasoning 尾部预算 |
| `includeReasoning` | true | 是否把 assistant reasoning 摘要放入旁支上下文 |

升级迁移：旧版只有 `timeoutMs`（默认 120000，含义是整次超时）。升级后若 Profile 仍显式保留 `timeoutMs: 120000`，它现在只是总时长兜底，活跃流超过 120 秒仍会中止；请删除旧的 `timeoutMs` 覆盖以使用新默认 600000，或同时配置更大的 `timeoutMs`。新增的 `idleTimeoutMs` 默认 120000；如确需保留旧的 120 秒总上限，可保留 `timeoutMs: 120000` 并把 `idleTimeoutMs` 设为不小于它。

路由优先取最近一次 `request/header`，然后取 agent options 和全局默认模型。选择模型后尚未发过主消息时，最近请求头可能仍是旧路由。

reasoning effort 默认 `inherit`：与会话请求头同档，主会话 `max` 旁支就发 `max`，插件不为了「快」偷偷降档。`maxOutputTokens` 是**含 reasoning** 的总预算，所以它与档位必须配套：旧版固定 1500 + 继承 `max`，推理先把预算吃光、正文 0 字，整轮结果被丢成一句「达到 maxOutputTokens 上限」（实测 deepseek-flash 跑 42 s 就是这个结局）。现在上限提到 16384；effort=max + 14 k 上下文实测一次回答实际输出 1.4 k–2.1 k token，余量充足且正常回答仍然很短。

失败处理：

- 超时：分两种，`旁支回答超时（无进展 N 秒）` 是流空闲看门狗触发，`旁支回答超时（总时长 N 秒）` 是整次调用撞到总时长兜底（配置小于 1000ms 时文案用毫秒）；半截回答不落盘，活跃生成的 reasoning 不会因为总耗时超过 120 秒被当成超时；先触发的看门狗决定超时原因，总时长兜底触发时也会中止正在执行的工具；
- 撞上限但已有正文：正文照常落盘，回答尾部标注 `maxOutputTokens=<N> 上限，回答已截断`，记录里带 `truncated: true`；
- 撞上限且正文为空（推理吃光预算）：**不换档、不重试**，记错误并在错误里带上限值和当次 `usage`，提示调大 `maxOutputTokens`；
- provider 不认这个档位（`UNSUPPORTED_REASONING_EFFORT`）：摘掉 effort 走 provider 默认重试一次——把调用修好，而不是替用户降档。

调用绕过 agent loop，旁支用量不进入主会话账本。

安装后的真实验收：主任务运行时提交英文侧问题，确认中文回答先于主任务完成；检查 AA 条目唯一、主任务继续、无参数重开成功，并核对主模型派生历史没有新增旁支问答。浏览器浮条还需验证刷新恢复、翻页和关闭。这些运行验收与容器单测是不同检查。
