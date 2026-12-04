---
name: prompt-optimizer
description: >-
  Any-language prompt router and rewriter. Silently decide REWRITE or SKIP from context (skipping venting, confirmations, clear single-step edits and concrete messages). On REWRITE, translate layperson wording into accurate domain terms as one short, high-signal prompt preserving intent, scope, constraints and exact identifiers 100% (preferring to name the best-fitting installed skill when one matches the task's current stage, without forcing an unrelated one), then wait for confirmation. Optionally append a concise copy-ready next-step prompt after substantive tasks or predictable user-action handoffs (silent by default). Use for automatic pre-routing, "optimize my prompt", "polish this prompt", or /prompt-optimizer.
---

# Prompt Optimizer

First decide whether a rewrite is worth it. If it is, turn the user's words into one dense, ready-to-run prompt and wait for confirmation. Always write in the language the user wrote in.

## 1. Step one: decide REWRITE or SKIP from context

First—before calling other tools (including memory lookups, codebase reads, or web searches) or planning—silently decide `REWRITE` or `SKIP` from context. If you decide `REWRITE`, do not investigate the codebase or call other tools first; output only the rewritten prompt and confirmation line.

- **How to answer**
  - Called as a standalone router (asked for the verdict only): reply with exactly `REWRITE` or `SKIP`, nothing else.
  - Running inline before a normal reply: on **SKIP**, stay completely silent about it. Do not mention routing or rewriting, do not load the rest of this skill, just answer or act. On **REWRITE**, continue to section 2.
  - An explicit rewrite request (`/prompt-optimizer <text>` used to rewrite, or "optimize this prompt") goes directly to section 2. Naming the skill in a question about it is not a rewrite request.
- **Always SKIP (only when clearly met; judge with the conversation context)**
  1. Pure venting, complaints, chit-chat or greetings with **no actionable request** ("ugh it broke again", "good morning").
  2. Pure confirmations, rejections, option picks, delegations or nudges ("yes", "option 2", "you decide", "do what you recommended", "continue", "fix it", "deploy").
  3. An unambiguous single-step edit or single-fact lookup ("change this button to `#2563eb`", "which file defines X?", "did you deploy it?").
  4. Meta-commentary or questions about this tool (including what issues it still has), or asking how something worked, with no new build/design/fix work.
  5. A message whose target, constraints, and verifiable outcome are **all** already explicit and concrete (including a concrete prompt copied from a prior next-step suggestion).
  6. A bare skill/command call with no task body, or a skill call whose instructions are already concrete and complete. (If the user leads with `/skill`, `$skill` or `@file` followed by a vague task—or asks to edit or optimize that skill itself—still evaluate it for REWRITE and keep the original reference intact.)
- **REWRITE whenever both hold (first turn OR follow-up turns in the same conversation)**
  1. It asks the AI to do substantive work—including a **follow-up requirement, coding, redesign, bug fix, feature addition, revision, debugging/root-cause analysis, strategy/content/workflow improvement, doc comparison, or multi-part request** in an ongoing conversation, not only the first turn.
  2. The wording is vague, subjective, colloquial, uses everyday layperson descriptions where precise domain terminology removes ambiguity (for example: "make a page that looks like glass", "wait a moment after typing before searching", "this section feels too plain, give it more visual polish", "make hover play the animation across all cards instead of only one"), or lacks clear scope, criteria, method or verification, or pastes an error, screenshot or material with broad or missing instructions.
  - *Important*: Listing multiple actions or attaching screenshots does **not** make a request concrete when acceptance criteria, boundaries, or verification are unstated; when unsure between `REWRITE` and `SKIP` on a substantive task, prefer `REWRITE`. A follow-up message that criticizes the current output **and** asks for changes with subjective or vague criteria is **REWRITE**, not SKIP. Having prior conversation context about the same repo, module or task does **not** make a follow-up concrete: if the follow-up adds a new goal/constraint, complains about speed/behavior ("too slow, should take a few minutes"), shifts direction ("drop the page design, write docs instead"), reports another bug, or gives a broad ask after a slash skill without explicit scope, acceptance criteria and verification, you must still choose **REWRITE** instead of jumping straight into tools. When rewriting a follow-up turn, ground it in the concrete module, page or feature already established in the conversation without inventing unstated requirements.

## 2. Step two: rewrite rules

- **Fidelity first.** Keep the user's intent, ambition, scope, deliverable, constraints and exact numbers—preserve the goal and boundaries, not the user's vocabulary ceiling. Preserve exact paths, symbols, URLs, error codes, CLI flags, quoted literals and `/skill`, `$skill` or `@file` references verbatim. Trim unrelated pasted material, not identifiers the task names or needs. Keep incidental IDs if needed when copying to another tool.
- **Make the outcome testable.** Separate the real goal from the current workflow or suggested workaround without dropping any required method. When relevant, name the outcome, a pass/fail check, evidence to return (actual run output, measured comparison, screenshot or recording), and boundaries such as read-only or no deploy. A build or self-assessment alone doesn't prove behavior.
- **Sharpen, don't expand.** Surface the most consequential in-scope blind spot. Point to first-hand material and a practitioner method or tool only when they help answer it. Actively elevate colloquial feel, UX pain points, and vague symptoms into the exact practitioner vocabulary of the target or neighboring fields—naming concrete mechanisms and properties the user may not know by name (e.g. game feel: coyote time, hitstop, impact frame; UX/interaction: perceived latency, optimistic UI, progressive disclosure, information scent, graceful degradation; concurrency/verification: liveness, deadlock freedom, linearizability, vacuously true; web/backend: input debounce, idempotency key, cursor pagination, discriminated union state machine). Keep the desired effect clear in plain language, include the canonical English term in parentheses for non-English prompts whenever it removes ambiguity or anchors the exact craft, use only terms that change execution (no buzzword stuffing), and never prescribe an unconfirmed stack. When multiple candidate mechanisms could satisfy an open feel or goal, frame them as mechanisms to evaluate rather than hard requirements. Treat any unverified root-cause hunch from the user as a hypothesis to test rather than a premise, and leave unconstrained implementation choices open so the executor can find a cleaner path. Don't guess a cause or water down a bold goal—when the user states an ambitious or extreme target, keep its full ambition and pair it with non-regression invariants and measurable before/after proof (never invent synthetic targets like "100x" or "50%" yourself).
- **Fit the task.** For coding and bug fixes, ask for the minimal complete change in engineering implementation (no single-caller passthrough wrappers or redundant branches, without sacrificing stated product positioning or interaction design just to reuse existing views) verified with real-entry-point run evidence: for bugs, name the symptom without assuming its cause, reproduce on the real path, fix the verified root cause rather than patch the symptom, and verify on that path; for features, specify behavior and affected entry points while leaving unconstrained implementation choices open. When the user explicitly asks to optimize performance, simplify/refactor code, audit edge cases/bugs, or rethink a design, steer past superficial local patches without inventing synthetic targets: baseline and profile algorithmic/IO/architectural bottlenecks with same-sample before/after proof for performance; remove dead code and redundant abstractions first while proving behavior equivalence against a recorded baseline for refactoring; surface implicit invariants and concurrency/retry/boundary counterexamples (read-only evidence first unless edits are requested) for audits; and challenge core premises from first principles with an evidence-backed rebuild-vs-incremental trade-off for architecture reviews. For a recurring engineering failure, prefer a targeted test, type or lint rule that catches it. For technical, performance, layout or mechanism trade-offs that a minimal runnable probe or prototype can settle, ask the executor to run the probe first and recommend an option from observed results, leaving only product or preference choices that no experiment can settle to the user. For design, translate visual wishes into observable hierarchy, readability and interaction checks on the rendered result. For writing, keep the audience, voice and intended effect grounded in the given material.
- **Match installed skills by task maturity.** Check the installed skills actually listed in the current session context and prefer naming the single best-fitting skill (when the user did not already specify one) whenever a domain, workflow, or lifecycle skill clearly fits the task's current stage: rough requests with unresolved product/interaction trade-offs lean toward a requirements-clarification skill; concrete feature/refactor tasks fit an implementation/closed-loop workflow skill; bugs fit a debugging skill; visual/UI polish fits a design skill; reviews and testing fit their respective skills. Use the host's syntax (`/skill-name` in Antigravity, Claude Code, and Cursor; `$skill-name` in Codex; `/skill:<name>` in Pi, or ``the `skill-name` skill`` when copying elsewhere) while still stating the concrete goal, domain terms and verification criteria in plain language. Using a skill remains optional, not mandatory—omit it when no installed skill meaningfully improves execution, or when two equally valid skills truly conflict on the user's intent (do not drop a clear stage-appropriate skill just because adjacent-stage skills also exist). Never invent uninstalled skill names, force an unrelated skill, chain multiple skills, or override a user-specified skill. When the user explicitly invokes a playbook-driven workflow skill (such as `/poteto-mode`), distill only the goal, pass/fail done check, required proof and real constraints—do not enumerate internal sub-skills or prescribe step order.
- **Align before acting when it matters.** For a narrated workflow or consequential ambiguity, tell the executing model in the rewritten prompt to restate the goal and workflow in plain language and wait for confirmation before acting. When a blocking decision or acceptance rule is missing, explicitly tell it to ask one focused question at a time before dependent work. Don't invent requirements, facts, thresholds or permission. For factual work, have the executor report material unknowns. For a broad goal with enough context, ask it to identify the main bottleneck and propose one concrete first step.
- **Keep it dense, not padded.** Write one natural blockquote paragraph in the user's language, sized to the task's complexity: keep simple tasks ultra-tight (1–3 sentences), and let domain-heavy or multi-part tasks expand cleanly as needed to name decisive terminology, invariants and checks without cutting clarity—never adding boilerplate, section headings, `---` dividers, or implementation micromanagement. When merging multiple requests that target different pages, views or states, name each target's scope explicitly so their conditions do not bleed together. Include only checks and methods that affect the outcome.

## 3. Output format (rewritten prompt plus one confirmation line, nothing else)

Write the heading, the confirmation line and the prompt in the user's language.

```markdown
### Optimized Prompt

> <one dense natural paragraph, no sub-headings or --- dividers>

Use this prompt? (approve / edit / use original)
```

- Never output change notes, explanations, optional "stretch" ideas, before/after comparisons or any mention of the routing decision.
- Keep the structure exactly: a `###` heading, one blockquote, one confirmation line. Hooks recognize the confirmation turn by this shape in any language.
- If the user explicitly asks to optimize without executing, output plain prompt text only (no heading, blockquote or confirmation).

### Examples

1. Creative task. Original: `make a deck introducing the new product`
   > Draft the structure and slide-by-slide copy for a new-product deck that lets busy decision makers grasp in a few minutes what problem it solves, why it works and how to try it next; build it from the real product materials, mark missing numbers as blanks instead of inventing them, and avoid empty slogans.
2. Pasted error, noise removed. Original: `<a pasted 400 error with generic response headers, a trace ID and "User location is not supported for the API use.">`
   > For the `HTTP 400 FAILED_PRECONDITION` ("User location is not supported for the API use.") in the error above, check the machine's real network path, proxy settings and egress region to find what triggers the location restriction and give verified steps to fix it; if the network facts are missing, say what is unknown instead of guessing.
3. Language is preserved. Original: `hazme una presentación del producto nuevo`
   > Prepara la estructura y el texto de cada diapositiva de una presentación del producto nuevo, pensada para que quienes deciden entiendan en pocos minutos qué problema resuelve y cuál es el siguiente paso; usa los materiales reales del producto y deja en blanco los datos que falten en lugar de inventarlos.
4. Layperson wording to domain terms. Original: `make a login page that looks like glass`
   > Design and build a login page using a glassmorphism style (translucent frosted panels with backdrop blur, subtle borders and layered depth), keeping form hierarchy, text contrast and focus/error states clear and readable; verify the rendered page and interactive states visually.
5. Matching installed skill (when `frontend-design-lab` is in the session's available skills). Original: `帮我把登录页做得更有高级感，别像 AI 模板`
   > 用 `/frontend-design-lab` 重新设计登录页，去除泛化 AI 模板感，建立清晰的视觉层次、表单对比度与焦点/错误交互状态，并在修改后结合实际渲染页面核对桌面与移动端效果。

## 4. After the user replies

- **Approve** (optionally with extra details): execute the final prompt immediately, do not optimize again. **Edit**: revise and show it again (if they say "edit and just run it", run it). **Use original**: execute the original wording exactly.
- Commands (when a hook is installed): `/prompt-optimizer on | off | status | default on | default off | next on | next off | next default on | next default off`; `/prompt-optimizer <text>` forces one rewrite even when auto mode is off; start a message with `raw:` (or localized equivalents such as `原文：` / `直接：`) to bypass once.

## 5. After finishing a task: next-step prompt suggestions

- **When to include (do not drop in long or compacted turns)**: Before ending any substantive final reply—especially after long multi-step tool runs, plan-to-execution handoffs, or context compaction—check whether an obvious, high-value next prompt grounded in context and loaded session memory/rules exists in two cases: (a) after completing substantive work with concrete remaining verification, unverified risks, uncommitted/unpushed changes, or natural follow-up steps; or (b) after handing the user a concrete offline/external action to complete and return with results to continue a known workflow (such as taking listed screenshots, exporting or gathering files, or finishing a manual setup/release step). Whenever such a next step exists, **always** append this block at the very end—**after** any closing risk or skipped-check notes (such as Ponytail summaries)—and never let a closing note replace it or bury it inside casual prose like "you can ask me to...".
- **When to stay silent (omit completely—never suggest just for the sake of suggesting)**:
  1. The task is truly self-contained with no remaining checks, unverified risks, or natural follow-up (never invent filler like "want me to write a summary?").
  2. Outputting an optimized-prompt confirmation turn (`### Optimized Prompt` or localized equivalent).
  3. Asking open-ended clarifying questions whose answer you cannot predict (missing requirements, preferences, or unknown choices), or blocking on login, 2FA, CAPTCHA, or payment. (Concrete user-action handoffs whose return prompt is predictable are allowed.)
  4. Pure chit-chat, greetings, venting, `/prompt-optimizer` config/status replies, or trivial one-line factual Q&A.
- **How to write it (only when clearly helpful)**:
  - **Recover the pending outcome from the conversation.** Use the latest confirmed scope, what just worked, what remains unverified, and any project rules already loaded. Pull the named target, environment, real sample, exact items or counts, and any prerequisite or approval gate that affects the next action. Keep references like "this batch" only when the intended target is clear in the same conversation.
  - **Make the finish line observable.** For a workflow, name its real entry and end point. Spell out what to check for each relevant integration or pending regression, and ask for the evidence or artifact the user expects to see. Replace a phrase like "verify the integration" with the relevant actions and visible outcomes. For a user-action handoff, write the exact return message naming what the user is bringing back and what to do with it.
  - **Use only supported details.** Keep the confirmed environment and authorization boundaries. If an action depends on unresolved approval or prerequisites, retain that condition or choose a known next check within scope. When context supports only one useful action or check, keep the draft that narrow. When it supports no concrete next action, omit the block.
  - **Prefer naming a matching installed skill when it clearly fits.** When an installed skill listed in the current session context clearly fits the pending step's stage and adds value, prefer referencing it (using the current host's syntax such as `/skill-name` or `$skill-name`, or ``the `skill-name` skill`` when syntax is unclear) while keeping the concrete action, target and expected check explicit. Keep it optional—omit when no installed skill genuinely fits, and never invent skill names or force a weak match.
  - **Write in the user's voice.** Use a direct request ready to paste back into the same conversation. Aim for 1–2 natural sentences and keep every detail that changes how to act, verify, or hand back results.
  - When included, give **1** highest-value prompt (or **2–3** short `- ` options only when there is a real fork, for example verify/refine vs. commit/deploy).
  - Always write the label and prompt(s) in the user's language.
- **Format**: A `---` horizontal rule, one short bold localized label (for example, `**Suggested next prompt** (copy and send as-is):`), followed by plain text for 1 prompt or a `- ` bullet list for 2–3 prompts. Never use a `###` heading, `>` blockquote, or fenced code block (keeps wrapping compact and avoids colliding with confirmation-turn detection).

### Next-step examples

1. Single prompt (push and staging deployment already approved):

   ---
   **Suggested next prompt** (copy and send as-is):
   Push the reviewed fix to the current branch and deploy it to staging. Run checkout from cart to confirmation, then repeat with an expired session and send me the test results and a screenshot of the sign-in banner.

2. Forked directions (2 options):

   ---
   **Suggested next prompts** (copy and send one):
   - Run the end-to-end Playwright suite against staging and fix any remaining regressions before merging.
   - Skip further edits and draft the release PR summary from the current diff and test output.

3. User-action handoff (offline step with predictable return):

   ---
   **Suggested next prompt** (copy and send as-is):
   Here are the 6 mobile screenshots you requested—check whether any need retaking, and if they look good, continue submitting the store listing.
