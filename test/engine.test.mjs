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

/** A stand-in for GitHub: each prStatus call returns the next queued status (the last one repeats). */
function fakeGithub(statuses) {
  const calls = [];
  return {
    calls,
    async prStatus(repo, number) {
      calls.push(number);
      return statuses.length > 1 ? statuses.shift() : statuses[0];
    },
  };
}
const pr = (state, reviews = [], extra = {}) => ({ number: 7, url: "https://example/pull/7", state, author: "me", mergedAt: null, headRefOid: "abc", reviews, ...extra });
const review = (author, minutesFromNow = 1) => ({ author, state: "COMMENTED", submittedAt: new Date(Date.now() + minutesFromNow * 60_000).toISOString() });
const fast = { pollMs: 0, sleep: async () => {} };

/** Simulates the real agents closely enough to exercise every gate. */
function scriptFor(repo, seen = {}) {
  let testerStarted;
  const testerRunning = new Promise((resolve) => { testerStarted = resolve; });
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
      // If the checks ran one after the other, the tester would not have started yet.
      seen.testerRanAlongside = await Promise.race([testerRunning.then(() => true), new Promise((r) => setTimeout(() => r(false), 300))]);
      writeFileSync(join(repo, ".jarvis", "T-1", "review.md"), "# AI review: T-1\n**Verdict:** Needs changes\n");
      return `Review: 1 must-fix${status({ phase: "review", verdict: "needs-changes", mustFix: 1, shouldConsider: 2, reviewFile: null })}`;
    }
    if (agent === "ticket-implementer" && prompt.includes("address the findings in the AI review")) {
      stage(3);
      return `Fixed review findings${status({ phase: "implement", state: "awaiting-review", step: 3, totalSteps: 3 })}`;
    }
    if (agent === "ticket-tester") {
      testerStarted();
      await new Promise((r) => setTimeout(r, 20));
      writeFileSync(join(repo, ".jarvis", "T-1", "test.md"), "# Manual test: T-1\n**Result:** 2 passed · 1 failed · 0 not tested\n");
      return `Tested${status({ phase: "test", passed: 2, failed: 1, notTested: 0, reportFile: null, bundleId: "com.example.app", simulator: "SIM-1" })}`;
    }
    if (agent === "ticket-implementer" && prompt.includes("manual test report")) {
      stage(4);
      return `Fixed${status({ phase: "implement", state: "awaiting-review", step: 4, totalSteps: 4 })}`;
    }
    if (agent === "ticket-pr-publisher") {
      return `Opened${status({ phase: "publish", state: "done", prUrl: "https://example/pull/7", prNumber: 7, copilotRequested: true, todos: 0 })}`;
    }
    if (agent === "ticket-responder") {
      const round = Number(prompt.match(/round (\d+)/)?.[1]);
      if (prompt.includes("Mode: triage")) {
        const comments = seen.noComments ? 0 : 3;
        return `Triaged round ${round}${status({ phase: "respond", state: "triaged", comments, fix: 2, decline: 1, replied: 0, commit: null, rerequested: false })}`;
      }
      if (prompt.includes("Mode: revise")) {
        return `Revised${status({ phase: "respond", state: "triaged", comments: 3, fix: 1, decline: 2, replied: 0, commit: null, rerequested: false })}`;
      }
      if (prompt.includes("Mode: act")) {
        const rerequest = prompt.includes("Then request a new review from Copilot");
        return `Applied round ${round}${status({ phase: "respond", state: "applied", comments: 3, fix: 2, decline: 1, replied: 3, commit: "f00d", rerequested: rerequest })}`;
      }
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

test("runs plan → steps → 🔍+🧪 checks in parallel → final check → ready PR → 💬 two feedback rounds → merge → 🧹 clean-up", async () => {
  const repo = makeRepo();
  const seen = {};
  const client = new FakeClient(scriptFor(repo, seen));
  const github = fakeGithub([
    pr("OPEN"), pr("OPEN", [review("copilot-pull-request-reviewer")]),      // round 1: nothing yet, then Copilot's review
    pr("OPEN", [review("me", 2)]),                                               // round 2: the responder's own replies count as a review by the PR author
    pr("OPEN", [review("me", 2), review("copilot-pull-request-reviewer", 2), review("alice", 3)]), // then newer reviews from Copilot and a person
    pr("OPEN", [review("alice", 3)]),                                             // merge check after the rounds
    pr("MERGED", [], { headRefOid: "abc", mergedAt: "2026-12-01T10:00:00Z" }),
  ]);
  const simctlCalls = [];
  const engine = new Orchestrator({
    client, rules, ticket: "T-1", repo, quick: true, github, ...fast,
    cleanupDeps: { simctl: (args) => { simctlCalls.push(args.join(" ")); return args[0] === "list" ? JSON.stringify({ devices: {} }) : ""; } },
  });
  const asked = [];
  engine.on("permission", (p) => { asked.push(`${p.agent}: ${p.text}`); p.respond("once"); });

  await engine.start();
  assert.equal(engine.state.gate, GATES.plan);
  assert.equal(engine.state.branch, "feat/T-1/thing");
  assert.equal(client.log[0].agent, "ticket-planner-lite");
  assert.equal(client.log[0].cwd, repo);

  await engine.approvePlan();
  assert.equal(engine.state.gate, GATES.step);
  assert.match(client.log[1].prompt, /Instruction: start\./);
  const d = client.sessions[1].decisions;
  assert.equal(d.denied.kind, "reject");
  assert.equal(d.asked.kind, "approve-once");
  assert.equal(d.allowed.kind, "approve-once");
  assert.deepEqual(asked, ["ticket-implementer: python3 tool.py"], "permission prompts say which agent is asking");

  await engine.approveStep();
  await engine.reviseStep("rename the file");
  assert.match(client.log.at(-1).prompt, /revise step 2: rename the file/);

  await engine.approveStep();
  assert.equal(engine.state.gate, GATES.final, "inferred from the PR draft when the status line is missing");
  assert.equal(seen.testerRanAlongside, true, "the reviewer and tester ran at the same time");
  assert.deepEqual(client.log.slice(-2).map((l) => l.agent).sort(), ["ticket-reviewer", "ticket-tester"]);
  assert.deepEqual(engine.state.jobs, { review: "done", test: "done" });
  assert.deepEqual(engine.state.review, { verdict: "needs-changes", mustFix: 1, shouldConsider: 2 });
  assert.deepEqual(engine.state.test, { passed: 2, failed: 1, notTested: 0 });
  assert.deepEqual(engine.state.testTarget, { bundleId: "com.example.app", simulator: "SIM-1" });
  assert.match(engine.state.lastMessage, /AI review[\s\S]*Review: 1 must-fix[\s\S]*Manual test[\s\S]*Tested[\s\S]*Implementer summary[\s\S]*All done/);

  await engine.carryOn();
  assert.match(client.log.find((l) => l.agent === "ticket-pr-publisher").prompt, /ready for review \(not a draft\), with Copilot requested/);
  // Round 1 → feedback gate.
  assert.equal(engine.state.gate, GATES.feedback);
  assert.deepEqual(engine.state.pr, { number: 7, url: "https://example/pull/7" });
  assert.equal(engine.state.round, 1);
  assert.deepEqual(engine.state.feedback, { comments: 3, fix: 2, decline: 1 });
  assert.match(client.log.at(-1).prompt, /Mode: triage/);
  assert.ok(!client.log.some((l) => /Mode: act/.test(l.prompt)), "nothing is pushed or replied before approval");

  await engine.reviseFeedback("decline #2 too");
  assert.match(client.log.at(-1).prompt, /Mode: revise[\s\S]*decline #2 too/);
  assert.equal(engine.state.gate, GATES.feedback);

  await engine.approveFeedback();
  assert.match(client.log.find((l) => /Mode: act/.test(l.prompt)).prompt, /Then request a new review from Copilot/);
  // Round 2: a newer review arrives → triage → gate again.
  assert.equal(engine.state.round, 2);
  assert.equal(engine.state.gate, GATES.feedback);
  assert.deepEqual(engine.state.reviewers, ["copilot-pull-request-reviewer", "alice"], "the PR author's own replies don't start a round");
  await engine.approveFeedback();
  assert.match(client.log.at(-1).prompt, /Do not request another Copilot review \(round limit of 2 reached\)/);
  assert.equal(engine.state.phase, "awaiting-merge");

  await engine.checkMerge();
  assert.equal(engine.state.phase, "merged");
  assert.equal(engine.state.gate, GATES.cleanup);
  assert.equal(engine.state.usage.calls, client.log.length);
  assert.ok(new Set(client.log.map((l) => l.sessionId)).size === client.log.length, "fresh session per turn");

  writeFileSync(join(repo, ".jarvis", "T-1", "big.bin"), "x".repeat(1000));
  await engine.cleanUp();
  assert.equal(engine.state.phase, "cleaned");
  assert.ok(!existsSync(join(repo, ".jarvis", "T-1", "big.bin")), "generated files removed");
  assert.ok(existsSync(join(repo, ".jarvis", "T-1", "review.md")) && existsSync(join(repo, ".jarvis", "T-1", "jarvis.json")), "notes kept");
  assert.deepEqual(simctlCalls, ["list devices -j"], "simulator gone, so nothing to uninstall");
  assert.equal(sh(repo, "status", "--porcelain"), "", ".jarvis state is git-ignored");
});

test("'f' sends both the review and the failed tests to the implementer; --no-review --no-test go straight to the final gate", async () => {
  const repo = makeRepo();
  const client = new FakeClient(scriptFor(repo));
  const engine = new Orchestrator({ client, rules, ticket: "T-1", repo, ...fast });
  engine.on("permission", (p) => p.respond("once"));
  await engine.start();
  await engine.approvePlan();
  await engine.approveStep();
  await engine.approveStep();
  assert.equal(engine.state.gate, GATES.final);
  await engine.fixReviewFindings();
  const prompt = client.log.at(-1).prompt;
  assert.equal(client.log.at(-1).agent, "ticket-implementer");
  assert.match(prompt, /findings in the AI review .*T-1\/review\.md/);
  assert.match(prompt, /failed acceptance criteria in the manual test report .*T-1\/test\.md/);
  assert.equal(engine.state.gate, GATES.step);

  const repo2 = makeRepo();
  const client2 = new FakeClient(scriptFor(repo2));
  const none = new Orchestrator({ client: client2, rules, ticket: "T-1", repo: repo2, review: false, test: false });
  none.on("permission", (p) => p.respond("once"));
  await none.start();
  await none.approvePlan();
  await none.approveStep();
  await none.approveStep();
  assert.equal(none.state.gate, GATES.final);
  assert.ok(!client2.log.some((l) => l.agent === "ticket-reviewer" || l.agent === "ticket-tester"));
  await assert.rejects(() => none.fixReviewFindings(), /no AI review findings or test failures/);
  await none.rerunCheck("test");
  assert.equal(client2.log.at(-1).agent, "ticket-tester", "t runs the test on demand");
  assert.equal(none.state.gate, GATES.final);
});

test("resuming re-runs only the check that didn't finish", async () => {
  const repo = makeRepo();
  const first = new Orchestrator({ client: new FakeClient(scriptFor(repo)), rules, ticket: "T-1", repo });
  saveState(repo, {
    ...first.state, phase: "check", busy: true, jobs: { review: "done", test: "running" },
    review: { verdict: "looks-good", mustFix: 0, shouldConsider: 0 }, reviewMessage: "Earlier review",
    pending: { phase: "check", label: "check", kinds: ["test"] },
  });
  const client = new FakeClient(scriptFor(repo));
  const resumed = new Orchestrator({ client, rules, ticket: "T-1", repo });
  await resumed.start();
  assert.deepEqual(client.log.map((l) => l.agent), ["ticket-tester"]);
  assert.equal(resumed.state.gate, GATES.final);
  assert.match(resumed.state.lastMessage, /Earlier review[\s\S]*Tested/);
});

test("no review in time: keep waiting or stop; no comments skips the gate; a closed PR offers clean-up but keeps the branch", async () => {
  const repo = makeRepo();
  const github = fakeGithub([pr("OPEN")]);
  const engine = new Orchestrator({ client: new FakeClient(scriptFor(repo)), rules, ticket: "T-1", repo, github, ...fast, reviewWaitMs: 0 });
  engine.update({ phase: "awaiting-review", pr: { number: 7 }, round: 1, roundStartedAt: new Date().toISOString(), branch: "feat/T-1/thing" });
  await engine.waitForReview();
  assert.equal(engine.state.gate, GATES.reviewTimeout);
  await engine.skipFeedback();
  assert.equal(engine.state.phase, "awaiting-merge");

  const seen = { noComments: true };
  const github2 = fakeGithub([pr("OPEN", [review("copilot-pull-request-reviewer")]), pr("CLOSED")]);
  const quiet = new Orchestrator({ client: new FakeClient(scriptFor(repo, seen)), rules, ticket: "T-2", repo, github: github2, ...fast });
  quiet.update({ phase: "awaiting-review", pr: { number: 7 }, round: 1, roundStartedAt: new Date().toISOString(), branch: "feat/T-1/thing" });
  await quiet.waitForReview();
  assert.equal(quiet.state.phase, "closed", "no comments → straight on to watching for the merge, which finds it closed");
  assert.equal(quiet.state.gate, GATES.cleanup);
  const results = await quiet.cleanUp();
  assert.match(results.find((r) => r.step === "branch").detail, /kept .*wasn't merged/);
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
