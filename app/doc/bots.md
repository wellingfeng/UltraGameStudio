# UGS Bots

参考 [Orca Bots](https://github.com/stablyai/orca) 为 UltraGameStudio 增加的本机 Bot 子系统：每个 Bot 有独立的人设（`SOUL.md`）、长期记忆（`MEMORY.md`）、技能、连接器、自动化和事项列表，并复用 UGS 现有会话与模型/CLI 运行引擎执行。

入口：左侧栏 **Bots**，主面板包含「主页 / 对话 / 连接器 / 自动化 / 记忆 / 设置」。

## 内置模板（24 个）

模板来自 Orca Bots 的 24 个内置 Bot，创建后自动化与连接器默认关闭，可在面板中按需启用。

| 分类 | Bot |
| --- | --- |
| 编程与审查 | PR 审查、Bug 调查、依赖升级、未审查的 Agent 成果、工作区清理、安全检查 |
| 发布与质量 | 发布就绪、发布说明、CI 失败、部署观察 |
| 支持与反馈 | 支持分诊、反馈摘要、Bug 报告受理、GitHub issue 分诊 |
| 规划与文档 | 项目简报、文档维护、规格草稿、积压清理 |
| 值班与运维 | 事故记录、值班交接 |
| 个人助理 | 待回复事项、每日站会记录、邮件摘要、会议准备 |

模板定义位于 `app/src/lib/bots/templates.ts`，包含 `line`、`firstChat`、`watches`、`does`、`reports`、技能、Cron 日程、事件触发器和输出示例。

## 连接器

支持 Orca Bots 文档中的 9 种连接器：

- Telegram
- 飞书 / Lark
- iMessage
- Slack
- Discord
- GitHub
- Linear
- Google
- Webhooks

每个连接器卡片展示「如何提问」、Bot 身份、请求链路与配置项（handle、频道/仓库、Token/密钥等）。连接器配置保存在本机 `localStorage`；云转发类连接器（Slack/Discord/GitHub/Linear/Webhooks）需要平台凭据或中继服务，事件可通过 `triggerBotEvent(source, event, payload)` 或自动化面板中的「立即运行」触发。

## 自动运行

- 定时自动化：使用五段 Cron，本机 `BotRunner` 每 15 秒检查一次，复用 `lib/scheduledTasks` 的 Cron 计算。
- 事件自动化：按 `source + event` 匹配启用 Bot 的启用自动化。
- 运行记录：自动化运行会按全局/Bot 设置生成事项（进行中 → 已关闭 / 需要你），并更新自动化的最近运行时间与错误。

## 对话与记忆

- Bot 对话在独立 UGS 会话（`ses_bot_<botId>_<chatId>`）中运行，不改变当前前台会话；消息通过 `sendPrompt` 走现有模型/CLI 引擎。
- 每次运行把 `SOUL.md`、`MEMORY.md`、技能和连接器作为隐藏上下文（`<ugs-bot-context>`）注入，界面展示时剥离。
- 回复中的 `<<BOT_MEMORY>>...<<BOT_MEMORY_END>>` 会写入 `MEMORY.md` 并从展示内容中移除。
- 「记忆」标签页可直接编辑两个 Markdown 文件并复制导出。

## 主要文件

| 文件 | 作用 |
| --- | --- |
| `app/src/lib/bots/types.ts` | Bot / 连接器 / 自动化 / 事项类型 |
| `app/src/lib/bots/templates.ts` | 24 个内置模板与 SOUL 生成 |
| `app/src/lib/bots/connectors.ts` | 9 种连接器元数据与提示文案 |
| `app/src/lib/bots/store.ts` | 本地存储、CRUD、Markdown 导出 |
| `app/src/lib/bots/prompt.ts` | 隐藏上下文拼接/剥离、记忆协议 |
| `app/src/lib/bots/automations.ts` | Cron 到期/下次运行、事件匹配 |
| `app/src/lib/bots/runner.ts` | Bot 回合/自动化/事件执行 |
| `app/src/components/BotRunner.tsx` | 全局定时调度组件 |
| `app/src/panels/BotsPanel.tsx` | Bots 主面板与模板/设置弹窗 |
| `app/src/panels/BotsPanelTabs.tsx` | 主页/对话/连接器/自动化/记忆/设置标签页 |

## 设置

面板右上角齿轮打开全局 Bots 设置：

- 启用 Bots（关闭后隐藏入口并暂停新消息/自动化）
- 默认将代码工作交给子代理 / 工作区
- 默认跟踪任务与问题（显示在主页）

单个 Bot 可在「设置」中覆盖后两项，并选择运行项目与头像标识。
