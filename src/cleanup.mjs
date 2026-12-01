import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as repoFs from "./repo.mjs";

// 🧹 After a ticket's PR is merged (or closed): remove what Jarvis generated, uninstall the test build from the
// simulator, and tidy up the local branch. This is Jarvis's own code, not an AI agent.

/** Small text notes that are kept; everything else in .jarvis/<TICKET>/ is removed. */
export const KEEP = new Set(["plan.md", "pr.md", "review.md", "test.md", "feedback.md", "jarvis.json"]);

export function sizeOf(path) {
  let st;
  try { st = lstatSync(path); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0);
}

export const formatBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);

const defaultGit = (repo, args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const defaultSimctl = (args) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }).trim();

/** What a clean-up would do, without doing it. */
export function cleanupPlan(state) {
  const dir = repoFs.ticketDir(state.repo, state.ticket);
  const remove = existsSync(dir)
    ? readdirSync(dir).filter((name) => !KEEP.has(name)).map((name) => ({ path: join(dir, name), size: sizeOf(join(dir, name)) }))
    : [];
  return {
    remove,
    bytes: remove.reduce((sum, r) => sum + r.size, 0),
    keep: existsSync(dir) ? readdirSync(dir).filter((name) => KEEP.has(name)) : [],
    simulator: state.testTarget?.bundleId && state.testTarget?.simulator ? state.testTarget : null,
    branch: state.branch ?? null,
    merged: state.phase === "merged",
  };
}

/** Plain-English summary of the plan, for the clean-up checkpoint. */
export function describeCleanupPlan(plan, base = "main") {
  const lines = [];
  lines.push(plan.remove.length
    ? `• Remove ${formatBytes(plan.bytes)} of generated files: ${plan.remove.map((r) => r.path.split("/").pop()).join(", ")}`
    : "• No generated files to remove");
  if (plan.keep.length) lines.push(`• Keep the notes: ${plan.keep.join(", ")}`);
  lines.push(plan.simulator
    ? `• Uninstall ${plan.simulator.bundleId} from the test simulator`
    : "• Nothing to uninstall from the simulator");
  lines.push(!plan.branch ? "• No local branch recorded"
    : plan.merged ? `• Switch to ${base} if you're on ${plan.branch}, pull, and delete the local branch ${plan.branch} (only if it has nothing GitHub doesn't)`
      : `• Keep the branch ${plan.branch} (the PR was closed without merging)`);
  return lines.join("\n");
}

/**
 * Run the clean-up. Each step reports { step, ok, detail } and a failing step never stops the others.
 * `pr` is the latest PR status ({ state, headRefOid }); `deps` lets tests replace git and simctl.
 */
export function runCleanup(state, pr, { git = defaultGit, simctl = defaultSimctl, base = repoFs.defaultBase(state.repo) } = {}) {
  const results = [];
  const plan = cleanupPlan(state);

  // 1. Generated files.
  try {
    for (const r of plan.remove) rmSync(r.path, { recursive: true, force: true });
    results.push({ step: "files", ok: true, detail: plan.remove.length ? `removed ${formatBytes(plan.bytes)}` : "nothing to remove" });
  } catch (error) {
    results.push({ step: "files", ok: false, detail: error.message });
  }

  // 2. The test build on the simulator.
  if (plan.simulator) results.push(uninstallFromSimulator(plan.simulator, simctl));
  else results.push({ step: "simulator", ok: true, detail: "nothing installed by the tester" });

  // 3. The local branch: only when merged, the working copy is clean, and the branch has nothing GitHub doesn't.
  results.push(tidyBranch(state, pr, base, git));
  return results;
}

function uninstallFromSimulator({ simulator, bundleId }, simctl) {
  try {
    const devices = Object.values(JSON.parse(simctl(["list", "devices", "-j"])).devices ?? {}).flat();
    const device = devices.find((d) => d.udid === simulator);
    if (!device) return { step: "simulator", ok: true, detail: "the test simulator no longer exists" };
    const wasOff = device.state !== "Booted";
    if (wasOff) simctl(["boot", simulator]);
    try {
      simctl(["uninstall", simulator, bundleId]);
    } finally {
      if (wasOff) simctl(["shutdown", simulator]);
    }
    return { step: "simulator", ok: true, detail: `uninstalled ${bundleId}` };
  } catch (error) {
    return { step: "simulator", ok: false, detail: String(error.stderr || error.message).trim().split("\n")[0] };
  }
}

function tidyBranch(state, pr, base, git) {
  const branch = state.branch;
  const repo = state.repo;
  const keep = (why) => ({ step: "branch", ok: true, detail: `kept ${branch ?? "the branch"}: ${why}` });
  if (!branch) return keep("no branch recorded");
  if (pr?.state !== "MERGED") return keep("the PR wasn't merged");
  if (branch === base) return keep(`it's the base branch`);
  const run = (...args) => git(repo, args);
  let head;
  try { head = run("rev-parse", "--verify", `refs/heads/${branch}`); } catch { return { step: "branch", ok: true, detail: `${branch} is already gone` }; }
  try { run("fetch", "--quiet", "origin"); } catch { /* offline: fall back to what we know */ }
  const pushed = head === pr.headRefOid || (() => {
    try { run("merge-base", "--is-ancestor", head, `origin/${base}`); return true; } catch { return false; }
  })();
  if (!pushed) return keep("it has commits that aren't on GitHub");
  if (run("status", "--porcelain")) return keep("you have uncommitted changes");
  try {
    const current = run("branch", "--show-current");
    if (current === branch) run("switch", "--quiet", base);
    let pulled = "";
    if (current === branch || current === base) {
      try { run("pull", "--quiet", "--ff-only"); pulled = `, pulled ${base}`; } catch { pulled = `, couldn't fast-forward ${base} (left as is)`; }
    }
    // -D because a squash merge leaves the branch "unmerged" as far as git can tell; the checks above make it safe.
    run("branch", "-D", branch);
    return { step: "branch", ok: true, detail: `${current === branch ? `switched to ${base}` : `stayed on ${current || "a detached HEAD"}`}${pulled}, deleted ${branch}` };
  } catch (error) {
    return { step: "branch", ok: false, detail: String(error.stderr || error.message).trim().split("\n")[0] };
  }
}
