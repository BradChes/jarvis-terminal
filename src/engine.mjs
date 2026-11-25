import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { describeRequest, evaluateRequest } from "./permissions.mjs";
import * as repoFs from "./repo.mjs";

export const PHASES = ["plan", "implement", "review", "test", "publish"];
export const GATES = { plan: "plan-review", step: "step-review", final: "final-review" };

const STATUS_INSTRUCTIONS = {
  plan: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"plan","branch":"<branch name>","planFile":"<plan file path>","steps":<number of steps>,"warning":<null or "larger-than-quick-plan">}`,
  implement: `When you stop, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"implement","state":"<awaiting-review|finalised|stopped>","step":<current step number>,"totalSteps":<total steps>,"commitMessage":"<proposed commit message or null>","reason":"<why you stopped, or null>"}`,
  review: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"review","verdict":"<looks-good|suggestions|needs-changes>","mustFix":<number of must-fix findings>,"shouldConsider":<number of should-consider findings>,"reviewFile":"<review file path>"}`,
  test: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"test","passed":<number passed>,"failed":<number failed>,"notTested":<number not tested>,"reportFile":"<test report path>"}`,
  publish: `When you finish, end your final message with exactly one line:
JARVIS_STATUS: {"phase":"publish","state":"<done|stopped>","prUrl":"<url or null>","todos":<number of TODO(author) items>,"reason":"<why you stopped, or null>"}`,
};

/** One-line, plain-English description of where a ticket is up to (used by `jarvis status` and the home screen). */
export function describeState(s) {
  if (s.busy) return "working…";
  if (s.phase === "done") return `done · ${s.prUrl ?? "PR opened"}`;
  if (s.gate === GATES.plan) return "plan ready for approval";
  if (s.gate === GATES.step) return `step ${s.step}/${s.totalSteps ?? "?"} ready for review`;
  if (s.gate === GATES.final) return "ready for final check";
  if (s.gate === "stopped") return "stopped, needs guidance";
  if (s.gate === "error") return "error, needs a retry";
  if (s.pending) return `interrupted during ${s.pending.label} (re-runs on open)`;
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

const freshState = ({ ticket, repo, quick, review }) => ({
  version: 1,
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
  aiReview: review ?? true,
  review: null,
  implementSummary: "",
  testFile: repoFs.testReportPath(repo, ticket),
  test: null,
  finalMessage: "",
  step: 0,
  totalSteps: null,
  warning: null,
  prUrl: null,
  todos: null,
  lastMessage: "",
  lastStatus: null,
  pending: null,
  sessions: [],
  usage: { calls: 0, cost: 0, inputTokens: 0, outputTokens: 0, byModel: {} },
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

/**
 * Drives the ticket-to-pr phases with one Copilot session per agent turn.
 * Events: "state" (state), "activity" ({ at, kind, text }), "permission" ({ id, text, reason, kind, respond }), "error" (Error).
 */
export class Orchestrator extends EventEmitter {
  /** `review`: run the AI review before the final gate (default true; undefined keeps the saved choice on resume). */
  constructor({ client, rules, ticket, repo, quick = false, resume = true, review, now = () => Date.now() }) {
    super();
    this.client = client;
    this.rules = rules;
    this.now = now;
    this.sessionAllow = new Set();
    this.pendingPermissions = [];
    const saved = resume ? repoFs.loadState(repo, ticket) : null;
    this.state = saved
      ? {
        aiReview: true, reviewFile: repoFs.reviewPath(repo, ticket), review: null, implementSummary: "",
        testFile: repoFs.testReportPath(repo, ticket), test: null, finalMessage: "", ...saved, busy: false,
      }
      : freshState({ ticket, repo, quick, review });
    if (saved && review !== undefined) this.state.aiReview = review;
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
  }

  activity(kind, text) {
    const entry = { at: this.now(), kind, text };
    this.recentActivity = [...(this.recentActivity ?? []).slice(-199), entry];
    this.emit("activity", entry);
  }

  /** Start, or continue from the saved state (re-running any turn that was interrupted). */
  async start() {
    repoFs.ensureNotesDir(this.state.repo);
    this.emit("state", this.state);
    if (this.state.phase === "done" || this.state.gate) {
      this.activity("info", this.state.gate ? `Resumed at ${this.state.gate}` : "This ticket is already done");
      return;
    }
    if (this.state.pending) {
      this.activity("info", "Resuming the interrupted turn");
      return this.runTurn(this.state.pending);
    }
    return this.runTurn(this.planTurn(`Plan Jira ticket ${this.state.ticket}. Do not run any twg write commands.`));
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

  /** Ask the implementer to address the AI review's findings as an extra step. */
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

  /** Optional manual test in the iOS Simulator; only runs when asked at the final gate, then returns there. */
  async runManualTest() {
    this.assertGate(GATES.final);
    return this.runTurn(this.testTurn());
  }

  async carryOn() {
    this.assertGate(GATES.final);
    return this.runTurn({
      phase: "publish",
      agent: "ticket-pr-publisher",
      label: "publish",
      prompt: `Publish the draft PR for Jira ticket ${this.state.ticket}.\n\n${STATUS_INSTRUCTIONS.publish}`,
    });
  }

  /** Re-run the last turn after a failure or STOP. */
  async retry() {
    const turn = this.state.lastTurn;
    if (!turn) throw new Error("Nothing to retry");
    return this.runTurn(turn);
  }

  /** Answer a STOP (or error) with guidance and continue the same phase. */
  async respond(guidance) {
    const turn = this.state.lastTurn;
    if (!turn) throw new Error("Nothing to continue");
    if (turn.phase === "implement") return this.runTurn(this.implementTurn(`continue with this guidance from the user: ${guidance}`));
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

  async runTurn(turn) {
    this.update({ phase: turn.phase, gate: null, busy: true, pending: turn, lastTurn: turn });
    this.activity("phase", `${turn.agent}: ${turn.label}`);
    let reply = "";
    try {
      reply = await this.runAgent(turn);
    } catch (error) {
      if (this.stopping) return; // keep `pending` so the turn re-runs on resume
      this.update({ busy: false, pending: null, gate: "error", lastMessage: `⚠️ ${error.message}` });
      this.activity("error", error.message);
      if (this.listenerCount("error") > 0) this.emit("error", error);
      return;
    }
    const { text, status } = parseStatus(reply);
    this.update({ busy: false, pending: null, lastMessage: text, lastStatus: status });
    return this.afterTurn(turn, status);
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
      this.activity("gate", "The plan is ready for your approval");
      return;
    }
    if (turn.phase === "implement") {
      const inferred = status?.state ?? (repoFs.hasStaged(s.repo) ? "awaiting-review" : existsSync(s.prDraftFile) ? "finalised" : "stopped");
      const branch = repoFs.currentBranch(s.repo) || s.branch;
      const patch = { branch, step: status?.step ?? s.step, totalSteps: status?.totalSteps ?? s.totalSteps };
      if (inferred === "awaiting-review") {
        this.update({ ...patch, gate: GATES.step });
        this.activity("gate", `Step ${patch.step} of ${patch.totalSteps ?? "?"} is ready for your review`);
      } else if (inferred === "finalised") {
        this.update({ ...patch, implementSummary: this.state.lastMessage, review: null, test: null });
        if (this.state.aiReview) return this.runTurn(this.reviewTurn());
        this.update({ gate: GATES.final, finalMessage: this.state.lastMessage });
        this.activity("gate", "All steps are committed and ready for a final look");
      } else {
        this.update({ ...patch, gate: "stopped" });
        this.activity("error", `The implementer stopped${status?.reason ? `: ${status.reason}` : ""}`);
      }
      return;
    }
    if (turn.phase === "review") {
      const review = {
        verdict: status?.verdict ?? null,
        mustFix: status?.mustFix ?? null,
        shouldConsider: status?.shouldConsider ?? null,
      };
      const reviewText = s.lastMessage || (existsSync(s.reviewFile) ? readFileSync(s.reviewFile, "utf8") : "");
      const summary = s.implementSummary ? `\n\n───────── Implementer summary ─────────\n\n${s.implementSummary}` : "";
      this.update({ phase: "implement", gate: GATES.final, review, lastMessage: `${reviewText}${summary}`, finalMessage: `${reviewText}${summary}` });
      this.activity("gate", review.mustFix
        ? `AI review found ${review.mustFix} must-fix issue(s); final look before anything is pushed`
        : "All steps are committed and reviewed, ready for a final look");
      return;
    }
    if (turn.phase === "test") {
      const test = { passed: status?.passed ?? null, failed: status?.failed ?? null, notTested: status?.notTested ?? null };
      const report = s.lastMessage || (existsSync(s.testFile) ? readFileSync(s.testFile, "utf8") : "");
      const earlier = s.finalMessage ? `\n\n───────── AI review & implementer summary ─────────\n\n${s.finalMessage}` : "";
      this.update({ phase: "implement", gate: GATES.final, test, lastMessage: `${report}${earlier}` });
      this.activity("gate", test.failed
        ? `Manual test: ${test.failed} criteria failed, ${test.passed ?? 0} passed; final look before anything is pushed`
        : `Manual test finished: ${test.passed ?? 0} passed${test.notTested ? `, ${test.notTested} not tested` : ""}`);
      return;
    }
    if (turn.phase === "publish") {
      if (status?.state === "done" || status?.prUrl) {
        this.update({ phase: "done", gate: null, prUrl: status?.prUrl ?? null, todos: status?.todos ?? null });
        this.activity("gate", "Draft pull request opened");
      } else {
        this.update({ gate: "stopped" });
        this.activity("error", `The publisher stopped${status?.reason ? `: ${status.reason}` : ""}`);
      }
    }
  }

  /** Run one turn on a fresh session with the given custom agent and return its final message. */
  async runAgent({ agent, label, prompt }) {
    const s = this.state;
    const sessionId = `jarvis-${s.ticket}-${label}-${this.now()}`;
    const session = await this.client.createSession({
      sessionId,
      workingDirectory: s.repo,
      enableConfigDiscovery: true,
      onPermissionRequest: (request) => this.decide(request),
    });
    this.update({ sessions: [...s.sessions, { id: sessionId, agent, label, at: new Date().toISOString() }] });
    const off = this.attach(session);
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

  attach(session) {
    let active = true;
    session.on("tool.execution_start", (e) => {
      if (!active) return;
      const a = e.data?.arguments ?? {};
      const detail = String(a.command ?? a.path ?? a.pattern ?? a.description ?? "").split("\n")[0];
      this.activity("tool", `${e.data?.toolName}${detail ? ` ${detail}` : ""}`);
    });
    session.on("skill.invoked", (e) => active && this.activity("skill", `skill ${e.data?.name ?? e.data?.skillName ?? ""}`));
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

  async decide(request) {
    const text = describeRequest(request).split("\n")[0];
    const verdict = evaluateRequest(this.rules, request, this.state.repo);
    const remembered = request.kind === "shell" && this.sessionAllow.has(this.similarKey(request));
    if (verdict.decision === "allow" || (verdict.decision === "ask" && remembered)) {
      this.activity("allow", text);
      return { kind: "approve-once" };
    }
    if (verdict.decision === "deny") {
      this.activity("deny", `${text} (${verdict.reason})`);
      return { kind: "reject", feedback: `Blocked by the user's safety rules: ${verdict.reason}. Do not try to work around this.` };
    }
    if (this.listenerCount("permission") === 0) {
      this.activity("deny", `${text} (needs approval, nobody available)`);
      return { kind: "user-not-available" };
    }
    // Kept on the engine until answered, so a screen opened later (e.g. from the home screen) can still show it.
    const answer = await new Promise((resolve) => {
      const prompt = { id: `${this.now()}-${Math.random()}`, ticket: this.state.ticket, kind: request.kind, text, reason: verdict.reason };
      prompt.respond = (value) => {
        this.pendingPermissions = this.pendingPermissions.filter((p) => p !== prompt);
        resolve(value);
      };
      this.pendingPermissions = [...this.pendingPermissions, prompt];
      this.emit("permission", prompt);
    });
    if (answer === "always" && request.kind === "shell") this.sessionAllow.add(this.similarKey(request));
    const allowed = answer === "once" || answer === "always";
    this.activity(allowed ? "allow" : "deny", `${text} (${allowed ? "you allowed" : "you declined"})`);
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

  prDraftText() {
    return existsSync(this.state.prDraftFile) ? readFileSync(this.state.prDraftFile, "utf8") : null;
  }
}
