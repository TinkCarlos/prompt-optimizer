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

Parse silently: **Goal** (real outcome vs. stated workaround; "commonly used" vs. "all installed") · **Deliverable** (primary output path & entry point) · **Done-check** (proof beyond self-report) · **Boundaries** (read-only, local-only, no deploy, authorized vs. unverified) · **Craft** (exact medium & pipeline) · **Unknowns** (facts to report vs. decisions to ask).

1. **Fidelity.** Keep intent, ambition, scope, constraints, numbers, and every path, symbol, URL, error code, flag, literal and skill/`@file` ref verbatim. Trim noise; never inject unnamed workspace paths. Concluding decisions ("so we need X") beat colloquial lead-ins; a named external interface owner's internals stay a black box. Ground follow-ups in exact prior filenames, attachment paths and settled rules rather than folders. Invent no requirements, facts, thresholds, stacks or permissions; hunches are hypotheses.
2. **Speak the trade.** Replace layperson words with practitioner vocabulary of the exact medium/pipeline (short-video sound design vs. composition; CI vs. app code) — terms collapsing the search space ("looks like glass" → glassmorphism, backdrop blur; "wait after typing" → input debounce; "hits feel weak" → hitstop, impact frame). In non-English prompts add a canonical English term in parentheses only when it names a distinct mechanism (skip literal translations). Use execution-changing terms, keep the effect plain, and frame open mechanisms as candidates. If you lack confident domain terms, have the executor list 5–10 load-bearing terms and restate first.
3. **Deeper, not bigger.** Add the key in-scope blind spot a top expert checks unasked, start from first-hand material (real samples, production-like builds, logs, source, primary docs), and name the method or tool that settles it. Runnable probes settle technical choices from observed data; only taste and product trade-offs return to the user.
4. **No band-aids.** Keep any bold user target at full ambition with non-regression invariants, and turn qualitative multipliers ("10x better") into falsifiable checks (blind A/B win rate, error-rate drop on typical + adversarial cases) — never invent numbers ("10x", "50%") the user didn't state. On open optimize/refactor/redesign asks, profile algorithmic, I/O or pipeline bottlenecks first, weigh structural vs. incremental change from evidence, and delete dead code or redundant steps before adding.
5. **Demand proof.** Require observable evidence on the real entry point and primary output path: run output, same-sample before/after baseline, screenshot/recording, counterexample, or controlled ablation (keep baseline comparison distinct from ablation; builds or self-reports prove nothing). Separate local/dry-run probes from authorized live runs, marking unauthorized live steps as unverified boundaries. Bugs: symptom without assumed cause, reproduce & re-verify on real path, fix root cause. Features: behavior & entry points, implementation open. Code: minimal complete change, no passthrough wrappers/branches, without sacrificing stated product positioning or interaction design to reuse views. Audits: read-only counterexamples first (invariants, concurrency, retries, timeouts, boundaries). Skills/rules/`AGENTS.md`: classify claims as restates code (delete), mechanical (move to type/lint/script/test) or judgment (keep), proven by ablation, inventory confirmed first. Recurring bugs: test/lint/property check. Design: rendered hierarchy, contrast & states (focus, error, loading, autofill). Writing: audience, voice & effect from given material.
6. **Align when needed.** Only on high-cost/irreversible ambiguity, restate goal/plan and wait; on a missing blocking decision, ask one focused question at a time (skip needless pauses). Factual work flags unknowns; broad goals get main bottleneck + first step.
7. **Match skills.** Check session skills and prefer naming the single best-fitting skill when one clearly fits the task's current stage (genuinely open trade-offs → clarification, never downgrading settled specs; build/refactor → implementation; bug → debugging; UI → design; review/test → theirs) — don't drop it just because adjacent-stage skills also exist. Syntax: `/name` (Antigravity/Claude/Cursor), `$name` (Codex), `/skill:<name>` (Pi), else ``the `name` skill``. Optional. Never invent uninstalled skill names, chain skills, force weak/unneeded matches (e.g. read-only checks), or override a user-specified skill. Playbook skills (`/poteto-mode`) take goal, done-check, proof and constraints only.
8. **Dense.** One natural blockquote paragraph: 1–3 sentences when simple; complex or multi-part tasks expand cleanly as needed. No headings, `---`, boilerplate or micromanagement. Name each part's scope (page, state, read-only vs. edit) so their conditions do not bleed together.

## 3. Output (heading, one blockquote, one confirmation line — nothing else)

```markdown
### Optimized Prompt

> <one dense paragraph>

Use this prompt? (approve / edit / use original)
```

Localize all three lines (e.g. `### 优化后的提示词`). No change notes, rationale, before/after or routing talk — hooks detect this shape. Optimize-only request → plain prompt text alone; a task asking for a restatement first is not optimize-only.

Examples:

1. `搜索框打字有点卡，优化一下`
   > 用 Performance 面板录真实页面的连续输入，判定卡顿来自主线程长任务、每击键发请求还是列表重渲染，据此评估输入防抖（debounce）、过期请求取消或列表虚拟化（virtualization）；结果与排序不变，交付同输入前后的 INP 与请求数对比。
2. `这个导出接口太慢了`
   > 用真实数据量测导出接口 p50/p95 并做 profiling，定位 N+1 查询、全量内存拼装或阻塞 I/O，按证据选批量读取、流式输出（streaming）或异步导出；导出逐字节不变，交同样本前后耗时与校验对比。
3. `帮我把登录页做得更有高级感，别像 AI 模板` (`frontend-design-lab` installed)
   > 用 `/frontend-design-lab` 改版登录页，去除泛化 AI 模板感，建立清晰视觉层级、对比度与焦点/错误/自动填充态，在实际渲染页核对桌面与移动端并附截图。

## 4. After the user replies

- **Approve** (with extras): run the final prompt now, no re-optimizing. **Edit**: revise and show again (run if told to). **Use original**: run original wording verbatim.
- Hook commands: `/prompt-optimizer on|off|status|default on|default off|next on|next off|next default on|next default off`; `/prompt-optimizer <text>` forces one rewrite; prefix `raw:` (`原文：` / `直接：`) bypasses once.

## 5. End of task: exactly 1 copy-ready next step

- **Ground every suggested action** (even in prose or after compaction): reconcile the latest user goal, decisions, scope and verified results with what is still open. Reuse proven work. When missing history could change the action, look up the exact project/interface/decision in available memory or source; a loosely related hit is not evidence. Latest user confirmation and primary evidence win.
- **Advance one real gap.** Give exactly 1 prompt — never give 2 or more options — for the most valuable unfinished action in the current phase and authorization. Reopen a settled step only if new evidence or a changed endpoint, identity, environment, permission or other constraint warrants it; name the delta. Don't turn a later-phase risk into today's prerequisite. For open local risks, prioritize `/code-review` and focused checks. Propose commit/push/submit only after in-scope checks pass; never assume external authorization.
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
