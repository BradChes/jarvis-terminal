import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { describeRequest, evaluateRequest } from "./permissions.mjs";
import * as repoFs from "./repo.mjs";
import { defaultGithub, isCopilot, prNumberFromUrl } from "./github.mjs";
import { cleanupPlan, describeCleanupPlan, runCleanup } from "./cleanup.mjs";
import { agentTag, iconSp } from "./identity.mjs";

export const PHASES = ["plan", "implement", "check", "publish", "awaiting-review", "respond", "awaiting-merge", "merged", "closed", "cleaned"];
export const GATES = {
  plan: "plan-review", step: "step-review", final: "final-review",
  reviewTimeout: "review-timeout", feedback: "feedback-review", cleanup: "cleanup",
};
export const MAX_FEEDBACK_ROUNDS = 2;
const CHECK_AGENTS = { review: "ticket-reviewer", test: "ticket-tester" };
// Phases after the PR is published, where Jarvis can look for a merge.
const PUBLISHED = new Set(["awaiting-review", "respond", "awaiting-merge", "done"]);

const STATUS_INSTRUCTIONS = {
  plan: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"plan","branch":"<branch name>","planFile":"<plan file path>","steps":<number of steps>,"warning":<null or "larger-than-quick-plan">}`,
  implement: `When you stop, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"implement","state":"<awaiting-review|finalised|stopped>","step":<current step number>,"totalSteps":<total steps>,"commitMessage":"<proposed commit message or null>","reason":"<why you stopped, or null>"}`,
  review: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"review","verdict":"<looks-good|suggestions|needs-changes>","mustFix":<number of must-fix findings>,"shouldConsider":<number of should-consider findings>,"reviewFile":"<review file path>"}`,
  test: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"test","passed":<number passed>,"failed":<number failed>,"notTested":<number not tested>,"reportFile":"<test report path>","bundleId":"<app bundle id or null>","simulator":"<simulator UDID or null>"}`,
  publish: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"publish","state":"<done|stopped>","prUrl":"<url or null>","prNumber":<number or null>,"copilotRequested":<true|false>,"todos":<number of TODO(author) items>,"reason":"<why you stopped, or null>"}`,
  respond: `When you stop, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"respond","state":"<triaged|applied|stopped>","comments":<number of comments considered>,"fix":<number to fix or fixed>,"decline":<number declined>,"replied":<number of replies posted>,"commit":"<new commit hash or null>","rerequested":<true|false>,"reason":"<why you stopped, or null>"}`,
};

/** One-line, plain-English description of where a ticket is up to (used by `jarvis status` and the home screen). */
export function describeState(s) {
  const pr = s.pr?.number ? `PR #${s.pr.number}` : "PR";
  if (s.busy) return `${iconSp(s.phase === "check" ? "check" : s.phase === "respond" ? "feedback" : s.phase === "publish" ? "publish" : s.phase === "plan" ? "plan" : "build")}working…`;
  if (s.phase === "cleaned") return `${iconSp("done")}${s.prState === "CLOSED" ? "closed" : "merged"} · ${iconSp("cleanup")}cleaned up`;
  if (s.gate === GATES.cleanup) return s.phase === "closed"
    ? `${iconSp("closed")}${pr} closed, not merged · ${iconSp("cleanup")}ready to clean up`
    : `${iconSp("merged")}${pr} merged · ${iconSp("cleanup")}ready to clean up`;
  if (s.gate === GATES.plan) return `${iconSp("plan")}plan ready for approval`;
  if (s.gate === GATES.step) return `${iconSp("build")}step ${s.step}/${s.totalSteps ?? "?"} ready for review`;
  if (s.gate === GATES.final) return `${iconSp("check")}ready for final check`;
  if (s.gate === GATES.feedback) return `${iconSp("feedback")}${pr} · ${s.feedback?.comments ?? "?"} comments to approve`;
  if (s.gate === GATES.reviewTimeout) return `${iconSp("waiting")}${pr} · no review yet`;
  if (s.gate === "stopped") return `${iconSp("stop")}stopped, needs guidance`;
  if (s.gate === "error") return `${iconSp("warn")}error, needs a retry`;
  if (s.pending) return `interrupted during ${s.pending.label} (re-runs on open)`;
  if (s.phase === "awaiting-review") return `${iconSp("waiting")}${pr} · waiting for review`;
  if (s.phase === "awaiting-merge" || s.phase === "done") return `${iconSp("publish")}${pr} open · waiting for merge`;
  return s.phase;
}

/** Split an agent reply into the human-readable text and the trailing JARVIS_STATUS object. */
export function parseStatus(text = "") {
  const matches = [...text.matchAll(/^\s*JARVIS_STATUS:\s*(\{.*\})\s*$/gm)];
  const last = matches.at(-1);
  if (!last) return { text: text.trim(), status: null };
  let status = null;
  try { status = JSON.parse(last[1]); } catch { /* fall back to git inference */ }
  return { text: text.replace(last[0], "").trim(), status };
}

const countTodos = (file) => (existsSync(file) ? (readFileSync(file, "utf8").match(/TODO\(author\)/g) ?? []).length : 0);

const freshState = ({ ticket, repo, quick, review, test }) => ({
  version: 2,
  ticket,
  repo,
  planner: quick ? "ticket-planner-lite" : "ticket-planner",
  phase: "plan",
  gate: null,
  busy: false,
  branch: null,
  planFile: repoFs.planPath(repo, ticket),
  prDraftFile: repoFs.prDraftPath(repo, ticket),
  reviewFile: repoFs.reviewPath(repo, ticket),
  testFile: repoFs.testReportPath(repo, ticket),
  feedbackFile: repoFs.feedbackPath(repo, ticket),
  aiReview: review ?? true,
  autoTest: test ?? true,
  review: null,
  test: null,
  jobs: {},
  reviewMessage: "",
  testMessage: "",
  implementSummary: "",
  testTarget: null,
  step: 0,
  totalSteps: null,
  warning: null,
  pr: null,
  prUrl: null,
  prState: null,
  todos: null,
  round: 0,
  roundStartedAt: null,
  feedback: null,
  lastMessage: "",
  lastStatus: null,
  pending: null,
  sessions: [],
  usage: { calls: 0, cost: 0, inputTokens: 0, outputTokens: 0, byModel: {} },
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

/** State changes for a fresh PR status (shared by the engine and the home screen's background check). */
export function prStatusPatch(state, pr) {
  if (pr.state === "MERGED") return { phase: "merged", gate: GATES.cleanup, prState: "MERGED", mergedAt: pr.mergedAt, prHead: pr.headRefOid };
  if (pr.state === "CLOSED") return { phase: "closed", gate: GATES.cleanup, prState: "CLOSED", prHead: pr.headRefOid };
  return { prState: pr.state, prHead: pr.headRefOid };
}

/**
 * Drives the ticket-to-pr phases with one Copilot session per agent turn (the 🔍 reviewer and 🧪 tester run at the
 * same time on separate sessions). After publishing, Jarvis's own code waits for reviews and spots the merge.
 * Events: "state" (state), "activity" ({ at, kind, text, agent }), "permission" ({ id, agent, text, reason, kind, respond }), "error" (Error).
 */
export class Orchestrator extends EventEmitter {
  /**
   * `review` / `test`: run the AI review / manual test before the final gate (default true; undefined keeps the saved choice).
   * `github`, `cleanupDeps`, `sleep`: replaceable for tests. `pollMs` / `reviewWaitMs`: how often and how long to wait for a review.
   */
  constructor({
    client, rules, ticket, repo, quick = false, resume = true, review, test, now = () => Date.now(),
    github = defaultGithub, cleanupDeps = {}, pollMs = 30_000, reviewWaitMs = 15 * 60_000, sleep,
  }) {
    super();
    this.client = client;
    this.rules = rules;
    this.now = now;
    this.github = github;
    this.cleanupDeps = cleanupDeps;
    this.pollMs = pollMs;
    this.reviewWaitMs = reviewWaitMs;
    this.sleepFn = sleep;
    this.sessionAllow = new Set();
    this.pendingPermissions = [];
    const saved = resume ? repoFs.loadState(repo, ticket) : null;
    this.state = saved ? { ...freshState({ ticket, repo, quick }), ...saved, busy: false } : freshState({ ticket, repo, quick, review, test });
    if (saved && review !== undefined) this.state.aiReview = review;
    if (saved && test !== undefined) this.state.autoTest = test;
    if (saved && quick && saved.phase === "plan" && !saved.gate) this.state.planner = "ticket-planner-lite";
    this.resumed = Boolean(saved);
  }

  update(patch) {
    this.state = { ...this.state, ...patch, updatedAt: new Date().toISOString() };
    repoFs.saveState(this.state.repo, this.state);
    this.emit("state", this.state);
  }

  /** Call before stopping the client: an in-flight turn stays pending and re-runs on resume. */
  shutdown() {
    this.stopping = true;
    this.wake?.();
  }

  activity(kind, text, agent) {
    const entry = { at: this.now(), kind, text, agent };
    this.recentActivity = [...(this.recentActivity ?? []).slice(-199), entry];
    this.emit("activity", entry);
  }

  /** Start, or continue from the saved state (re-running any turn or check that was interrupted). */
  async start() {
    repoFs.ensureNotesDir(this.state.repo);
    this.emit("state", this.state);
    const s = this.state;
    if (s.pending?.phase === "check") {
      this.activity("info", "Resuming the checks that didn't finish");
      return this.runChecks(s.pending.kinds);
    }
    if (s.pending) {
      this.activity("info", "Resuming the interrupted turn");
      return this.runTurn(s.pending);
    }
    if (s.phase === "awaiting-review" && !s.gate) return this.waitForReview();
    if (PUBLISHED.has(s.phase) && !s.gate) {
      this.activity("info", "Checking whether the PR has been merged");
      return this.checkMerge();
    }
    if (s.gate || s.phase === "cleaned") {
      this.activity("info", s.gate ? `Resumed at ${s.gate}` : "This ticket is merged and cleaned up");
      return;
    }
    return this.runTurn(this.planTurn(`Plan Jira ticket ${s.ticket}. Do not run any twg write commands.`));
  }

  // ── Gate actions ──────────────────────────────────────────────────────────

  async approvePlan() {
    this.assertGate(GATES.plan);
    return this.runTurn(this.implementTurn("start"));
  }

  async revisePlan(feedback, { fullReplan = false } = {}) {
    this.assertGate(GATES.plan);
    if (fullReplan) this.update({ planner: "ticket-planner" });
    const prompt = fullReplan
      ? `Re-plan Jira ticket ${this.state.ticket} from scratch, overwriting ${this.state.planFile}. ${feedback ?? ""}`.trim()
      : `Revise the plan for Jira ticket ${this.state.ticket} (plan file ${this.state.planFile}) with this feedback: ${feedback}`;
    return this.runTurn(this.planTurn(prompt));
  }

  async approveStep() {
    this.assertGate(GATES.step);
    return this.runTurn(this.implementTurn(`approve step ${this.state.step}`));
  }

  async reviseStep(feedback) {
    this.assertGate(GATES.step);
    return this.runTurn(this.implementTurn(`revise step ${this.state.step}: ${feedback}`));
  }

  async runRest() {
    this.assertGate(GATES.step);
    return this.runTurn(this.implementTurn(`approve step ${this.state.step}, then run all remaining steps without review`));
  }

  async reviseFinal(feedback) {
    this.assertGate(GATES.final);
    return this.runTurn(this.implementTurn(
      `the user reviewed the finished work and requests changes: ${feedback}. Implement them as an extra step and stop for review`));
  }

  /** Ask the implementer to address the AI review's findings and any manual-test failures as an extra step. */
  async fixReviewFindings() {
    this.assertGate(GATES.final);
    const s = this.state;
    const review = s.review && existsSync(s.reviewFile);
    const test = s.test?.failed > 0 && existsSync(s.testFile);
    if (!review && !test) throw new Error("There are no AI review findings or test failures to act on");
    const parts = [
      review && `the findings in the AI review ${s.reviewFile} (must-fix first, then should-consider where sensible)`,
      test && `the failed acceptance criteria in the manual test report ${s.testFile} (screenshots and steps to reproduce are in it)`,
    ].filter(Boolean);
    return this.reviseFinal(`address ${parts.join(", and ")}`);
  }

  /** Run (or re-run) one check from the final gate: "test" or "review". */
  async rerunCheck(kind) {
    this.assertGate(GATES.final);
    return this.runChecks([kind]);
  }

  /** Kept for the `t` key: re-run the manual test. */
  runManualTest() {
    return this.rerunCheck("test");
  }

  async carryOn() {
    this.assertGate(GATES.final);
    return this.runTurn({
      phase: "publish",
      agent: "ticket-pr-publisher",
      label: "publish",
      prompt: `Publish the pull request for Jira ticket ${this.state.ticket}: ready for review (not a draft), with Copilot requested as a reviewer.

${STATUS_INSTRUCTIONS.publish}`,
    });
  }

  /** No review arrived in time: keep waiting. */
  async keepWaiting() {
    this.assertGate(GATES.reviewTimeout);
    return this.waitForReview();
  }

  /** Stop waiting for (or acting on) reviews; the PR stays open and Jarvis watches for the merge. */
  async skipFeedback() {
    const s = this.state;
    if (s.busy) throw new Error("Jarvis is busy");
    if (s.phase === "awaiting-review" && !s.gate) {
      this.skipRequested = true;
      this.wake?.();
      return;
    }
    if (s.gate !== GATES.reviewTimeout && s.gate !== GATES.feedback) throw new Error("Not waiting for or responding to a review");
    return this.toAwaitingMerge("Skipped responding to reviews");
  }

  async approveFeedback() {
    this.assertGate(GATES.feedback);
    this.update({ actStartedAt: new Date(this.now()).toISOString() });
    return this.runTurn(this.respondTurn("act"));
  }

  async reviseFeedback(feedback) {
    this.assertGate(GATES.feedback);
    return this.runTurn(this.respondTurn("revise", feedback));
  }

  /** 🧹 Remove what was generated for this ticket, uninstall the test build and tidy the branch (after merge or close). */
  async cleanUp() {
    this.assertGate(GATES.cleanup);
    const s = this.state;
    this.update({ busy: true });
    this.activity("phase", "Cleaning up", "jarvis");
    let results;
    try {
      results = runCleanup(s, { state: s.prState, headRefOid: s.prHead }, this.cleanupDeps);
    } finally {
      this.update({ busy: false });
    }
    for (const r of results) this.activity(r.ok ? "allow" : "error", `${r.step}: ${r.detail}`, "jarvis");
    const lines = results.map((r) => `${r.ok ? "✔" : "✖"} ${r.step}: ${r.detail}`).join("\n");
    this.update({ phase: "cleaned", gate: null, cleanedAt: new Date().toISOString(), lastMessage: `${iconSp("cleanup")}Clean-up finished\n\n${lines}` });
    this.activity("gate", "Clean-up finished", "jarvis");
    return results;
  }

  /** What the clean-up checkpoint will do, in plain English. */
  cleanupSummary() {
    return describeCleanupPlan(cleanupPlan(this.state), repoFs.defaultBase(this.state.repo));
  }

  /** Re-run the last turn after a failure or STOP. */
  async retry() {
    const turn = this.state.lastTurn;
    if (!turn) throw new Error("Nothing to retry");
    if (turn.phase === "check") return this.runChecks(turn.kinds);
    return this.runTurn(turn);
  }

  /** Answer a STOP (or error) with guidance and continue the same phase. */
  async respond(guidance) {
    const turn = this.state.lastTurn;
    if (!turn) throw new Error("Nothing to continue");
    if (turn.phase === "implement") return this.runTurn(this.implementTurn(`continue with this guidance from the user: ${guidance}`));
    if (turn.phase === "check") return this.runChecks(turn.kinds);
    return this.runTurn({ ...turn, prompt: `${turn.prompt}\n\nGuidance from the user after you stopped: ${guidance}` });
  }

  assertGate(gate) {
    if (this.state.busy) throw new Error("Jarvis is busy");
    if (this.state.gate !== gate) throw new Error(`Not at ${gate} (currently ${this.state.gate ?? this.state.phase})`);
  }

  // ── Turns ────────────────────────────────────────────────────────────────

  planTurn(prompt) {
    return { phase: "plan", agent: this.state.planner, label: "plan", prompt: `${prompt}\n\n${STATUS_INSTRUCTIONS.plan}` };
  }

  reviewTurn() {
    const s = this.state;
    return {
      phase: "review",
      agent: "ticket-reviewer",
      label: "review",
      prompt: `Review the finished work for Jira ticket ${s.ticket} before it is pushed.
Branch: ${s.branch ?? "(current branch)"}
Plan file: ${s.planFile}
Write the review to: ${s.reviewFile}

${STATUS_INSTRUCTIONS.review}`,
    };
  }

  testTurn() {
    const s = this.state;
    return {
      phase: "test",
      agent: "ticket-tester",
      label: "test",
      prompt: `Manually test the finished work for Jira ticket ${s.ticket} in the iOS Simulator.
Branch: ${s.branch ?? "(current branch)"}
Plan file: ${s.planFile}
Write the report to: ${s.testFile}

${STATUS_INSTRUCTIONS.test}`,
    };
  }

  implementTurn(instruction) {
    const s = this.state;
    return {
      phase: "implement",
      agent: "ticket-implementer",
      label: instruction.startsWith("start") ? "implement-start" : `implement-step-${s.step || 1}`,
      prompt: `Implement the approved plan for Jira ticket ${s.ticket}.
Instruction: ${instruction}.
Branch: ${s.branch ?? "(use the branch name from the plan)"}
Plan file: ${s.planFile}

${STATUS_INSTRUCTIONS.implement}`,
    };
  }

  respondTurn(mode, feedback) {
    const s = this.state;
    const rerequest = s.round < MAX_FEEDBACK_ROUNDS;
    const instruction = {
      triage: `Triage round ${s.round}: read the review comments, review summaries and PR conversation comments that haven't been answered yet (new since ${s.roundStartedAt ?? "the PR was opened"}), from Copilot and from people. Write your proposal to the feedback file. Do not change code, push, or reply yet.`,
      revise: `Revise your triage in the feedback file with this feedback from the user: ${feedback}. Do not change code, push, or reply yet.`,
      act: `The user approved the triage in the feedback file. Apply it for round ${s.round}: make the agreed fixes as one commit, run the plan's build, tests and linter, push, reply to every comment, and resolve the threads you fixed. ${rerequest
        ? "Then request a new review from Copilot."
        : `Do not request another Copilot review (round limit of ${MAX_FEEDBACK_ROUNDS} reached).`}`,
    }[mode];
    return {
      phase: "respond",
      agent: "ticket-responder",
      label: `respond-${mode}-${s.round}`,
      mode,
      prompt: `Respond to pull request feedback for Jira ticket ${s.ticket}.
Mode: ${mode}
Instruction: ${instruction}
Pull request: #${s.pr?.number ?? "?"} ${s.pr?.url ?? ""}
Branch: ${s.branch ?? "(current branch)"}
Plan file: ${s.planFile}
Feedback file: ${s.feedbackFile}

${STATUS_INSTRUCTIONS.respond}`,
    };
  }

  async runTurn(turn) {
    this.update({ phase: turn.phase === "review" || turn.phase === "test" ? "check" : turn.phase, gate: null, busy: true, pending: turn, lastTurn: turn });
    this.activity("phase", `${agentTag(turn.agent)}: ${turn.label}`, turn.agent);
    let reply = "";
    try {
      reply = await this.runAgent(turn);
    } catch (error) {
      if (this.stopping) return; // keep `pending` so the turn re-runs on resume
      this.update({ busy: false, pending: null, gate: "error", lastMessage: `⚠️ ${error.message}` });
      this.activity("error", error.message, turn.agent);
      if (this.listenerCount("error") > 0) this.emit("error", error);
      return;
    }
    const { text, status } = parseStatus(reply);
    this.update({ busy: false, pending: null, lastMessage: text, lastStatus: status });
    return this.afterTurn(turn, status);
  }

  // ── 🔍 + 🧪 checks, in parallel ─────────────────────────────────────────

  /** The checks to run after the build: the AI review and the manual test, unless switched off. */
  checkKinds() {
    return [this.state.aiReview && "review", this.state.autoTest && "test"].filter(Boolean);
  }

  async runChecks(kinds = this.checkKinds()) {
    if (kinds.length === 0) return this.enterFinalGate();
    const jobs = { ...this.state.jobs };
    for (const k of kinds) jobs[k] = "running";
    const patch = { phase: "check", gate: null, busy: true, jobs, pending: { phase: "check", label: "check", kinds }, lastTurn: { phase: "check", kinds } };
    if (kinds.includes("review")) Object.assign(patch, { review: null, reviewMessage: "" });
    if (kinds.includes("test")) Object.assign(patch, { test: null, testMessage: "" });
    this.update(patch);
    this.activity("phase", kinds.map((k) => agentTag(CHECK_AGENTS[k])).join(" + ") + (kinds.length > 1 ? " running at the same time" : ""));
    await Promise.all(kinds.map((k) => this.runCheckJob(k)));
    if (this.stopping) return;
    this.update({ busy: false, pending: null });
    return this.enterFinalGate();
  }

  async runCheckJob(kind) {
    const turn = kind === "review" ? this.reviewTurn() : this.testTurn();
    let reply;
    try {
      reply = await this.runAgent(turn);
    } catch (error) {
      if (this.stopping) return;
      this.update({ jobs: { ...this.state.jobs, [kind]: "failed" } });
      this.activity("error", `${kind === "review" ? "Review" : "Test"} failed: ${error.message}`, turn.agent);
      return;
    }
    const { text, status } = parseStatus(reply);
    const remaining = (this.state.pending?.kinds ?? []).filter((k) => k !== kind);
    const pending = remaining.length ? { ...this.state.pending, kinds: remaining } : this.state.pending;
    if (kind === "review") {
      const review = { verdict: status?.verdict ?? null, mustFix: status?.mustFix ?? null, shouldConsider: status?.shouldConsider ?? null };
      const message = text || (existsSync(this.state.reviewFile) ? readFileSync(this.state.reviewFile, "utf8") : "");
      this.update({ review, reviewMessage: message, jobs: { ...this.state.jobs, review: "done" }, pending });
      this.activity("info", `Review finished: ${review.mustFix ? `${review.mustFix} must-fix` : "no must-fix findings"}`, turn.agent);
    } else {
      const test = { passed: status?.passed ?? null, failed: status?.failed ?? null, notTested: status?.notTested ?? null };
      const message = text || (existsSync(this.state.testFile) ? readFileSync(this.state.testFile, "utf8") : "");
      const testTarget = status?.bundleId && status?.simulator ? { bundleId: status.bundleId, simulator: status.simulator } : this.state.testTarget;
      try { repoFs.pruneTestRuns(this.state.repo, this.state.ticket); } catch { /* best effort */ }
      this.update({ test, testMessage: message, testTarget, jobs: { ...this.state.jobs, test: "done" }, pending });
      this.activity("info", `Test finished: ${test.passed ?? 0} passed${test.failed ? `, ${test.failed} failed` : ""}${test.notTested ? `, ${test.notTested} not tested` : ""}`, turn.agent);
    }
  }

  enterFinalGate() {
    const s = this.state;
    const sections = [
      s.reviewMessage && `${iconSp("review")}AI review\n\n${s.reviewMessage}`,
      s.testMessage && `${iconSp("test")}Manual test\n\n${s.testMessage}`,
      s.jobs?.review === "failed" && `${iconSp("warn")}The AI review didn't finish. Press v to run it again.`,
      s.jobs?.test === "failed" && `${iconSp("warn")}The manual test didn't finish. Press t to run it again.`,
      s.implementSummary && `${iconSp("build")}Implementer summary\n\n${s.implementSummary}`,
    ].filter(Boolean);
    const todos = countTodos(s.prDraftFile);
    this.update({ phase: "implement", gate: GATES.final, todos, lastMessage: sections.join("\n\n─────────────────────────────\n\n") });
    const bits = [
      s.review && (s.review.mustFix ? `${s.review.mustFix} must-fix` : "review looks good"),
      s.test && `${s.test.passed ?? 0} passed${s.test.failed ? `, ${s.test.failed} failed` : ""}`,
    ].filter(Boolean);
    this.activity("gate", `Ready for a final look before anything is pushed${bits.length ? ` (${bits.join(" · ")})` : ""}`);
  }

  // ── After publishing: ⏳ wait for reviews, 💬 respond, 🔀 spot the merge ──

  sleep(ms) {
    if (this.sleepFn) return this.sleepFn(ms);
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => { clearTimeout(timer); resolve(); };
    });
  }

  /** Jarvis's own code (no AI) checks the PR until a new review arrives, it's merged or closed, or time runs out. */
  async waitForReview() {
    const s = this.state;
    const deadline = this.now() + this.reviewWaitMs;
    this.skipRequested = false;
    this.update({ phase: "awaiting-review", gate: null, busy: false, waitingUntil: new Date(deadline).toISOString() });
    this.activity("info", `${iconSp("waiting")}Waiting for a review on PR #${s.pr?.number}`, "copilot");
    while (!this.stopping) {
      let pr = null;
      try { pr = await this.github.prStatus(s.repo, s.pr?.number); } catch (error) { this.activity("error", `Couldn't check the PR: ${error.message}`); }
      if (pr) {
        if (pr.state !== "OPEN") return this.onPrFinished(pr);
        const since = Date.parse(this.state.roundStartedAt ?? 0);
        // Replies the responder posts show up as reviews by the PR's author, so they never start a round.
        const fresh = pr.reviews.filter((r) => Date.parse(r.submittedAt) > since && r.author !== pr.author);
        if (fresh.length) {
          const who = [...new Set(fresh.map((r) => (isCopilot(r.author) ? agentTag("copilot") : `👤 ${r.author}`)))].join(", ");
          this.activity("gate", `New review from ${who}`, fresh.some((r) => isCopilot(r.author)) ? "copilot" : undefined);
          this.update({ reviewers: [...new Set(fresh.map((r) => r.author))] });
          return this.runTurn(this.respondTurn("triage"));
        }
      }
      if (this.skipRequested) return this.toAwaitingMerge("Stopped waiting for a review");
      if (this.now() >= deadline) {
        this.update({ gate: GATES.reviewTimeout });
        this.activity("gate", `No review on PR #${s.pr?.number} yet`, "copilot");
        return;
      }
      await this.sleep(this.pollMs);
    }
  }

  async toAwaitingMerge(why) {
    this.update({ phase: "awaiting-merge", gate: null, busy: false });
    this.activity("gate", `${why}. PR #${this.state.pr?.number} is open; Jarvis will offer to clean up once it's merged`);
    return this.checkMerge();
  }

  onPrFinished(pr) {
    this.update(prStatusPatch(this.state, pr));
    this.activity("gate", pr.state === "MERGED"
      ? `${iconSp("merged")}PR #${pr.number} was merged · ${iconSp("cleanup")}ready to clean up`
      : `${iconSp("closed")}PR #${pr.number} was closed without merging · ${iconSp("cleanup")}clean up available`);
  }

  /** Look at the PR once; if it's been merged or closed, move to the clean-up checkpoint. */
  async checkMerge() {
    const s = this.state;
    if (s.busy || !PUBLISHED.has(s.phase) || !(s.pr?.number || s.prUrl)) return;
    let pr;
    try { pr = await this.github.prStatus(s.repo, s.pr?.number ?? prNumberFromUrl(s.prUrl)); } catch { return; }
    if (pr.state !== "OPEN") return this.onPrFinished(pr);
    this.update(prStatusPatch(this.state, pr));
  }

  afterTurn(turn, status) {
    const s = this.state;
    if (turn.phase === "plan") {
      this.update({
        gate: GATES.plan,
        branch: status?.branch ?? s.branch,
        totalSteps: status?.steps ?? s.totalSteps,
        warning: status?.warning ?? null,
        planFile: status?.planFile && existsSync(status.planFile) ? status.planFile : s.planFile,
      });
      this.activity("gate", "The plan is ready for your approval", turn.agent);
      return;
    }
    if (turn.phase === "implement") {
      const inferred = status?.state ?? (repoFs.hasStaged(s.repo) ? "awaiting-review" : existsSync(s.prDraftFile) ? "finalised" : "stopped");
      const branch = repoFs.currentBranch(s.repo) || s.branch;
      const patch = { branch, step: status?.step ?? s.step, totalSteps: status?.totalSteps ?? s.totalSteps };
      if (inferred === "awaiting-review") {
        this.update({ ...patch, gate: GATES.step });
        this.activity("gate", `Step ${patch.step} of ${patch.totalSteps ?? "?"} is ready for your review`, turn.agent);
      } else if (inferred === "finalised") {
        this.update({ ...patch, implementSummary: this.state.lastMessage, jobs: {}, review: null, test: null, reviewMessage: "", testMessage: "" });
        return this.runChecks();
      } else {
        this.update({ ...patch, gate: "stopped" });
        this.activity("error", `The implementer stopped${status?.reason ? `: ${status.reason}` : ""}`, turn.agent);
      }
      return;
    }
    if (turn.phase === "publish") {
      const number = status?.prNumber ?? prNumberFromUrl(status?.prUrl);
      if ((status?.state === "done" || status?.prUrl) && number) {
        const now = new Date(this.now()).toISOString();
        this.update({
          pr: { number, url: status.prUrl ?? null }, prUrl: status.prUrl ?? null, todos: status?.todos ?? null,
          copilotRequested: status?.copilotRequested ?? null, round: 1, roundStartedAt: now, prState: "OPEN",
        });
        this.activity("gate", `Pull request #${number} opened for review${status?.copilotRequested ? ` · ${agentTag("copilot")} requested` : ""}`, turn.agent);
        return this.waitForReview();
      }
      this.update({ gate: "stopped" });
      this.activity("error", `The publisher stopped${status?.reason ? `: ${status.reason}` : ""}`, turn.agent);
      return;
    }
    if (turn.phase === "respond") {
      if (status?.state === "triaged" || (turn.mode !== "act" && status?.state !== "stopped")) {
        const feedback = { comments: status?.comments ?? null, fix: status?.fix ?? null, decline: status?.decline ?? null };
        if (feedback.comments === 0) return this.toAwaitingMerge("The review had no comments to act on");
        this.update({ feedback, gate: GATES.feedback, phase: "respond" });
        this.activity("gate", `${feedback.comments ?? "?"} comments: ${feedback.fix ?? "?"} to fix, ${feedback.decline ?? "?"} to decline. Approve before anything is pushed or replied`, turn.agent);
        return;
      }
      if (status?.state === "applied") {
        this.update({ feedback: { ...s.feedback, applied: true, replied: status.replied ?? null, commit: status.commit ?? null } });
        this.activity("info", `Round ${s.round}: ${status.fix ?? 0} fixed, ${status.decline ?? 0} declined, ${status.replied ?? 0} replies posted`, turn.agent);
        if (status.rerequested && s.round < MAX_FEEDBACK_ROUNDS) {
          this.update({ round: s.round + 1, roundStartedAt: s.actStartedAt ?? new Date(this.now()).toISOString() });
          return this.waitForReview();
        }
        return this.toAwaitingMerge(s.round >= MAX_FEEDBACK_ROUNDS ? `Finished ${MAX_FEEDBACK_ROUNDS} review rounds` : "Review feedback handled");
      }
      this.update({ gate: "stopped" });
      this.activity("error", `The responder stopped${status?.reason ? `: ${status.reason}` : ""}`, turn.agent);
    }
  }

  /** Run one turn on a fresh session with the given custom agent and return its final message. */
  async runAgent({ agent, label, prompt }) {
    const s = this.state;
    const sessionId = `jarvis-${s.ticket}-${label}-${this.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const session = await this.client.createSession({
      sessionId,
      workingDirectory: s.repo,
      enableConfigDiscovery: true,
      onPermissionRequest: (request) => this.decide(request, agent),
    });
    // Read the latest sessions list: other checks may have added theirs while this one was starting.
    this.update({ sessions: [...this.state.sessions, { id: sessionId, agent, label, at: new Date().toISOString() }] });
    const off = this.attach(session, agent);
    try {
      await session.rpc.agent.select({ name: agent });
      let last = "";
      session.on("assistant.message", (e) => { if (e.data?.content) last = e.data.content; });
      let failure = null;
      const idle = new Promise((resolve) => {
        session.on("session.idle", resolve);
        session.on("session.error", (e) => { failure = new Error(e.data?.message ?? "session error"); resolve(); });
      });
      await session.send({ prompt });
      await idle;
      if (failure && !last) throw failure;
      return last;
    } finally {
      off();
      await session.disconnect();
    }
  }

  attach(session, agent) {
    let active = true;
    session.on("tool.execution_start", (e) => {
      if (!active) return;
      const a = e.data?.arguments ?? {};
      const detail = String(a.command ?? a.path ?? a.pattern ?? a.description ?? "").split("\n")[0];
      this.activity("tool", `${e.data?.toolName}${detail ? ` ${detail}` : ""}`, agent);
    });
    session.on("skill.invoked", (e) => active && this.activity("skill", `skill ${e.data?.name ?? e.data?.skillName ?? ""}`, agent));
    session.on("assistant.usage", (e) => {
      if (!active) return;
      const d = e.data ?? {};
      const u = this.state.usage;
      const byModel = { ...u.byModel, [d.model]: (u.byModel[d.model] ?? 0) + 1 };
      this.update({
        usage: {
          calls: u.calls + 1,
          cost: u.cost + (d.cost ?? 0),
          inputTokens: u.inputTokens + (d.inputTokens ?? 0),
          outputTokens: u.outputTokens + (d.outputTokens ?? 0),
          byModel,
        },
      });
    });
    return () => { active = false; };
  }

  // ── Permissions ──────────────────────────────────────────────────────────

  async decide(request, agent) {
    const text = describeRequest(request).split("\n")[0];
    const verdict = evaluateRequest(this.rules, request, this.state.repo);
    const remembered = request.kind === "shell" && this.sessionAllow.has(this.similarKey(request));
    if (verdict.decision === "allow" || (verdict.decision === "ask" && remembered)) {
      this.activity("allow", text, agent);
      return { kind: "approve-once" };
    }
    if (verdict.decision === "deny") {
      this.activity("deny", `${text} (${verdict.reason})`, agent);
      return { kind: "reject", feedback: `Blocked by the user's safety rules: ${verdict.reason}. Do not try to work around this.` };
    }
    if (this.listenerCount("permission") === 0) {
      this.activity("deny", `${text} (needs approval, nobody available)`, agent);
      return { kind: "user-not-available" };
    }
    // Kept on the engine until answered, so a screen opened later (e.g. from the home screen) can still show it.
    const answer = await new Promise((resolve) => {
      const prompt = { id: `${this.now()}-${Math.random()}`, ticket: this.state.ticket, agent, kind: request.kind, text, reason: verdict.reason };
      prompt.respond = (value) => {
        this.pendingPermissions = this.pendingPermissions.filter((p) => p !== prompt);
        resolve(value);
      };
      this.pendingPermissions = [...this.pendingPermissions, prompt];
      this.emit("permission", prompt);
    });
    if (answer === "always" && request.kind === "shell") this.sessionAllow.add(this.similarKey(request));
    const allowed = answer === "once" || answer === "always";
    this.activity(allowed ? "allow" : "deny", `${text} (${allowed ? "you allowed" : "you declined"})`, agent);
    return allowed ? { kind: "approve-once" } : { kind: "reject", feedback: "The user declined this command." };
  }

  /** "Allow similar for this run" key: the command plus its subcommand (not file names or flags), per segment. */
  similarKey(request) {
    const segments = request.commandSegments?.map((x) => x.fullCommandText) ?? [request.fullCommandText ?? ""];
    return segments
      .map((x) => {
        const [cmd, sub] = x.trim().split(/\s+/);
        return sub && !/^-|[./]/.test(sub) ? `${cmd} ${sub}` : cmd;
      })
      .join(" && ");
  }

  planText() {
    return existsSync(this.state.planFile) ? readFileSync(this.state.planFile, "utf8") : null;
  }

  testText() {
    return existsSync(this.state.testFile) ? readFileSync(this.state.testFile, "utf8") : null;
  }

  reviewText() {
    return existsSync(this.state.reviewFile) ? readFileSync(this.state.reviewFile, "utf8") : null;
  }

  feedbackText() {
    return existsSync(this.state.feedbackFile) ? readFileSync(this.state.feedbackFile, "utf8") : null;
  }

  prDraftText() {
    return existsSync(this.state.prDraftFile) ? readFileSync(this.state.prDraftFile, "utf8") : null;
  }
}
