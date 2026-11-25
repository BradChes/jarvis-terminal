import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Orchestrator, parseStatus, GATES } from "../src/engine.mjs";
import { parseRules } from "../src/permissions.mjs";
import { loadState, saveState } from "../src/repo.mjs";
import { FakeClient, status } from "./fakes.mjs";

const rules = parseRules({ allow: ["xcodebuild", "git add"], deny: ["rm"] });
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "jarvis-engine-"));
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  sh(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  sh(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  return repo;
}

/** Simulates the real agents closely enough to exercise every gate. */
function scriptFor(repo) {
  const stage = (n) => { writeFileSync(join(repo, `step${n}.txt`), `step ${n}\n`); sh(repo, "add", `step${n}.txt`); };
  const commit = (n) => sh(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", `T-1: Step ${n}`);
  return async (agent, prompt, session) => {
    if (agent.startsWith("ticket-planner")) {
      return `Plan with 2 steps (${agent})${status({ phase: "plan", branch: "feat/T-1/thing", steps: 2, planFile: null, warning: null })}`;
    }
    if (agent === "ticket-implementer") {
      if (prompt.includes("Instruction: start")) {
        sh(repo, "switch", "-q", "-c", "feat/T-1/thing");
        const denied = await session.requestPermission({ kind: "shell", fullCommandText: "rm -rf build" });
        const asked = await session.requestPermission({ kind: "shell", fullCommandText: "python3 tool.py" });
        const allowed = await session.requestPermission({ kind: "shell", fullCommandText: "xcodebuild test" });
        session.decisions = { denied, asked, allowed };
        stage(1);
        return `Step 1 ready${status({ phase: "implement", state: "awaiting-review", step: 1, totalSteps: 2 })}`;
      }
      if (prompt.includes("approve step 1")) {
        commit(1); stage(2);
        return `Step 2 ready${status({ phase: "implement", state: "awaiting-review", step: 2, totalSteps: 2 })}`;
      }
      if (prompt.includes("revise step 2")) {
        return `Step 2 revised${status({ phase: "implement", state: "awaiting-review", step: 2, totalSteps: 2 })}`;
      }
      if (prompt.includes("approve step 2")) {
        commit(2);
        writeFileSync(join(repo, ".jarvis", "T-1", "pr.md"), "[Area] Thing (T-1)\n\nBody\n");
        return "All done, no status line on purpose";
      }
    }
    if (agent === "ticket-reviewer") {
      writeFileSync(join(repo, ".jarvis", "T-1", "review.md"), "# AI review: T-1\n**Verdict:** Needs changes\n");
      return `Review: 1 must-fix${status({ phase: "review", verdict: "needs-changes", mustFix: 1, shouldConsider: 2, reviewFile: null })}`;
    }
    if (agent === "ticket-implementer" && prompt.includes("address the findings in the AI review")) {
      stage(3);
      return `Fixed review findings${status({ phase: "implement", state: "awaiting-review", step: 3, totalSteps: 3 })}`;
    }
    if (agent === "ticket-tester") {
      writeFileSync(join(repo, ".jarvis", "T-1", "test.md"), "# Manual test: T-1\n**Result:** 2 passed · 1 failed · 0 not tested\n");
      return `Tested${status({ phase: "test", passed: 2, failed: 1, notTested: 0, reportFile: null })}`;
    }
    if (agent === "ticket-implementer" && prompt.includes("manual test report")) {
      stage(4);
      return `Fixed${status({ phase: "implement", state: "awaiting-review", step: 4, totalSteps: 4 })}`;
    }
    if (agent === "ticket-pr-publisher") {
      return `Opened${status({ phase: "publish", state: "done", prUrl: "https://example/pr/1", todos: 1 })}`;
    }
    throw new Error(`unexpected turn ${agent}: ${prompt}`);
  };
}

test("parseStatus extracts the trailing status line and strips it", () => {
  const { text, status: s } = parseStatus('Hello\nJARVIS_STATUS: {"phase":"plan","steps":3}\n');
  assert.equal(text, "Hello");
  assert.deepEqual(s, { phase: "plan", steps: 3 });
  assert.equal(parseStatus("no status").status, null);
  assert.equal(parseStatus("JARVIS_STATUS: {broken").status, null);
});

test("runs plan → per-step review → final review → publish, with permissions and persisted state", async () => {
  const repo = makeRepo();
  const client = new FakeClient(scriptFor(repo));
  const engine = new Orchestrator({ client, rules, ticket: "T-1", repo, quick: true });
  const asked = [];
  engine.on("permission", (p) => { asked.push(p.text); p.respond("once"); });

  await engine.start();
  assert.equal(engine.state.gate, GATES.plan);
  assert.equal(engine.state.branch, "feat/T-1/thing");
  assert.equal(engine.state.totalSteps, 2);
  assert.equal(client.log[0].agent, "ticket-planner-lite");
  assert.equal(client.log[0].cwd, repo);

  await engine.approvePlan();
  assert.equal(engine.state.gate, GATES.step);
  assert.equal(engine.state.step, 1);
  assert.match(client.log[1].prompt, /Instruction: start\./);
  const d = client.sessions[1].decisions;
  assert.equal(d.denied.kind, "reject");
  assert.equal(d.asked.kind, "approve-once");
  assert.equal(d.allowed.kind, "approve-once");
  assert.deepEqual(asked, ["python3 tool.py"]);

  await engine.approveStep();
  assert.equal(engine.state.step, 2);
  await engine.reviseStep("rename the file");
  assert.match(client.log.at(-1).prompt, /revise step 2: rename the file/);
  assert.equal(engine.state.gate, GATES.step);

  await engine.approveStep();
  assert.equal(engine.state.gate, GATES.final, "inferred from the PR draft when the status line is missing");
  assert.equal(client.log.at(-1).agent, "ticket-reviewer", "the AI review runs automatically before the final gate");
  assert.match(client.log.at(-1).prompt, /T-1\/review\.md/);
  assert.deepEqual(engine.state.review, { verdict: "needs-changes", mustFix: 1, shouldConsider: 2 });
  assert.match(engine.state.lastMessage, /^Review: 1 must-fix[\s\S]*Implementer summary[\s\S]*All done/);
  assert.equal(sh(repo, "log", "--oneline", "origin/main..HEAD").split("\n").length, 2);

  await engine.carryOn();
  assert.equal(engine.state.phase, "done");
  assert.equal(engine.state.prUrl, "https://example/pr/1");
  assert.equal(engine.state.usage.calls, client.log.length);
  assert.deepEqual(client.log.map((l) => l.agent), [
    "ticket-planner-lite", "ticket-implementer", "ticket-implementer", "ticket-implementer", "ticket-implementer", "ticket-reviewer", "ticket-pr-publisher",
  ]);
  assert.ok(new Set(client.log.map((l) => l.sessionId)).size === client.log.length, "fresh session per turn");

  const saved = loadState(repo, "T-1");
  assert.equal(saved.phase, "done");
  assert.equal(saved.sessions.length, 7);
  assert.equal(sh(repo, "status", "--porcelain"), "", ".jarvis state is git-ignored");
});

test("'fix review findings' sends the review file to the implementer; --no-review goes straight to the final gate", async () => {
  const repo = makeRepo();
  const client = new FakeClient(scriptFor(repo));
  const engine = new Orchestrator({ client, rules, ticket: "T-1", repo });
  engine.on("permission", (p) => p.respond("once"));
  await engine.start();
  await engine.approvePlan();
  await engine.approveStep();
  await engine.approveStep();
  assert.equal(engine.state.gate, GATES.final);
  await engine.fixReviewFindings();
  assert.equal(client.log.at(-1).agent, "ticket-implementer");
  assert.match(client.log.at(-1).prompt, /address the findings in the AI review .*T-1\/review\.md/);
  assert.equal(engine.state.gate, GATES.step);
  assert.equal(engine.state.step, 3);

  const repo2 = makeRepo();
  const client2 = new FakeClient(scriptFor(repo2));
  const noReview = new Orchestrator({ client: client2, rules, ticket: "T-1", repo: repo2, review: false });
  noReview.on("permission", (p) => p.respond("once"));
  await noReview.start();
  await noReview.approvePlan();
  await noReview.approveStep();
  await noReview.approveStep();
  assert.equal(noReview.state.gate, GATES.final);
  assert.ok(!client2.log.some((l) => l.agent === "ticket-reviewer"));
  await assert.rejects(() => noReview.fixReviewFindings(), /no AI review/);
});

test("permission requests stay queued on the engine until answered, so a screen opened later can show them", async () => {
  const repo = makeRepo();
  const engine = new Orchestrator({ client: new FakeClient(async () => ""), rules, ticket: "T-1", repo });
  engine.on("permission", () => {}); // e.g. the home screen: notices the request but doesn't answer it
  const decision = engine.decide({ kind: "shell", fullCommandText: "python3 a.py" });
  await new Promise((r) => setImmediate(r));
  assert.equal(engine.pendingPermissions.length, 1);
  assert.equal(engine.pendingPermissions[0].ticket, "T-1");
  engine.pendingPermissions[0].respond("once");
  assert.equal((await decision).kind, "approve-once");
  assert.equal(engine.pendingPermissions.length, 0);
});

test("manual test runs only when asked at the final gate, returns there with results, and 'fix' includes its failures", async () => {
  const repo = makeRepo();
  const client = new FakeClient(scriptFor(repo));
  const engine = new Orchestrator({ client, rules, ticket: "T-1", repo, review: false });
  engine.on("permission", (p) => p.respond("once"));
  await engine.start();
  await assert.rejects(() => engine.runManualTest(), /Not at final-review/);
  await engine.approvePlan();
  await engine.approveStep();
  await engine.approveStep();
  assert.equal(engine.state.gate, GATES.final);
  assert.ok(!client.log.some((l) => l.agent === "ticket-tester"), "never runs unless asked");

  await engine.runManualTest();
  assert.equal(client.log.at(-1).agent, "ticket-tester");
  assert.match(client.log.at(-1).prompt, /T-1\/test\.md/);
  assert.equal(engine.state.gate, GATES.final);
  assert.deepEqual(engine.state.test, { passed: 2, failed: 1, notTested: 0 });
  assert.match(engine.state.lastMessage, /^Tested[\s\S]*AI review & implementer summary[\s\S]*All done/);

  await engine.fixReviewFindings();
  assert.match(client.log.at(-1).prompt, /failed acceptance criteria in the manual test report .*T-1\/test\.md/);
  assert.doesNotMatch(client.log.at(-1).prompt, /AI review/, "no review was run, so only the test failures are sent");
  assert.equal(engine.state.gate, GATES.step);
});

test("gate actions are rejected at the wrong gate", async () => {
  const repo = makeRepo();
  const engine = new Orchestrator({ client: new FakeClient(scriptFor(repo)), rules, ticket: "T-1", repo });
  await engine.start();
  await assert.rejects(() => engine.approveStep(), /Not at step-review/);
  await assert.rejects(() => engine.carryOn(), /Not at final-review/);
});

test("asks are declined when no UI is listening, and 'always' remembers similar commands", async () => {
  const repo = makeRepo();
  const engine = new Orchestrator({ client: new FakeClient(async () => ""), rules, ticket: "T-1", repo });
  const headless = await engine.decide({ kind: "shell", fullCommandText: "python3 a.py" });
  assert.equal(headless.kind, "user-not-available");

  let prompts = 0;
  engine.on("permission", (p) => { prompts++; p.respond(p.kind === "shell" ? "always" : "no"); });
  await engine.decide({ kind: "shell", fullCommandText: "python3 a.py" });
  const second = await engine.decide({ kind: "shell", fullCommandText: "python3 b.py --flag" });
  assert.equal(second.kind, "approve-once");
  assert.equal(prompts, 1);
  const writeOutside = await engine.decide({ kind: "write", fileName: "/etc/hosts" });
  assert.equal(writeOutside.kind, "reject");
  assert.equal(prompts, 2);
});

test("resume continues at the saved gate, and re-runs an interrupted turn", async () => {
  const repo = makeRepo();
  const first = new Orchestrator({ client: new FakeClient(scriptFor(repo)), rules, ticket: "T-1", repo, quick: true });
  await first.start();

  const client = new FakeClient(scriptFor(repo));
  const resumed = new Orchestrator({ client, rules, ticket: "T-1", repo });
  await resumed.start();
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.state.gate, GATES.plan);
  assert.equal(client.log.length, 0, "no model call when resuming at a gate");

  saveState(repo, { ...resumed.state, gate: null, busy: true, pending: resumed.planTurn("Plan Jira ticket T-1.") });
  const client2 = new FakeClient(scriptFor(repo));
  const afterCrash = new Orchestrator({ client: client2, rules, ticket: "T-1", repo });
  await afterCrash.start();
  assert.equal(client2.log.length, 1);
  assert.equal(afterCrash.state.gate, GATES.plan);

  const fresh = new Orchestrator({ client: new FakeClient(scriptFor(repo)), rules, ticket: "T-1", repo, resume: false });
  assert.equal(fresh.state.gate, null);
  assert.ok(existsSync(join(repo, ".jarvis", "T-1", "jarvis.json")));
  assert.equal(sh(repo, "check-ignore", ".jarvis/T-1/jarvis.json"), ".jarvis/T-1/jarvis.json", ".jarvis is git-ignored");
});

test("a session error ends the turn at an error gate; quitting mid-turn keeps it pending for resume", async () => {
  const repo = makeRepo();
  const erroring = new FakeClient(async () => "");
  erroring.createSession = async (config) => {
    const s = await FakeClient.prototype.createSession.call(erroring, config);
    s.send = async () => queueMicrotask(() => s.emit("session.error", { data: { message: "model unavailable" } }));
    return s;
  };
  const engine = new Orchestrator({ client: erroring, rules, ticket: "T-1", repo });
  await engine.start();
  assert.equal(engine.state.gate, "error");
  assert.match(engine.state.lastMessage, /model unavailable/);

  const failing = new FakeClient(async () => "");
  failing.createSession = async () => { throw new Error("client stopped"); };
  const quitting = new Orchestrator({ client: failing, rules, ticket: "T-2", repo });
  quitting.shutdown();
  await quitting.start();
  assert.equal(loadState(repo, "T-2").pending?.label, "plan");
});
