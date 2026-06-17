# Save every Claude Code plan into the repo (`.claude/plans/`)

## Context

When I (Claude Code) work in plan mode, each finalized plan is written to
`~/.claude/plans/<slug>.md` — **global, outside this repo**, so plans aren't
versioned with the project and get lost across machines/clones. The user wants
**every** plan I produce while working in this repo to land inside the repo,
committed alongside the code it describes.

**Which mechanism — skill, agent, or rule?** A **rule (Claude Code hook)**.
- A *skill* only runs when I choose to invoke it → can't guarantee "every" plan.
- An *agent* is a delegated sub-assistant → wrong tool.
- A *hook* is a command the harness runs **automatically** on a tool event.
  Plan mode always ends by calling the `ExitPlanMode` tool, so a `PostToolUse`
  hook matching `ExitPlanMode` fires deterministically on every plan.

Decisions confirmed with the user: destination `.claude/plans/` inside the repo;
**no auto-commit** (the plan file just appears in `git status` to be committed
with the related work).

## Approach

Add a `PostToolUse` hook on `ExitPlanMode` that runs a small Node script
(no `jq` on this machine; Node v24 is present). The script copies the just-
finalized plan into `<repo>/.claude/plans/`. It's robust to the exact hook
payload shape: it prefers the plan text passed in `tool_input.plan`, and falls
back to copying the **most-recently-modified** file in `~/.claude/plans/` (which
is always the current session's plan, since the plan file is written immediately
before `ExitPlanMode` is called).

## Files to create

### 1. `.claude/hooks/save-plan.mjs` (new)

```js
#!/usr/bin/env node
// PostToolUse hook for ExitPlanMode: copy the finalized plan into <repo>/.claude/plans/.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

function readStdin() {
  try { return readFileSync(0, "utf8"); } catch { return ""; }
}
function slugify(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "plan";
}
function newestGlobalPlan() {
  const dir = path.join(homedir(), ".claude", "plans");
  let best = null;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".md")) continue;
    const full = path.join(dir, name);
    const m = statSync(full).mtimeMs;
    if (!best || m > best.m) best = { full, name, m };
  }
  return best;
}

let data = {};
try { data = JSON.parse(readStdin()); } catch {}

const repo = data.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();

let content = typeof data?.tool_input?.plan === "string" ? data.tool_input.plan.trim() : "";
let sourceName = "";
if (!content) {
  const src = newestGlobalPlan();
  if (!src) process.exit(0);          // nothing to save
  content = readFileSync(src.full, "utf8");
  sourceName = src.name.replace(/\.md$/, "");
}

const h1 = content.match(/^#\s+(.+)$/m);
const slug = slugify(h1 ? h1[1] : sourceName);
const date = new Date().toISOString().slice(0, 10);

const outDir = path.join(repo, ".claude", "plans");
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `${date}-${slug}.md`);   // overwrites same-day re-plans (keeps latest)
writeFileSync(outFile, content.endsWith("\n") ? content : content + "\n");

console.error(`[save-plan] saved ${path.relative(repo, outFile)}`);
```

### 2. `.claude/settings.json` (new — committed, so the behavior travels with the repo)

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "ExitPlanMode",
        "hooks": [
          { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/.claude/hooks/save-plan.mjs\"" }
        ]
      }
    ]
  }
}
```

`$CLAUDE_PROJECT_DIR` is set by Claude Code to the repo root for hook commands.
If a `.claude/settings.json` is later created for other reasons, merge this
`hooks` block into it rather than overwriting.

> Implementation note: I'll apply this via the **update-config** skill (it owns
> safe edits to `settings.json`), or write the two files directly — both are
> equivalent. No `.gitignore` change is needed: `.claude/` is not ignored today,
> so `.claude/settings.json`, `.claude/hooks/`, and `.claude/plans/*.md` are all
> tracked automatically.

## Verification

1. **Unit-test the script directly** (no plan-mode round-trip needed):
   ```bash
   # explicit plan text path
   echo "{\"cwd\":\"$PWD\",\"tool_input\":{\"plan\":\"# Demo Plan\\n\\nhello\"}}" \
     | node .claude/hooks/save-plan.mjs
   ls .claude/plans/                     # expect 2026-06-16-demo-plan.md

   # fallback path (no tool_input.plan → copies newest ~/.claude/plans file)
   echo "{\"cwd\":\"$PWD\"}" | node .claude/hooks/save-plan.mjs
   ls .claude/plans/
   ```
2. **End-to-end**: start a new Claude Code session in this repo, ask for any
   plan, approve it, then confirm a fresh `.claude/plans/<date>-<slug>.md` appears
   and shows up in `git status` (untracked — not auto-committed, as requested).
3. Confirm `git check-ignore .claude/plans/<file>.md` returns nothing (i.e., the
   file is trackable).

## Notes / edge cases

- **Re-planning**: if a plan is revised, `ExitPlanMode` fires again the same day
  with the same title → the file is overwritten with the latest version (no
  duplicates). Acceptable and desired.
- **Scope**: committing `.claude/settings.json` means anyone running Claude Code
  in this repo gets the hook (it runs a local Node script). For a single-user
  self-hosted tool that's fine and intended. If you'd rather keep it personal,
  put the same `hooks` block in `.claude/settings.local.json` and add that file
  to `.gitignore` instead — the plans still get saved into the repo either way.
- **PATH**: hooks inherit this session's environment, so `node` (nvm) is on PATH.
  If a future non-interactive context lacks it, switch the command to an absolute
  node path.
