import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupPlan, describeCleanupPlan, runCleanup } from "../src/cleanup.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A clone with a pushed ticket branch, its notes folder, and a fake simulator that records calls. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "jarvis-cleanup-")));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const repo = join(root, "app");
  git(root, "clone", "-q", origin, repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "switch", "-q", "-c", "feat/T-1/thing");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "T-1: Step 1");
  git(repo, "push", "-q", "-u", "origin", "HEAD");
  const notes = join(repo, ".jarvis", "T-1");
  mkdirSync(join(notes, "test", "screens"), { recursive: true });
  for (const f of ["plan.md", "review.md", "test.md", "jarvis.json"]) writeFileSync(join(notes, f), "note\n");
  writeFileSync(join(notes, "test", "screens", "01.png"), "x".repeat(5000));
  writeFileSync(join(repo, ".git", "info", "exclude"), ".jarvis/\n");
  const calls = [];
  const simctl = (args) => {
    calls.push(args.join(" "));
    return args[0] === "list" ? JSON.stringify({ devices: { ios: [{ udid: "SIM-1", state: "Shutdown" }] } }) : "";
  };
  const state = { ticket: "T-1", repo, branch: "feat/T-1/thing", phase: "merged", testTarget: { bundleId: "com.example.app", simulator: "SIM-1" } };
  const head = git(repo, "rev-parse", "HEAD");
  return { repo, notes, state, head, calls, simctl };
}

test("after a merge: removes generated files but keeps notes, uninstalls the test build, switches to main and deletes the branch", () => {
  const { repo, notes, state, head, calls, simctl } = setup();
  const plan = cleanupPlan(state);
  assert.deepEqual(plan.remove.map((r) => r.path.split("/").pop()), ["test"]);
  assert.ok(plan.bytes >= 5000);
  assert.match(describeCleanupPlan(plan, "main"), /Remove 5 KB of generated files: test[\s\S]*Keep the notes[\s\S]*Uninstall com\.example\.app[\s\S]*delete the local branch feat\/T-1\/thing/);

  const results = runCleanup(state, { state: "MERGED", headRefOid: head }, { simctl, base: "main" });
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  assert.ok(!existsSync(join(notes, "test")));
  assert.ok(existsSync(join(notes, "plan.md")) && existsSync(join(notes, "jarvis.json")));
  assert.deepEqual(calls, ["list devices -j", "boot SIM-1", "uninstall SIM-1 com.example.app", "shutdown SIM-1"], "a simulator that was off is turned off again");
  assert.equal(git(repo, "branch", "--show-current"), "main");
  assert.equal(git(repo, "branch", "--list", "feat/T-1/thing"), "");
});

test("the branch is kept when it has unpushed commits, uncommitted changes, or the PR was closed without merging", () => {
  const unpushed = setup();
  writeFileSync(join(unpushed.repo, "b.txt"), "b\n");
  git(unpushed.repo, "add", "b.txt");
  git(unpushed.repo, "commit", "-q", "-m", "local only");
  let r = runCleanup(unpushed.state, { state: "MERGED", headRefOid: unpushed.head }, { simctl: unpushed.simctl, base: "main" });
  assert.match(r.find((x) => x.step === "branch").detail, /kept .*commits that aren't on GitHub/);
  assert.equal(git(unpushed.repo, "branch", "--show-current"), "feat/T-1/thing");

  const dirty = setup();
  writeFileSync(join(dirty.repo, "a.txt"), "changed\n");
  r = runCleanup(dirty.state, { state: "MERGED", headRefOid: dirty.head }, { simctl: dirty.simctl, base: "main" });
  assert.match(r.find((x) => x.step === "branch").detail, /kept .*uncommitted changes/);

  const closed = setup();
  r = runCleanup({ ...closed.state, phase: "closed" }, { state: "CLOSED", headRefOid: closed.head }, { simctl: closed.simctl, base: "main" });
  assert.match(r.find((x) => x.step === "branch").detail, /kept .*wasn't merged/);
  assert.ok(!existsSync(join(closed.notes, "test")), "generated files are still removed");
});
