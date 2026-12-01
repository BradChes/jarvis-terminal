import React, { useEffect, useState, useCallback, useMemo } from "react";
import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import TextInput from "ink-text-input";
import wrapAnsi from "wrap-ansi";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GATES } from "../engine.mjs";
import { stagedDiff, commitsAhead, testDir } from "../repo.mjs";
import { agentIcon, agentTag, icon, iconSp } from "../identity.mjs";

const h = React.createElement;
const ANNOUNCE = join(homedir(), ".copilot/skills/ticket-to-pr/announce.sh");
const VOICE_FLAG = join(homedir(), ".copilot/ticket-to-pr.voice");
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ACTIVITY_ICON = { tool: ["→", "cyan"], allow: ["✔", "green"], deny: ["✖", "red"], skill: ["📘", "magenta"],
  phase: ["▶", "blue"], gate: ["🛑", "yellow"], error: ["⚠", "red"], info: ["ℹ", "gray"] };

const GATE_KEYS = {
  [GATES.plan]: [["a", "approve plan"], ["r", "request changes"]],
  [GATES.step]: [["a", "approve & commit step"], ["r", "revise step"], ["s", "run the rest without review"], ["d", "show changes"]],
  [GATES.final]: [["c", "carry on: push & open PR for review"], ["t", "re-run test"], ["v", "re-run review"], ["r", "request changes"], ["d", "commits"], ["o", "open PR description"]],
  [GATES.reviewTimeout]: [["w", "keep waiting"], ["s", "stop waiting (watch for the merge)"]],
  [GATES.feedback]: [["a", "approve: fix, push & reply"], ["r", "change the plan"], ["d", "show comments & plan"], ["s", "leave unanswered"]],
  [GATES.cleanup]: [["c", "clean up"]],
  stopped: [["t", "retry"], ["r", "reply with guidance"]],
  error: [["t", "retry"], ["r", "reply with guidance"]],
};

/** Wrap text to the panel width so long lines fold onto the next row instead of being cut off with "…". */
export const wrapLines = (text, width) =>
  (text || "").split("\n").flatMap((line) => (line ? wrapAnsi(line, Math.max(1, width), { hard: true, trim: false }).split("\n") : [""]));

export const testSummary = (test) => {
  if (!test) return "";
  if (test.passed == null && test.failed == null) return ` · ${iconSp("test")}test report ready`;
  const parts = [`${test.passed ?? 0} passed`, test.failed ? `${test.failed} failed` : null, test.notTested ? `${test.notTested} not tested` : null];
  return ` · ${test.failed ? iconSp("warn") : ""}${iconSp("test")}${parts.filter(Boolean).join(", ")}`;
};

export const reviewSummary = (review) => {
  if (!review) return "";
  if (review.mustFix == null && review.shouldConsider == null) return ` · ${iconSp("review")}review ready`;
  if (review.mustFix) return ` · ${iconSp("warn")}${iconSp("review")}${review.mustFix} must-fix`;
  if (review.shouldConsider) return ` · ${iconSp("review")}${review.shouldConsider} suggestion(s)`;
  return ` · ${iconSp("review")}looks good`;
};

/** "🔍 reviewing… · 🧪 4 passed, 1 failed" while the parallel checks run. */
export function checksSummary(state) {
  const jobs = state.jobs ?? {};
  const part = (kind) => {
    const job = jobs[kind];
    if (!job) return null;
    if (job === "running") return `${iconSp(kind)}${kind === "review" ? "reviewing" : "testing"}…`;
    if (job === "failed") return `${iconSp(kind)}${kind} didn't finish`;
    return (kind === "review" ? reviewSummary(state.review) : testSummary(state.test)).replace(/^ · /, "");
  };
  return ["review", "test"].map(part).filter(Boolean).join(" · ");
}

const formatDuration = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`
    : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

const STAGE_OF_PHASE = {
  plan: 0, implement: 1, check: 2, publish: 3, "awaiting-review": 4, respond: 4,
  "awaiting-merge": 5, done: 5, merged: 5, closed: 5, cleaned: 6,
};

export function stageMarks(state) {
  const order = ["plan", "build", "check", "publish", "feedback", "done"];
  const current = state.gate === GATES.final ? 2 : STAGE_OF_PHASE[state.phase] ?? 0;
  const labels = {
    plan: "Plan",
    build: `Build${state.step ? ` ${state.step}/${state.totalSteps ?? "?"}` : ""}`,
    check: "Check",
    publish: "Publish",
    feedback: "Feedback",
    done: "Done",
  };
  return order.map((key, i) => ({
    key, label: `${iconSp(key)}${labels[key]}`, mark: i < current ? "done" : i === current ? "current" : "todo",
  }));
}

// Done steps show a green tick; with emojis on, other steps show their emoji, otherwise ◉ (current) or ○ (to do).
const stageText = (m) => {
  const plain = m.label.slice(iconSp(m.key).length);
  if (m.mark === "done") return `✔ ${plain}`;
  if (icon(m.key)) return m.label;
  return `${m.mark === "current" ? "◉" : "○"} ${plain}`;
};

function Header({ state, now }) {
  const marks = stageMarks(state);
  const u = state.usage;
  return h(Box, { borderStyle: "round", borderColor: "cyan", paddingX: 1, flexDirection: "column" },
    h(Box, { flexWrap: "wrap" },
      h(Text, { bold: true, color: "cyan" }, "🤖 Jarvis  "),
      h(Text, { bold: true }, `${state.ticket}   `),
      ...marks.flatMap((m, i) => [
        i > 0 ? h(Text, { key: `sep${i}`, color: "gray" }, " ─ ") : null,
        h(Text, { key: m.key, color: m.mark === "done" ? "green" : m.mark === "current" ? "yellow" : "gray", bold: m.mark === "current" },
          stageText(m)),
      ])),
    h(Text, { color: "gray", wrap: "truncate-end" },
      `⏱ ${formatDuration(now - Date.parse(state.startedAt))}   💳 ${u.cost.toFixed(1)} req · ${u.calls} calls   ${agentTag(state.planner)}${state.pr?.number ? `   ${iconSp("publish")}PR #${state.pr.number}` : ""}`));
}

function Activity({ items, height, width }) {
  // Reserve room for the agent's emoji and the activity icon (both may be 2 columns wide); wrapped rows are indented.
  const rows = items.flatMap((a) => wrapLines(a.text, width - 6).map((text, j) => ({ a, text, first: j === 0 })));
  const shown = rows.slice(-height);
  return h(Box, { flexDirection: "column", borderStyle: "single", borderColor: "gray", paddingX: 1, height: height + 2 },
    shown.length === 0 ? h(Text, { color: "gray" }, "No activity yet") : null,
    ...shown.map(({ a, text, first }, i) => {
      const [icon, color] = ACTIVITY_ICON[a.kind] ?? ["·", "white"];
      const who = agentIcon(a.agent);
      return h(Text, { key: i, wrap: "truncate-end" },
        h(Text, null, first && who ? `${who} ` : first ? "" : "   "),
        h(Text, { color }, first ? `${icon} ` : "  "),
        h(Text, { color: a.kind === "tool" ? "white" : color }, text));
    }));
}

function Output({ title, lines, height, scroll }) {
  const contentHeight = Math.max(1, height - 1);
  const start = Math.min(scroll, Math.max(0, lines.length - contentHeight));
  const visible = lines.slice(start, start + contentHeight);
  return h(Box, { flexDirection: "column", borderStyle: "single", borderColor: "white", paddingX: 1, height: height + 2 },
    h(Text, { bold: true, wrap: "truncate-middle" }, title, lines.length > contentHeight
      ? h(Text, { color: "gray", bold: false }, `  (lines ${start + 1}-${start + visible.length} of ${lines.length}, ↑/↓ to scroll)`) : null),
    ...visible.map((l, i) => h(Text, { key: i, wrap: "truncate-end" }, l || " ")));
}

function PermissionPrompt({ request }) {
  return h(Box, { flexDirection: "column", borderStyle: "double", borderColor: "yellow", paddingX: 1 },
    h(Text, { bold: true, color: "yellow" }, `⚠️  ${request.agent ? `${agentTag(request.agent)} needs permission` : "Permission needed"}`),
    h(Text, { wrap: "truncate-end" }, request.text),
    h(Text, { color: "gray" }, request.reason),
    h(Text, null, h(Text, { bold: true }, "[y]"), " allow once   ", h(Text, { bold: true }, "[a]"), " allow similar for this run   ",
      h(Text, { bold: true }, "[n]"), " deny"));
}

function KeyHints({ keys }) {
  return h(Box, { flexWrap: "wrap" }, ...keys.map(([k, label], i) =>
    h(Text, { key: i }, h(Text, { bold: true, color: "cyan" }, `[${k}]`), ` ${label}   `)));
}

/**
 * One ticket's screen. In the app, `onBack` returns to the home screen and `blockedBy` names another ticket that is
 * working, which blocks actions here (only one ticket works at a time).
 */
export function App({ engine, onQuit, onBack, blockedBy, initialVoice }) {
  const { exit } = useApp();
  const windowSize = useWindowSize();
  const rows = windowSize.rows || 40;
  const columns = windowSize.columns || 80;
  const [state, setState] = useState(engine.state);
  const [activity, setActivity] = useState(() => [...(engine.recentActivity ?? [])]);
  const [permissions, setPermissions] = useState(() => [...(engine.pendingPermissions ?? [])]);
  const [input, setInput] = useState(null); // { kind, value }
  const [view, setView] = useState("message");
  const [refresh, setRefresh] = useState(0);
  const [scroll, setScroll] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [voice, setVoice] = useState(initialVoice ?? existsSync(VOICE_FLAG));

  useEffect(() => {
    const onState = (s) => setState(s);
    const onActivity = () => setActivity([...(engine.recentActivity ?? [])]);
    const onPermission = (p) => setPermissions((xs) => (xs.includes(p) ? xs : [...xs, p]));
    engine.on("state", onState);
    engine.on("activity", onActivity);
    engine.on("permission", onPermission);
    onActivity();
    setState(engine.state);
    return () => { engine.off("state", onState); engine.off("activity", onActivity); engine.off("permission", onPermission); };
  }, [engine]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), state.busy ? 120 : 1000);
    return () => clearInterval(t);
  }, [state.busy]);

  useEffect(() => { setScroll(0); setView("message"); }, [state.gate, state.lastMessage]);

  const run = useCallback((fn) => {
    Promise.resolve().then(fn).catch((e) => setActivity((xs) => [...xs, { at: Date.now(), kind: "error", text: e.message }]));
  }, []);

  const act = useCallback((fn) => run(blockedBy
    ? () => { throw new Error(`${blockedBy} is working. Wait for it to reach a checkpoint, then try again`); }
    : fn), [run, blockedBy]);

  const quit = () => { onQuit?.(); exit(); };
  const permission = permissions[0];
  const gate = state.gate;

  // Files open in VS Code (falling back to the default app); folders such as the screenshots open in Finder.
  const openFile = (file, opener = "code") => {
    if (!file || !existsSync(file)) return run(() => { throw new Error("Nothing to open yet"); });
    spawn(opener, [file], { stdio: "ignore", detached: true }).on("error", () => spawn("open", [file], { detached: true })).unref();
  };

  const submitInput = (value) => {
    const kind = input?.kind;
    setInput(null);
    if (!value.trim()) return;
    if (kind === "plan") act(() => engine.revisePlan(value));
    else if (kind === "step") act(() => engine.reviseStep(value));
    else if (kind === "final") act(() => engine.reviseFinal(value));
    else if (kind === "respond") act(() => engine.respond(value));
    else if (kind === "feedback") act(() => engine.reviseFeedback(value));
  };

  // Files and git are read when the view or the state changes (or `d` is pressed again), not on every timer tick.
  const bodyText = useMemo(() => (view === "plan" ? (engine.planText() ?? "No plan file yet.")
    : view === "diff" ? (stagedDiff(state.repo) || "Nothing staged.")
    : view === "commits" ? (commitsAhead(state.repo).join("\n") || "No commits yet.") + `\n\n${engine.prDraftText() ?? ""}`
    : view === "feedback" ? (engine.feedbackText() ?? "No feedback file yet.")
    : gate === GATES.cleanup ? `${state.lastMessage ? `${state.lastMessage}\n\n` : ""}${iconSp("cleanup")}Clean-up will:\n${engine.cleanupSummary()}`
    : state.lastMessage || (state.busy ? "Working…" : "Starting…")),
  [view, refresh, engine, state.repo, state.lastMessage, state.busy, state.gate, state.step]);
  const titles = {
    message: state.busy ? "Agent output" : "Latest reply",
    plan: `Plan · ${state.planFile}`,
    diff: `Staged changes for step ${state.step} · d to refresh`,
    commits: "Commits & PR description",
    feedback: `${iconSp("feedback")}PR comments and proposed responses · ${state.feedbackFile}`,
  };

  const activityHeight = 6;
  const fixed = 4 + (activityHeight + 2) + 2 + (permission ? 6 : 3);
  const outputHeight = Math.max(5, rows - fixed - 2);

  // The output panel has a 1-column border and 1 column of padding on each side.
  const bodyLines = useMemo(() => wrapLines(bodyText, columns - 4), [bodyText, columns]);
  const maxScroll = Math.max(0, bodyLines.length - (outputHeight - 1));

  useInput((ch, key) => {
    if (permission) {
      const answer = { y: "once", a: "always", n: "no" }[ch];
      if (answer) {
        permission.respond(answer);
        setPermissions((xs) => xs.slice(1));
      }
      return;
    }
    if (input) {
      if (key.escape) setInput(null);
      return;
    }
    if (onBack && (key.escape || ch === "b")) return onBack();
    if (key.upArrow) return setScroll((x) => Math.max(0, x - 1));
    if (key.downArrow) return setScroll((x) => Math.min(maxScroll, x + 1));
    if (ch === "q") return quit();
    if (ch === "v") {
      const next = !voice;
      execFile(ANNOUNCE, [next ? "--on" : "--off"], () => {});
      return setVoice(next);
    }
    if (ch === "m") return setView("message");
    if (ch === "p") return setView("plan");
    if (state.busy) return;
    if (gate === GATES.plan) {
      if (ch === "a") return act(() => engine.approvePlan());
      if (ch === "r") return setInput({ kind: "plan", value: "" });
      if (ch === "f" && state.planner === "ticket-planner-lite") return act(() => engine.revisePlan("", { fullReplan: true }));
      if (ch === "o") return openFile(state.planFile);
    }
    if (gate === GATES.step) {
      if (ch === "a") return act(() => engine.approveStep());
      if (ch === "r") return setInput({ kind: "step", value: "" });
      if (ch === "s") return act(() => engine.runRest());
      if (ch === "d") { setRefresh((x) => x + 1); setScroll(0); return setView("diff"); }
    }
    if (gate === GATES.final) {
      if (ch === "c") return act(() => engine.carryOn());
      if (ch === "f" && (state.review || state.test?.failed)) return act(() => engine.fixReviewFindings());
      if (ch === "t") return act(() => engine.rerunCheck("test"));
      if (ch === "v") return act(() => engine.rerunCheck("review"));
      if (ch === "i" && state.test) return openFile(testDir(state.repo, state.ticket), "open");
      if (ch === "r") return setInput({ kind: "final", value: "" });
      if (ch === "d") return setView("commits");
      if (ch === "o") return openFile(state.prDraftFile);
    }
    if (gate === GATES.reviewTimeout) {
      if (ch === "w") return run(() => engine.keepWaiting());
      if (ch === "s") return run(() => engine.skipFeedback());
    }
    if (gate === GATES.feedback) {
      if (ch === "a") return act(() => engine.approveFeedback());
      if (ch === "r") return setInput({ kind: "feedback", value: "" });
      if (ch === "d") return setView("feedback");
      if (ch === "s") return run(() => engine.skipFeedback());
    }
    if (gate === GATES.cleanup && ch === "c") return run(() => engine.cleanUp());
    if (!gate && state.phase === "awaiting-review" && ch === "s") return run(() => engine.skipFeedback());
    if (!gate && (state.phase === "awaiting-merge" || state.phase === "done") && ch === "k") return run(() => engine.checkMerge());
    if (gate === "stopped" || gate === "error") {
      if (ch === "t") return act(() => engine.retry());
      if (ch === "r") return setInput({ kind: "respond", value: "" });
    }
  });

  const lastTool = [...activity].reverse().find((a) => a.kind === "tool" || a.kind === "phase");
  const spin = SPINNER[Math.floor(now / 120) % SPINNER.length];
  const pr = state.pr?.number ? `PR #${state.pr.number}` : "the PR";
  const waitLeft = state.waitingUntil ? Math.max(0, Math.ceil((Date.parse(state.waitingUntil) - now) / 60000)) : null;
  const todoWarning = state.todos ? ` · ${iconSp("warn")}${state.todos} TODO(author) left in the PR description: your team will see them` : "";
  const statusLine = state.busy
    ? h(Text, { color: "yellow" }, state.phase === "check"
      ? `${spin} ${checksSummary(state)}`
      : `${spin} Working${lastTool ? `: ${lastTool.text}` : "…"}`)
    : state.phase === "cleaned"
      ? h(Text, { color: "green", bold: true }, `${iconSp("done")}${state.prState === "CLOSED" ? "Closed" : "Merged"} and ${iconSp("cleanup")}cleaned up. ${state.prUrl ?? ""}`)
      : gate ? h(Text, { color: "yellow", bold: true }, {
          [GATES.plan]: `${iconSp("stop")}The plan is ready for your approval${state.warning ? `  ${iconSp("warn")}larger than a quick plan ([f] full re-plan)` : ""}`,
          [GATES.step]: `${iconSp("stop")}Step ${state.step} of ${state.totalSteps ?? "?"} is staged and ready for your review`,
          [GATES.final]: `${iconSp("stop")}Final check before anything is pushed · ${checksSummary(state) || "no checks run"}${todoWarning}`,
          [GATES.reviewTimeout]: `${iconSp("stop")}${iconSp("waiting")}No review on ${pr} yet`,
          [GATES.feedback]: `${iconSp("stop")}${iconSp("feedback")}${state.feedback?.comments ?? "?"} comments on ${pr}: ${state.feedback?.fix ?? "?"} to fix, ${state.feedback?.decline ?? "?"} to decline (round ${state.round})`,
          [GATES.cleanup]: state.phase === "closed"
            ? `${iconSp("stop")}${iconSp("closed")}${pr} was closed without merging · ${iconSp("cleanup")}clean up? (the branch is kept)`
            : `${iconSp("stop")}${iconSp("merged")}${pr} was merged · ${iconSp("cleanup")}ready to clean up`,
          stopped: "✋ Jarvis stopped and needs your input",
          error: `${iconSp("warn")}Something went wrong`,
        }[gate] ?? gate)
      : state.phase === "awaiting-review"
        ? h(Text, { color: "cyan" }, `${spin} ${iconSp("waiting")}Waiting for ${agentTag("copilot")}'s review on ${pr} (round ${state.round}${waitLeft != null ? `, up to ${waitLeft}m more` : ""})`)
        : state.phase === "awaiting-merge" || state.phase === "done"
          ? h(Text, { color: "green" }, `${iconSp("publish")}${pr} is open for review. Jarvis offers to ${iconSp("cleanup")}clean up once it's merged`)
          : h(Text, null, " ");

  const globalKeys = [["p", "plan"], ["m", "reply"], ["v", `voice ${voice ? "on" : "off"}`],
    ...(onBack ? [["esc", "home"]] : []), ["q", "quit (resume later)"]];
  const gateKeys = state.busy ? [] : [
    ...(GATE_KEYS[gate] ?? []),
    ...(gate === GATES.plan ? [["o", "open plan"]] : []),
    ...(gate === GATES.final && (state.review || state.test?.failed)
      ? [["f", `fix ${[state.review && "review", state.test?.failed && "test"].filter(Boolean).join(" & ")} findings`]] : []),
    ...(gate === GATES.final && state.test ? [["i", "open test screenshots"]] : []),
    ...(!gate && state.phase === "awaiting-review" ? [["s", "stop waiting"]] : []),
    ...(!gate && (state.phase === "awaiting-merge" || state.phase === "done") ? [["k", "check for merge now"]] : []),
  ];

  return h(Box, { flexDirection: "column" },
    h(Header, { state, now }),
    h(Activity, { items: activity, height: activityHeight, width: columns - 4 }),
    h(Output, { title: titles[view], lines: bodyLines, height: outputHeight, scroll }),
    h(Box, { paddingX: 1 }, statusLine),
    permission
      ? h(PermissionPrompt, { request: permission })
      : input
        ? h(Box, { borderStyle: "round", borderColor: "cyan", paddingX: 1 },
            h(Text, { color: "cyan" }, input.kind === "respond" ? "Guidance: " : input.kind === "feedback" ? "Change the plan: " : "Changes: "),
            h(TextInput, { value: input.value, onChange: (value) => setInput({ ...input, value }), onSubmit: submitInput, placeholder: "describe what to change, Enter to send, Esc to cancel" }))
        : h(Box, { paddingX: 1 }, h(KeyHints, { keys: [...gateKeys, ...globalKeys] })));
}
