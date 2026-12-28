# prompt-optimizer

[Chinese (Simplified)](./README.zh-CN.md)

A skill that rewrites a vague request into one short, high-signal prompt before your AI agent acts on it, in **your own language**, and that knows when **not** to rewrite.

- **Faithful.** It never changes your intent, scope, numbers or constraints. Missing facts are flagged, not invented.
- **Selective.** Venting, "yes", "you decide", single-step tweaks, read-only version/status lookups, pure consultation/how-to questions, and already-concrete prompts (even long ones) are skipped silently. When only a single blocking target, file, env, or choice is missing (`One gap, one question`), the agent asks **one plain-text question** directly instead of rewriting; only vague substantive tasks trigger a full rewrite.
- **Proportionate.** Preserve intent, constraints and decisions. Chinese rewrites aim for 30–80 characters for a simple clarification, 80–150 for ordinary development or design, and 150–300 for complex tasks. Use comparable brevity in other languages. Never pad or truncate to fit.
- **One suggestion per turn.** With `next` enabled, every settled reply ends with one copy-ready prompt, including routine Q&A, chat and resolved tasks.
- **Any language.** The rewrite and the confirmation line follow the language you wrote in.
- **Works across agents.** The skill itself runs in Claude Code, Codex, Pi, Cursor, Grok and Antigravity. Optional hooks or extensions make it trigger automatically in Antigravity, Claude Code, Codex and Pi.

## What it does

You type a rough request. The agent first decides, silently, whether a rewrite would help. If so it shows one sharper prompt and waits:

```text
You:    make a deck introducing the new product

Agent:  ### Optimized Prompt
        > Make a deck introducing the new product. Use the product materials to help viewers
        > explain what problem it solves and when it helps. Use examples supported by the
        > materials and avoid promising results we cannot substantiate.
        Use this prompt? (approve / edit / use original)

You:    approve          -> the agent runs the optimized prompt
```

Drawing on public prompting advice (including tips from Felix Rieseberg of Anthropic), the rewrite starts with your goal and adds a useful distinction that a superficial answer might miss. “Typing in search feels slow” calls for distinguishing delayed keystroke feedback from slow results. “Search only after I pause” gives a reason to name input debouncing. Technical terms earn their place by making the request clearer.

If you ask for “100x faster”, the rewrite keeps that target and makes the comparison reproducible. The same phrase in a sample prompt stays an example unless you adopt it. Measurements keep their original meaning. If you ask for three openings and want to pick before combining them, the rewrite preserves both the count and your decision.

### What gets skipped

| You type | Result |
| --- | --- |
| `yes`, `option 2`, `continue`, `you decide`, `fix it` | skipped for rewriting, the agent just proceeds |
| `ugh, it broke again` | skipped, normal reply |
| `make the button blue` | skipped, already a clear single step |
| `cut the summary to 3 bullet points` (clear follow-up edit) | skipped |
| `these sections look too plain, make them cooler` (subjective follow-up revision) | rewritten, then confirmed |
| a vague multi-step task, or a pasted error with no instruction | rewritten, then confirmed |
| `check if antigravity, codex and pi are on the latest version` (read-only lookup / consultation) | skipped silently, answered directly |
| `start the project` or `deploy` (clear action amid multiple targets) | asks 1 plain-text blocking question directly (`One gap, one question`) |

### Post-turn next-step suggestions

For a scoped read-only review, report findings directly. Clarify open scope or ambiguous technical symptoms first. A request for the optimized text alone omits confirmation and suggestions. Choose one action based on the current goal and result. Use a blank line, `---`, a bold localized “Next step” label, another blank line and one plain paragraph. Blank lines may vary. Report sections and empty suggestions do not count. Put any user prerequisite in the label and name the input and completion evidence in the prompt.

Prioritize a remaining obstacle, then a clear next stage. If saving still feels slow after a settings page redesign, suggest measuring the time from the click to visible feedback and then to completion. When evidence is missing, seek the observation that distinguishes likely causes. Once the goal is met, suggest a concrete use of the result, an example or a signal for when to revisit it. For chat, continue the same topic. Keep the original permissions and never assume consent to commit or release.

Chinese prompts typically use 10–30 characters for simple follow-ups, 30–80 for routine work or 80–150 for complex tasks. Prefer low-cost, low-risk actions. Avoid repeat checks without new evidence. A draft grants no authority.

In automatic mode the model judges each real input in context, including acknowledgements, commands with task text such as /plan or /goal, and follow-ups. Confirmations resume the approved request. Host controls, machine events, explicit bypasses and disabled modes retain their own handling. Failed settings writes report an error. Check effective settings with `/prompt-optimizer status` after retrying.

The model includes the suggestion in the final reply without extra tools or memory searches. If it is missing, `Stop` in Codex, Claude Code and Antigravity, and `agent_before_settle` in Pi, can request one additional model response per user turn. Antigravity waits for `fullyIdle`. Pi waits for pending messages and continuations. If another hook continues the work, reassess the latest result once it settles and avoid duplicates.

Across long tool runs and repeated context compactions, the hooks keep the reminder active without re-running prompt rewriting: Antigravity refreshes `[PROMPT-OPTIMIZER NEXT-STEP]` once after each `CHECKPOINT` compaction and every 16 steps (`PROMPT_OPTIMIZER_NEXT_REFRESH_STEPS`), Claude Code restores it on `SessionStart` (`matcher: "compact"`), and all host hooks clear stale pending-confirmation state at compaction boundaries while scanning up to 64 MB of transcript tail in bounded chunks.

A turn awaiting approval, a choice or required authorization is still in progress. Honor explicit opt-outs, strict output formats and `next off`. Count an existing suggestion once. A pasted, precise next prompt runs directly.

### Evaluating rewrites and next steps

Check that exactly one copy-ready prompt fits the current result and respects the original constraints. For example, after locating the definition of `resolveModes`, suggest an example of how session settings override defaults.

Use `scripts/eval-quality.py` with a local redacted kit containing `cases.json`, its SHA-256 entry in `locked.sha256`, baseline and candidate R/F instruction files, matching generations and both orders of blinded ballots. R evaluates rewrites. F expects one useful suggestion per settled turn, with exceptions for opt-outs, strict formats, pending decisions and existing suggestions. On a cache miss, `generate` sends the redacted cases and instructions to the model through Codex CLI and saves new generations. `judge` requires cached generations. It sends each case with both candidates for missing ballots and saves those ballots. `report` uses only existing caches. New F generation and ballot files use the `<split>-settled-F` prefix. R caches stay unchanged. Both `judge` and `report` write or replace `<split>-settled-<version>-scores.json`. Use `--legacy` throughout a historical replay to retain the old F rubric, caches and `<split>-<version>-scores.json`. Compare results within the same protocol. Keep private kits out of source control. Verify routing, real host integration and duplicate suppression separately.

```bash
python3 scripts/eval-quality.py "$KIT" test v2 report
```

### Earlier evaluation with different versions and cases

Evaluated in a read-only **108-case offline replay benchmark** sampled across 108 distinct Antigravity historical sessions (`2026-11-15` to `2026-12-09`) with randomized blind A/B judging. After compressing `SKILL.md` by **50.4%** (`23.1 KB` → `11.4 KB`), the compact version achieved a **69.6% win rate** (`48 W / 0 T / 21 L`, `N = 69`) against historical logged rewrites and a **61.8% decisive win rate** (`55 W / 2 T / 34 L`, `N = 91`) against the same-model `23.1 KB` baseline; a targeted **28-case regression re-check** after micro-tuning fixed `8/10` routing misroutes, flipped `7/12` (`58.3%`) prior baseline losses, and kept `4/4` top wins with `100%` format compliance.

Caveats: offline text-only replay omits original historical screenshot binaries (giving historical multimodal turns an anchor advantage on image-only bugs), and live routing/rewrite quality still depends on your task and model; the rewrite stays compact so it is cheap to read and easy to reject with `use original` or `raw:`.

All three adapters share hooks/prompt-optimizer-policy.cjs. Copy it next to the adapter before upgrading the script and its completion event configuration. Short messages also receive the routing instruction. A fallback check can require an additional model response.

## Install

### 1. The skill (all agents)

```bash
git clone https://github.com/TinkCarlos/prompt-optimizer.git
cd prompt-optimizer
for d in ~/.claude/skills ~/.codex/skills ~/.cursor/skills ~/.grok/skills \
         ~/.gemini/config/skills ~/.agents/skills; do
  [ -d "$d" ] && mkdir -p "$d/prompt-optimizer" && cp SKILL.md "$d/prompt-optimizer/"
done
```

Adjust the list to the agents you use. Pi also discovers `~/.agents/skills/prompt-optimizer/SKILL.md`, or you can install it together with the automatic extension via `pi install` below. After this you can call it manually in any agent, for example `/prompt-optimizer make a deck introducing the new product` (`/skill:prompt-optimizer ...` in Pi) or "optimize this prompt: ...".

### 2. Automatic routing (optional hooks & extensions)

A hook or extension runs before every message and tells the agent to apply the skill. Hooks and the Pi extension need Node.js 18+.

| Agent | Automatic trigger | Notes |
| --- | --- | --- |
| Antigravity | yes | `hooks/prompt-optimizer-agy.js` (`next` defaults to `on`) |
| Claude Code | yes | `hooks/prompt-optimizer-hook.js claude` (`next` defaults to `on`) |
| Codex | yes | `hooks/prompt-optimizer-hook.js codex` (`next` defaults to `on`; run `/prompt-optimizer next default off` if you prefer only Codex's native input suggestion; you must trust the new hook) |
| Pi | yes | `pi install git:github.com/TinkCarlos/prompt-optimizer` or `hooks/prompt-optimizer-pi.js` (`next` defaults to `on`) |
| Cursor | User rule | Use hooks/always-on.md as an always-applied rule |
| Grok | Global rules | Merge hooks/always-on.md into ~/.grok/AGENTS.md |
| OpenCode | Global rules | Add hooks/always-on.md to instructions |

Other hosts with persistent instructions can reuse this file. Adjust the skill path for the installation. Rules alone can only assess the last visible reply and cannot detect hooks that start afterwards.

**Antigravity**

```bash
mkdir -p ~/.gemini/config/hooks
cp hooks/prompt-optimizer-agy.js hooks/prompt-optimizer-policy.cjs ~/.gemini/config/hooks/
```

Add this to `~/.gemini/config/hooks.json` (merge with your existing entries, see `hooks/hooks.json.example`; in GUI-launched hosts on macOS, replace `node` and `~` with absolute paths such as `/opt/homebrew/bin/node` and `/Users/<you>` if `node` is not in the default PATH):

```json
"prompt-optimizer": {
  "PreInvocation": [
    { "type": "command", "command": "/opt/homebrew/bin/node /Users/<you>/.gemini/config/hooks/prompt-optimizer-agy.js prompt", "timeout": 5 }
  ],
  "Stop": [
    { "type": "command", "command": "/opt/homebrew/bin/node /Users/<you>/.gemini/config/hooks/prompt-optimizer-agy.js stop", "timeout": 5 }
  ]
}
```

**Claude Code**

```bash
mkdir -p ~/.agents/hooks
cp hooks/prompt-optimizer-hook.js hooks/prompt-optimizer-policy.cjs ~/.agents/hooks/
```

Merge `hooks/claude-settings.example.json` into `~/.claude/settings.json` (registers Stop, `UserPromptSubmit` and `SessionStart` with `matcher: "compact"` so post-compaction sessions keep next-step suggestions active). Claude Code may ask you to approve the new hook; open `/hooks` to review it.

**Codex**

```bash
mkdir -p ~/.agents/hooks
cp hooks/prompt-optimizer-hook.js hooks/prompt-optimizer-policy.cjs ~/.agents/hooks/
```

Merge `hooks/codex-hooks.example.json` into `~/.codex/hooks.json` and make sure hooks are enabled (`hooks = true` under `[features]` in `~/.codex/config.toml`). **Codex does not run a new hook until you trust it**: open `/hooks` in Codex and approve `prompt-optimizer-hook.js`. After that, start a new session.

Existing installations can append the example’s `Stop` entry and review it in `/hooks` to enable the completion check.

**Pi**

Install as a Pi package (installs both the skill and the automatic extension):

```bash
pi install git:github.com/TinkCarlos/prompt-optimizer
```

Or, if you already copied `SKILL.md` to `~/.agents/skills/prompt-optimizer/` or `~/.pi/agent/skills/prompt-optimizer/`, copy the extension and shared policy so Pi does not warn about duplicate skills:

```bash
mkdir -p ~/.pi/agent/extensions
cp hooks/prompt-optimizer-policy.cjs ~/.pi/agent/extensions/
cp hooks/prompt-optimizer-pi.js ~/.pi/agent/extensions/prompt-optimizer.js
```

Run `/reload` in an active Pi session or start a new session.

To check that it is active, send a vague task such as `make a deck introducing the new product`. The hook creates `~/.agents/hooks-state/prompt-optimizer/` the first time it runs (Antigravity: `~/.gemini/config/hooks/state/prompt-optimizer/`). In Pi, session mode is stored in the active session branch and `default-mode.txt` is stored under `~/.agents/hooks-state/prompt-optimizer/`.

## Controls

- `/prompt-optimizer on | off | status`: switch auto mode (`off` silences both rewrite and next-step suggestions) and inspect current settings.
- `/prompt-optimizer default on | off`: default rewrite mode for new sessions (default is `on`).
- `/prompt-optimizer next on | off`: toggle post-turn next-step suggestions for the current session (even when rewrite is `off`, `/prompt-optimizer next on` keeps suggestions active).
- `/prompt-optimizer next default on | off`: default post-turn suggestion mode for new sessions (`on` for Antigravity, Claude Code, Codex, and Pi).
- `/prompt-optimizer <text>`: force one rewrite even when auto mode is off.
- Start a message with `raw:` to skip the rewrite once.

## Language support

The model judges and responds in the user’s language. A heading, blockquote and approval line identify a confirmation turn.

## Configuration

| Variable | Meaning |
| --- | --- |
| `PROMPT_OPTIMIZER_SKILL_PATH` | path to `SKILL.md` that the hook tells the agent to read |
| `PROMPT_OPTIMIZER_STATE_DIR` | state folder of the Claude Code and Codex hook |
| `AGY_HOOK_STATE_DIR` | state folder of the Antigravity hook |
| `PROMPT_OPTIMIZER_NEXT_REFRESH_STEPS` | step interval for refreshing `[PROMPT-OPTIMIZER NEXT-STEP]` during long Antigravity turns (default `16`) |

## Test

```bash
npm test                             # all 4 hook & extension suites
node tests/test-hook.js              # Antigravity hook
node tests/test-cross-host-hook.js   # Claude Code and Codex hook
node --test tests/test-codex-stop-hook.js # Codex Stop guard
node tests/test-pi-extension.js      # Pi extension
```

Behavioral evaluation cases for `SKILL.md` live in `tests/eval-cases.json`.

## Limitations

- Whether to rewrite is a model judgment, not a guarantee.
- Without a hook the skill only runs when you ask for it.
- Hooks cannot see the agent's final answer quality; they only decide routing and track the confirmation turn.
