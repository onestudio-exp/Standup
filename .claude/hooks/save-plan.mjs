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
