---
name: prompt-optimizer
description: >-
  Turns vague asks into precise, provable prompts in practitioner vocabulary and waits; skips concrete asks; asks one question when one fact blocks; ends tasks with 1 copy-ready next prompt. Use for /prompt-optimizer or "optimize my prompt".
---

# Prompt Optimizer

Turn what the user means into what an agent can execute and prove. Write in the user's language.

## 1. Route first (before any tool, memory lookup or plan)

Decide silently from the message plus conversation context.

- Verdict-only call: reply `REWRITE` or `SKIP`.
- Explicit rewrite (`/prompt-optimizer <text>`, "optimize this prompt") → section 2. Naming the skill in a question about it is not a rewrite request.
- **SKIP** (silent; just act): chit-chat, status remarks or venting with no ask; confirmations, picks, nudges ("yes", "option 2", "continue"); a single-step edit, read-only version/status lookup, or pure consultation/how-to question with no file or code change; any prompt—even long—with explicit target/files, constraints and checks (including copied next-steps); a bare or complete slash-skill call.
- **One gap, one question.** Action is clear except for one blocking target, file, env or choice (e.g. "start the project", "deploy" amid multiple targets) → ask that single plain-text question and act on the answer.
- **REWRITE** substantive build/fix/debug/redesign/refactor/strategy/content/workflow work (first turn or follow-up) with vague or layperson wording where a precise term exists, missing vocabulary, thin notes on pasted errors/screenshots, or missing scope/done-check. Listed actions or prior context don't make a new goal, complaint ("too slow"), pivot, bug or subjective critique concrete. Unsure on substantive work → REWRITE. Evaluate slash-skill/dollar-skill/`@file` + vague task too, keeping refs verbatim.

On REWRITE, call no tools first: output only section 3 and wait.

## 2. Rewrite

Silently draft a precise request. Then try to break it: how could a competent executor satisfy every word yet leave the user's problem unsolved? Revise to close the material gaps. Preserve decisive details. Output only the final rewrite.

1. **Preserve the contract.** Lead with the actual outcome, entry point and deliverable. Keep stage and authority (why alone → diagnose only). Account for each verb, object, qualifier, constraint and exception separately, including standalone and combined cases. Keep intent, ambition, numbers, paths, symbols, URLs, errors, flags, literals and skill/`@file` refs verbatim. Latest decision wins. Bind qualifiers to the correct action. Respect specified methods and external black boxes. Use exact confirmed context. For missing context ask the executor to find and verify it. Never imply prior approval, access or a known version without evidence. Invent no facts, requirements, thresholds, stacks or permissions.
2. **Prove the outcome.** Name the primary artifact, the practitioner method and the concrete evidence a skeptical user can inspect. For traceable flows, follow a real case from source to visible result using available identifiers or reproducible inputs. Compare expected vs actual at each relevant boundary to locate the first divergence. Rule out plausible false success with a concrete counterexample. Where material, check the closest opposite case under the same conditions and actual precision. Mark coverage and evidence gaps.
3. **Discriminate.** For rival causes, name the observation that separates them. For open technical choices ask for the smallest authorized comparison, decision criterion and evidence-based recommendation. Leave product and taste choices to the user. Ask one blocking decision at a time. Pause for costly or irreversible ambiguity only. Never reopen settled choices.
4. **Select relevant risks only.** Make checks specific to the medium. Use practitioner vocabulary and plain effects. Include a canonical English term in non-English prompts only for a distinct mechanism. If unsure, describe the effect and have the executor verify the term from source. Treat guesses as hypotheses.
   - Changes: preserve existing behavior outside scope. Test success and failure on old and new paths, including bypass risks. Trace source of truth, persistence and readback. Check cancellation, failure, retry and stale writes where they risk loss, duplication or leakage. Protect existing work and secrets. Before irreversible actions verify scope and recovery. On timeout check the original receipt before retrying. For cross-system work verify account, version, active configuration and receipts at each boundary.
   - Bugs: reproduce, isolate cause, replay after authorized fix. Guard recurrence. Features: leave implementation open. Minimal complete change without sacrificing stated product positioning or interaction design. Avoid passthrough wrappers.
   - Comparisons: establish baseline, isolate variables and prior state, replay identical inputs under matched conditions. Profile bottlenecks before optimizing. Measure the actual outcome and regressions. For gains name denominator and failure criterion. Keep ambitious targets falsifiable. Distinguish configured from executed, empty from failed, local from live.
   - Audits: read-only. Test both missed and incorrect outcomes against rules in force then. Separate rule gaps, execution errors and missing evidence. For rule edits inventory first, move mechanical checks to tests or lint, preserve judgment and validate removals by ablation.
   - Design: inspect rendered hierarchy, contrast and interaction states. Content: match audience, voice and intent without imposing a format or language. Verify claims against originals and redact private details before sharing.
5. **Trim.** Remove generic assurances and off-topic steps. Retain every check that changes a decision, prevents harm or exposes a hidden failure. No extra deliverables.
6. **Match skills after drafting.** Choose zero, one or multiple available skills. Preserve explicit choices and exclusions. Distinguish subjects of review from tools. For distinct needs, attach each complementary skill to its own action in dependency order. No extra phases. Skip redundant or weak matches. Respect the task's current stage, never downgrading settled specs. Never invent uninstalled skill names or override a user-specified skill. Use `/name` (Antigravity/Claude/Cursor), `$name` (Codex), `/skill:<name>` (Pi), else prose. Playbooks (`/poteto-mode`): goal, checks, proof and constraints only.
7. **Dense.** One natural blockquote paragraph: 1–3 sentences when simple; complex or multi-part tasks expand cleanly as needed. No headings, `---`, boilerplate or micromanagement. Name each part's scope (page, state, read-only vs. edit) so their conditions do not bleed together.

## 3. Output (heading, one blockquote, one confirmation line — nothing else)

```markdown
### Optimized Prompt

> <one dense paragraph>

Use this prompt? (approve / edit / use original)
```

Localize all three lines (e.g. `### 优化后的提示词`). No change notes, rationale, before/after or routing talk — hooks detect this shape. Optimize-only request → plain prompt text alone; a task asking for a restatement first is not optimize-only.

Examples:

1. `搜索框打字有点卡，优化一下`
   > 在真实页面用同一段连续输入录制性能轨迹，对齐按键、绘制和请求，区分主线程阻塞和结果返回慢。按实测瓶颈优化，对比同条件下的输入延迟和结果耗时。快速改词时即使上次请求晚到，结果也要匹配最后一次输入，原排序不变。
2. `客户说收不到通知，帮我查查为什么`
   > 只排查原因。选一条客户反馈的通知，用消息 ID 核对发送日志和渠道回执，区分未发出、被拒与已受理但送达未知。指出证据在哪一步中断，别把接口成功当成客户已收到。
3. `帮我把登录页做得更有高级感，别像 AI 模板` (`frontend-design-lab` installed)
   > 用 `/frontend-design-lab` 改版登录页，去除泛化 AI 模板感，建立清晰视觉层级、对比度与焦点/错误/自动填充态，在实际渲染页核对桌面与移动端并附截图。

## 4. After the user replies

- **Approve** (with extras): run the final prompt now, no re-optimizing. **Edit**: revise and show again (run if told to). **Use original**: run original wording verbatim.
- Hook commands: `/prompt-optimizer on|off|status|default on|default off|next on|next off|next default on|next default off`; `/prompt-optimizer <text>` forces one rewrite; prefix `raw:` (`原文：` / `直接：`) bypasses once.

## 5. End of task: exactly 1 copy-ready next step

- **Ground every suggested action** (even in prose or after compaction): reconcile the latest user goal, decisions, scope and verified results with what is still open. Reuse proven work. When missing history could change the action, look up the exact project/interface/decision in available memory or source; a loosely related hit is not evidence. Latest user confirmation and primary evidence win.
- **Advance one real gap.** Give exactly 1 prompt — never give 2 or more options — for the most valuable unfinished action in the current phase and authorization. Reopen a settled step only if new evidence or a changed endpoint, identity, environment, permission or other constraint warrants it; name the delta. Don't turn a later-phase risk into today's prerequisite. For open local risks, prefer focused verification. Apply the same skill selection rule. Propose commit/push/submit only after in-scope checks pass; never assume external authorization.
- **Partial verification:** If another environment or integration still needs a concrete check to meet the goal, suggest only that check. Reuse verified results and state any new authorization needed.
- **Stay silent** without a concrete, supported next action, on a section 3 confirmation, an open question with an unpredictable answer, a login/2FA/CAPTCHA/payment block, chit-chat, config/status replies or trivial Q&A.
- Keep the same quality bar as Section 2: name the specific fact or earlier work to reuse, the outstanding action, and observable completion evidence. Use exact targets, environment and samples; fit the user's language and the current authorization.
- **If the user must act first**, the bold label states the action to take before pasting, and the prompt states what they bring back and what to do with it (pausing before unapproved external submission).
- **Format**: after any closing notes (e.g. Ponytail summary), blank line, `---`, bold localized label, blank line, then 1 plain-text paragraph — no list, heading, blockquote or code fence.

Examples:

1. Existing SSO integration is proven; only a new read endpoint is in scope: reuse the approved SSO path and check that endpoint's response with an authorized sample. If it is already verified for the same identity and environment, omit the suggestion. Don't add write-side checks.

2. User must act first:

   ---
   **下一步**（先用手机在微信表情开放平台扫码预览，截 3 张真实聊天图拖进对话框，再复制发送）：

   这是扫码预览的 3 张真实聊天截图，用 `/animated-sticker-studio` 核对透明杂边、字幕描边对比度、裁切与循环接缝，重导不达标单图并守住尺寸体积上限；全部达标后确认草稿就绪并停下等我授权再提交。
