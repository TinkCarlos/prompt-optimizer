# prompt-optimizer

[English](./README.md)

一个在 AI 助手动手之前，把含糊的请求改写成一段精炼、信息密度高的提问的 Skill。改写**沿用你输入的语言**，并且知道**什么时候不该改写**。

- **保真。** 不改变你的意图、范围、数字和约束；缺失的信息只会标出，不会替你编。
- **有选择。** 情绪发泄、“同意”、“你自己决定”、单步微调、只读版本/状态查验、纯咨询类问答，以及目标/约束/验收本来就清晰的长指令，都会静默跳过；只缺单一阻塞目标、文件或选择时直接用纯文本反问这 **1 题**（`One gap, one question`）；只有实质性且表述含糊的任务才触发改写。
- **按需改写。** 保留你的原意、限制和决定。简短澄清约 30–80 字，常规开发或设计约 80–150 字，复杂任务约 150–300 字。篇幅可灵活调整，不为凑字数扩写，也不截断明确要求。
- **每轮一条建议。** 开启 `next` 后，每轮对话收尾都给一条可直接发送的提示词。普通问答、闲聊和已解决的问题也适用。
- **任何语言。** 改写结果、确认语和下一步建议都跟随你使用的语言。
- **多助手通用。** Skill 本身可用于 Claude Code、Codex、Pi、Cursor、Grok、Antigravity；可选的 Hook 或 Extension 能让它在 Antigravity、Claude Code、Codex 和 Pi 里自动触发。

## 效果

你随手写一句，助手先静默判断改写是否有帮助；有帮助才给出一条更清晰的提问并等你确认：

```text
你：   帮我做个PPT介绍新产品

助手： ### 优化后的提示词
       > 帮我做一份新产品介绍 PPT。根据实际产品资料，让看完的人能说清产品解决什么问题、
       > 在什么场景下有用。用资料里能核实的例子说明，缺少依据的效果别写成承诺。
       按这句提问吗？（同意 / 修改 / 按原话）

你：   同意          -> 助手按优化后的提问执行
```

改写借鉴了公开的提问经验（例如 Anthropic 的 Felix Rieseberg 的分享），先说清你要解决的问题，再补上容易被忽略、又能判断结果好坏的细节。比如“搜索框打字卡”要分清文字显示慢还是结果返回慢。你说“停下打字再搜”，才有依据写成“输入防抖”。专业词用来消除歧义，数量按需决定。

你要求“快 100 倍”，改写就保留目标，并说明怎样在相同条件下比较。参考材料里举的“快 100 倍”不会自动变成你的要求。你要“先看 3 个开头，选后再融合”，改写也会保留选择权和先后顺序。

先写清任务，再按实际需要匹配当前可用的 Skill。普通操作可以不指定，有明确帮助时可选一个，涉及互补工作时可在同一段中说明各自负责哪一步。保留你指定或排除的技能。提及某个技能作为审查对象，不代表要调用它。收尾仍最多给一条建议。

### 哪些会被跳过

| 你输入 | 结果 |
| --- | --- |
| `同意`、`选方案2`、`继续`、`你自己决定`、`修复` | 跳过改写，助手直接继续 |
| `烦死了又崩了` | 跳过，正常回复 |
| `把按钮改成蓝色` | 跳过，本身就是清晰的单步操作 |
| `把总结精简成 3 条要点`（明确的后续微调） | 跳过 |
| `开头几个模块太普通了，改酷一点`（主观/含糊的后续修改） | 改写，并等你确认 |
| 含糊的多步任务，或只贴了报错没有说明 | 改写，并等你确认 |
| `检查 antigravity、codex 和 pi 是否装了最新版`（只读查验 / 纯咨询） | 静默跳过，直接查答 |
| `帮我启动项目` 或 `部署上线`（多目标下仅缺具体对象） | 直接纯文本单问 1 题确认（`One gap, one question`） |

### 回复末尾的下一步提示词建议

只读审查范围明确时直接报告发现。涉及多种技术含义的症状或范围未定的审查仍先澄清。明确要求只给改写正文时，不附确认问题或建议。每轮收尾都根据当前目标和实际结果选一个动作。收尾格式依次为空行、分隔线 `---`、加粗的“下一步建议”标签、空行和一段可复制的指令。识别已有建议时允许空行和换行差异，普通报告小节和空建议不算。需要用户先操作时，标签写清前提，正文写明要带回的输入和判定依据。

优先处理仍影响目标的问题，再考虑下一阶段。例如设置页重新分组后，用户仍觉得保存卡顿，可以建议量一下从点击到界面反馈、再到保存成功各花了多久。证据不足时，先找能区分原因的线索。目标已达成时，给一个具体用法、例子或值得再关注的条件。闲聊时自然接续当前话题。建议也要保留原有授权范围，不能默认你已同意提交或发布。

简单衔接通常用 10～30 字，常规任务 30～80 字，复杂任务 80～150 字。优先选择省时、风险低的动作，缺少新证据时避免重复验证。建议只是草稿，不能代替授权。

开启自动模式后，每条真实输入都交给当前 AI 结合上下文判断，包括短回复、带任务的 /plan、/goal 和其他技能调用。已确认的改写按确认流程继续。控制事件、机器通知、明确旁路和关闭状态保留原行为。保存开关失败时会报告失败，恢复写入后可用 `/prompt-optimizer status` 查看生效状态。

建议直接写进最终回复，预测时不另查记忆或调用工具。主回复漏写时，Codex、Claude Code 和 Antigravity 的 `Stop` 以及 Pi 的 `agent_before_settle` 每轮最多请求一次补写，可能多消耗一次模型调用。Antigravity 等到 `fullyIdle`，Pi 等待排队消息和续跑完成。如果其他 Hook 还在处理任务，完成后按最新结果判断，避免重复。

在长工具链或同一会话多次上下文压缩场景下，Hook 会自动保活该提醒且绝不重复触发改写：Antigravity 会在每次 `CHECKPOINT` 压缩后以及长轮次每 16 步（`PROMPT_OPTIMIZER_NEXT_REFRESH_STEPS`）补发一次 `[PROMPT-OPTIMIZER NEXT-STEP]`；Claude Code 通过 `SessionStart`（`matcher: "compact"`）在压缩后立即恢复；各宿主 Hook 在压缩边界自动清理陈旧的待确认状态，并支持最多 64 MB 分块倒扫长会话日志。

等待用户确认改写、做选择或完成必要授权时，这一轮尚未结束。已有建议时不重复。关闭 `next`、明确要求省略或指定只能输出特定内容时，遵循用户要求。直接粘贴已明确的下一步提示词时，按原意执行。

### 怎么判断改写和收尾是否有用

改写时核对目标、约束、可验证的原始证据与反例。收尾时检查建议是否只有一条、能否直接使用、是否符合实际进展。例如，用户问 `resolveModes` 定义在哪个文件，答完后可以建议“用一个例子说明会话设置怎样覆盖默认值”。

用 `scripts/eval-quality.py` 复算本地脱敏评测包。包内需要 `cases.json`、含该文件 SHA-256 的 `locked.sha256`、基线和候选版本的 R/F 规则文件，以及与输入匹配的生成结果和两轮换序盲评回执。R 评改写，F 默认要求每轮收尾有一条有效建议，保留明确关闭、严格输出、待确认和已有建议等例外。缺少生成缓存时，`generate` 会用 Codex CLI 将脱敏题面和指令发送给模型并保存生成结果。`judge` 需要已有生成结果，缺少评审缓存时会把完整题面和两份候选一起交给模型，再保存评审结果。`report` 只使用已有缓存。新 F 生成及盲评缓存使用 `<split>-settled-F` 前缀，R 缓存不变。`judge` 和 `report` 都会写入或覆盖 `<split>-settled-<version>-scores.json`。复算旧评测时，在各命令末尾加 `--legacy`，沿用旧 F 规则、缓存及 `<split>-<version>-scores.json`。两种口径分别比较。请勿提交私有评测包。路由、确认、真实宿主和重复回调需要单独验证。

```bash
python3 scripts/eval-quality.py "$KIT" test v2 report
```

### 历史评测（不同版本与样本）

已完成覆盖 `108` 个独立 Antigravity 历史会话（`2026-11-15` 至 `2026-12-09`）的只读 **108 组离线回放盲测基准**。将 `SKILL.md` 体积精简 **50.4%**（`23.1 KB` → `11.4 KB`）后，精简版相对历史实录改写取得 **69.6% 胜率**（`48 胜 / 0 平 / 21 负`，`N = 69`），相对同模型 `23.1 KB` 基线取得 **61.8% 决胜胜率**（`55 胜 / 2 平 / 34 负`，`N = 91`）；微调后在 **28 组同口径回归对照集**中修复了 `8/10` 路由偏差、翻盘了 `7/12`（`58.3%`）原基线落败样本，且 `4/4` 守门样本全胜、格式合规率 `100%`。

边界说明：离线纯文本回放不包含历史原图二进制（导致历史带图故障问答在原文锚点上占优），线上实际效果仍受具体任务与模型影响；改写本身刻意保持精炼，不满意随时回复 `按原话` 或以 `raw:` / `原文：` / `直接：` 开头跳过即可。

三个适配器共用 hooks/prompt-optimizer-policy.cjs。升级时先把它复制到对应脚本旁，再更新脚本和结束事件配置。短消息也会收到精简的判断指令。只有需要补充的收尾会请求模型再回复。

## 安装

### 1. Skill（所有助手）

```bash
git clone https://github.com/TinkCarlos/prompt-optimizer.git
cd prompt-optimizer
for d in ~/.claude/skills ~/.codex/skills ~/.cursor/skills ~/.grok/skills \
         ~/.gemini/config/skills ~/.agents/skills; do
  [ -d "$d" ] && mkdir -p "$d/prompt-optimizer" && cp SKILL.md "$d/prompt-optimizer/"
done
```

按你实际使用的助手调整目录列表；Pi 也会自动扫描 `~/.agents/skills/prompt-optimizer/SKILL.md`，或使用下文 `pi install` 一次装好 Skill 与自动扩展。装好后可以在任一助手里手动调用，例如 `/prompt-optimizer 帮我做个PPT介绍新产品`（Pi 里原生 Skill 语法是 `/skill:prompt-optimizer ...`），或者说“帮我优化这段提问：……”。

### 2. 自动分流（可选 Hook / Extension）

Hook 或 Extension 在每条消息之前运行，提示助手应用这个 Skill。需要 Node.js 18+。

| 助手 | 自动触发 | 说明 |
| --- | --- | --- |
| Antigravity | 支持 | `hooks/prompt-optimizer-agy.js`（`next` 默认 `on`） |
| Claude Code | 支持 | `hooks/prompt-optimizer-hook.js claude`（`next` 默认 `on`） |
| Codex | 支持 | `hooks/prompt-optimizer-hook.js codex`（`next` 默认 `on`；如想避免与 Codex 原生输入框建议重复，可执行 `/prompt-optimizer next default off`；需要你信任新 Hook） |
| Pi | 支持 | `pi install git:github.com/TinkCarlos/prompt-optimizer` 或 `hooks/prompt-optimizer-pi.js`（`next` 默认 `on`） |
| Cursor | 全局规则 | 把 hooks/always-on.md 的正文放在始终启用的用户规则中 |
| Grok | 全局规则 | 将 hooks/always-on.md 合并到 ~/.grok/AGENTS.md |
| OpenCode | 全局规则 | 在 instructions 中引用 hooks/always-on.md |

其他能载入全局指令的工具也可以用这份规则。按安装位置调整技能路径。仅靠规则时，模型只能在最后可见的回复中判断收尾，无法确认此后新启动的钩子。

**Antigravity**

```bash
mkdir -p ~/.gemini/config/hooks
cp hooks/prompt-optimizer-agy.js hooks/prompt-optimizer-policy.cjs ~/.gemini/config/hooks/
```

把下面这段合并进 `~/.gemini/config/hooks.json`（保留已有条目，参考 `hooks/hooks.json.example`；在 macOS GUI 应用中启动时，如默认 PATH 不含 `node` 或不展开 `~`，请把 `node` 和 `~` 替换为绝对路径，例如 `/opt/homebrew/bin/node` 和 `/Users/<你的用户名>`）：

```json
"prompt-optimizer": {
  "PreInvocation": [
    { "type": "command", "command": "/opt/homebrew/bin/node /Users/<你的用户名>/.gemini/config/hooks/prompt-optimizer-agy.js prompt", "timeout": 5 }
  ],
  "Stop": [
    { "type": "command", "command": "/opt/homebrew/bin/node /Users/<你的用户名>/.gemini/config/hooks/prompt-optimizer-agy.js stop", "timeout": 5 }
  ]
}
```

**Claude Code**

```bash
mkdir -p ~/.agents/hooks
cp hooks/prompt-optimizer-hook.js hooks/prompt-optimizer-policy.cjs ~/.agents/hooks/
```

把 `hooks/claude-settings.example.json` 合并进 `~/.claude/settings.json`（同时注册 Stop、`UserPromptSubmit` 与 `SessionStart` `matcher: "compact"`，保证上下文压缩后继续给出下一步提示词）。Claude Code 可能会要求你确认新 Hook，可打开 `/hooks` 查看。

**Codex**

```bash
mkdir -p ~/.agents/hooks
cp hooks/prompt-optimizer-hook.js hooks/prompt-optimizer-policy.cjs ~/.agents/hooks/
```

把 `hooks/codex-hooks.example.json` 合并进 `~/.codex/hooks.json`，并确认已开启 Hook（`~/.codex/config.toml` 的 `[features]` 下有 `hooks = true`）。**Codex 在你信任之前不会运行新 Hook**：在 Codex 里打开 `/hooks`，批准 `prompt-optimizer-hook.js`，然后新开一个会话。

已安装的 Codex 环境可追加示例中的 `Stop` 条目，再用 `/hooks` 审核启用收尾检查。

**Pi**

作为 Pi 包一键安装（同时安装 Skill 与自动扩展）：

```bash
pi install git:github.com/TinkCarlos/prompt-optimizer
```

如果你已经把 `SKILL.md` 复制到了 `~/.agents/skills/prompt-optimizer/` 或 `~/.pi/agent/skills/prompt-optimizer/`，复制扩展和共享策略文件，避免重名 Skill 警告：

```bash
mkdir -p ~/.pi/agent/extensions
cp hooks/prompt-optimizer-policy.cjs ~/.pi/agent/extensions/
cp hooks/prompt-optimizer-pi.js ~/.pi/agent/extensions/prompt-optimizer.js
```

在运行中的 Pi 会话输入 `/reload`，或新开会话即可生效。

怎样确认已生效：发一句含糊的任务，比如 `帮我做个PPT介绍新产品`。Hook 第一次运行时会创建 `~/.agents/hooks-state/prompt-optimizer/`（Antigravity 是 `~/.gemini/config/hooks/state/prompt-optimizer/`；Pi 的会话开关记在当前会话树中，`default-mode.txt` 记在 `~/.agents/hooks-state/prompt-optimizer/`）。注意：像“审查某某功能有没有问题”这种本来就清晰的请求，Hook/扩展虽然在运行，模型也会静默跳过，所以不要用它来验证。

## 控制命令

- `/prompt-optimizer on | off | status`：开关当前会话的自动模式（`off` 会同时关闭改写和下一步建议）并查看当前状态。
- `/prompt-optimizer default on | off`：新会话的改写默认值（默认 `on`）。
- `/prompt-optimizer next on | off`：单独开关当前会话的回复后下一步建议（即使在 `/prompt-optimizer off` 后执行 `/prompt-optimizer next on`，也可只保留下一步建议）。
- `/prompt-optimizer next default on | off`：新会话的下一步建议默认值（Antigravity、Claude Code、Codex、Pi 均默认 `on`）。
- `/prompt-optimizer <内容>`：即使自动模式关闭，也强制改写一次。
- 消息开头加 `原文：`、`直接：` 或 `raw:`，本次跳过改写。

## 语言支持

模型按用户语言判断和输出。确认轮通过标题、引用段和确认语识别。

## 配置

| 变量 | 含义 |
| --- | --- |
| `PROMPT_OPTIMIZER_SKILL_PATH` | Hook 告诉助手去读的 `SKILL.md` 路径 |
| `PROMPT_OPTIMIZER_STATE_DIR` | Claude Code 和 Codex Hook 的状态目录 |
| `AGY_HOOK_STATE_DIR` | Antigravity Hook 的状态目录 |
| `PROMPT_OPTIMIZER_NEXT_REFRESH_STEPS` | Antigravity 长轮次刷新 `[PROMPT-OPTIMIZER NEXT-STEP]` 的步距阈值（默认 `16`） |

## 测试

```bash
npm test                                  # 全部 4 套 Hook 与 Extension 测试
node tests/test-hook.js                   # Antigravity Hook
node tests/test-cross-host-hook.js        # Claude Code 和 Codex Hook
node --test tests/test-codex-stop-hook.js # Codex Stop 守卫
node tests/test-pi-extension.js           # Pi Extension
```

`SKILL.md` 的行为级回归评测样例见 `tests/eval-cases.json`。

## 局限

- 是否改写是模型的判断，不是保证。
- 没有 Hook 时，Skill 只在你主动要求时才运行。
- Hook 看不到助手最终答案的质量，只负责分流和跟踪确认轮次。
