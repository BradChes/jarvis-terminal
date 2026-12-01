import { EventEmitter } from "node:events";

/**
 * Minimal stand-in for CopilotClient/CopilotSession. `script(agent, prompt, session)` decides what each turn does:
 * it can call session.requestPermission(...) and must return the final assistant message.
 */
export class FakeSession extends EventEmitter {
  constructor(config, script, log) {
    super();
    this.config = config;
    this.script = script;
    this.log = log;
    this.agent = null;
    this.rpc = { agent: { select: async ({ name }) => { this.agent = name; return { agent: { name } }; } } };
  }

  async requestPermission(request) {
    return this.config.onPermissionRequest(request);
  }

  async send({ prompt }) {
    this.log.push({ agent: this.agent, prompt, sessionId: this.config.sessionId, cwd: this.config.workingDirectory });
    queueMicrotask(async () => {
      this.emit("tool.execution_start", { data: { toolName: "bash", arguments: { command: "echo working" } } });
      this.emit("assistant.usage", { data: { model: "fake-model", cost: 1, inputTokens: 10, outputTokens: 2 } });
      const content = await this.script(this.agent, prompt, this);
      this.emit("assistant.message", { data: { content } });
      this.emit("session.idle", { data: {} });
    });
  }

  async disconnect() {}
}

export class FakeClient {
  constructor(script) {
    this.script = script;
    this.log = [];
    this.sessions = [];
  }

  async createSession(config) {
    const session = new FakeSession(config, this.script, this.log);
    this.sessions.push(session);
    return session;
  }
}

export const status = (obj) => `\nJARVIS_STATUS: ${JSON.stringify(obj)}`;

/** Stand-in for Orchestrator in UI tests: records gate actions instead of calling Copilot. */
export class FakeEngine extends EventEmitter {
  constructor(state) {
    super();
    this.calls = [];
    this.state = {
      ticket: "T-1", repo: process.cwd(), phase: "plan", gate: null, busy: false, step: 0, totalSteps: null,
      planner: "ticket-planner", planFile: "/nope/plan.md", prDraftFile: "/nope/pr.md", lastMessage: "",
      usage: { calls: 3, cost: 3, inputTokens: 0, outputTokens: 0, byModel: {} }, startedAt: new Date().toISOString(), ...state,
    };
    this.pendingPermissions = [];
    this.started = 0;
    for (const m of ["approvePlan", "revisePlan", "approveStep", "reviseStep", "runRest", "reviseFinal", "carryOn", "fixReviewFindings", "runManualTest", "rerunCheck", "retry", "respond",
      "approveFeedback", "reviseFeedback", "skipFeedback", "keepWaiting", "cleanUp", "checkMerge"]) {
      this[m] = async (...a) => { this.calls.push([m, ...a]); };
    }
  }
  async start() { this.started++; }
  set(patch) { this.state = { ...this.state, ...patch }; this.emit("state", this.state); }
  get recentActivity() { return this._log ?? []; }
  emit(name, payload) { if (name === "activity") this._log = [...(this._log ?? []), payload]; return super.emit(name, payload); }
  planText() { return "# Plan\n1. Do it"; }
  prDraftText() { return null; }
  feedbackText() { return "# PR feedback: T-1\n## 1. 🤖 Copilot · a.swift:1"; }
  cleanupSummary() { return "• Remove 12.0 MB of generated files: test"; }
}

