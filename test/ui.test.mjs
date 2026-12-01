import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { render } from "ink-testing-library";
import { App, stageMarks } from "../src/ui/App.mjs";
import { GATES } from "../src/engine.mjs";
import { FakeEngine } from "./fakes.mjs";

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
// Polls instead of a fixed delay, so a busy machine doesn't fail the test.
async function until(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await tick(10);
  await tick(); // let Ink attach the key handlers for what's now on screen
}
const seen = (ui, re) => until(() => re.test(ui.lastFrame()));
const called = (engine, name) => until(() => engine.calls.at(-1)?.[0] === name);

const mount = (engine) => render(React.createElement(App, { engine, initialVoice: false }));

test("stage marks follow the phase and gate, with an emoji per step (or plain text with JARVIS_EMOJI=0)", () => {
  const marks = (s) => stageMarks(s).map((m) => m.mark[0]).join("");
  assert.equal(marks({ phase: "plan" }), "cttttt");
  assert.equal(marks({ phase: "implement", step: 2, totalSteps: 3 }), "dctttt");
  assert.equal(marks({ phase: "check" }), "ddcttt");
  assert.equal(marks({ phase: "implement", gate: GATES.final }), "ddcttt");
  assert.equal(marks({ phase: "awaiting-review" }), "ddddct");
  assert.equal(marks({ phase: "awaiting-merge" }), "dddddc");
  assert.equal(marks({ phase: "cleaned" }), "dddddd");
  assert.deepEqual(stageMarks({ phase: "plan" }).map((m) => m.label), ["📋 Plan", "🛠️ Build", "🔍🧪 Check", "🚀 Publish", "💬 Feedback", "✅ Done"]);
  process.env.JARVIS_EMOJI = "0";
  try {
    assert.equal(stageMarks({ phase: "implement", step: 2, totalSteps: 3 })[1].label, "Build 2/3");
  } finally {
    delete process.env.JARVIS_EMOJI;
  }
});

test("plan gate: shows the plan prompt, approves with 'a', and sends revisions typed after 'r'", async () => {
  const engine = new FakeEngine({ gate: GATES.plan, lastMessage: "Here is the plan" });
  const ui = mount(engine);
  await tick();
  assert.match(ui.lastFrame(), /The plan is ready for your approval/);
  assert.match(ui.lastFrame(), /Here is the plan/);
  assert.match(ui.lastFrame(), /\[a\] approve plan/);

  ui.stdin.write("r");
  await tick();
  assert.match(ui.lastFrame(), /Changes:/);
  ui.stdin.write("split step 2");
  await tick();
  ui.stdin.write("\r");
  await tick();
  assert.deepEqual(engine.calls.at(-1), ["revisePlan", "split step 2"]);

  ui.stdin.write("a");
  await tick();
  assert.deepEqual(engine.calls.at(-1), ["approvePlan"]);
  ui.unmount();
});

test("step gate keys map to approve, run-rest and revise; keys are ignored while busy", async () => {
  const engine = new FakeEngine({ phase: "implement", gate: GATES.step, step: 2, totalSteps: 3 });
  const ui = mount(engine);
  await tick();
  assert.match(ui.lastFrame(), /Step 2 of 3 is staged/);
  assert.match(ui.lastFrame(), /Build 2\/3/);
  ui.stdin.write("s");
  await tick();
  assert.deepEqual(engine.calls.at(-1), ["runRest"]);

  engine.set({ busy: true, gate: null });
  await tick();
  ui.stdin.write("a");
  await tick();
  assert.equal(engine.calls.length, 1);
  assert.match(ui.lastFrame(), /Working/);
  ui.unmount();
});

test("permission prompt takes over the keys and answers the engine", async () => {
  const engine = new FakeEngine({ phase: "implement", gate: GATES.step, step: 1, totalSteps: 2 });
  const ui = mount(engine);
  await tick();
  const answers = [];
  engine.emit("permission", { text: "python3 tool.py", reason: "not on the allow list", kind: "shell", respond: (a) => answers.push(a) });
  engine.emit("permission", { text: "curl x", reason: "blocked", kind: "shell", respond: (a) => answers.push(a) });
  await tick();
  assert.match(ui.lastFrame(), /Permission needed/);
  assert.match(ui.lastFrame(), /python3 tool\.py/);
  ui.stdin.write("a"); // must answer the prompt, not approve the step
  await tick();
  assert.match(ui.lastFrame(), /curl x/);
  ui.stdin.write("n");
  await tick();
  assert.deepEqual(answers, ["always", "no"]);
  assert.equal(engine.calls.length, 0);
  assert.doesNotMatch(ui.lastFrame(), /Permission needed/);
  ui.unmount();
});

test("final gate carries on with 'c' and warns about TODO(author); activity lines show the agent's emoji", async () => {
  const engine = new FakeEngine({ phase: "implement", gate: GATES.final, todos: 2 });
  const ui = mount(engine);
  try {
    await tick();
    engine.emit("activity", { at: Date.now(), kind: "deny", text: "rm -rf build (blocked)", agent: "ticket-tester" });
    await tick();
    assert.match(ui.lastFrame(), /🧪 ✖ rm -rf build/);
    assert.match(ui.lastFrame(), /⚠️ 2 TODO\(author\) left in the PR/);
    assert.match(ui.lastFrame(), /\[c\] carry on: push & open PR for review/);
    ui.stdin.write("c");
    await tick();
    assert.deepEqual(engine.calls.at(-1), ["carryOn"]);
  } finally {
    ui.unmount();
  }
});

test("long lines wrap inside the panel instead of being cut off", async () => {
  const words = Array.from({ length: 25 }, (_, i) => `word${i + 1}`).join(" ");
  const engine = new FakeEngine({ gate: GATES.plan, lastMessage: `${words}\nlast line` });
  const ui = mount(engine);
  try {
    await tick();
    const frame = ui.lastFrame();
    assert.match(frame, /word1 /);
    assert.match(frame, /word25/, "the end of the long line is visible on a later row");
    assert.match(frame, /last line/);
    assert.doesNotMatch(frame.split("Latest reply")[1], /…/);
  } finally {
    ui.unmount();
  }
});

test("long activity entries wrap instead of being cut off", async () => {
  const engine = new FakeEngine({ gate: GATES.plan });
  const ui = mount(engine);
  try {
    await tick();
    const command = `xcodebuild test ${Array.from({ length: 20 }, (_, i) => `-flag${i + 1}`).join(" ")}`;
    engine.emit("activity", { at: Date.now(), kind: "tool", text: command });
    await tick();
    const panel = ui.lastFrame().split("Latest reply")[0];
    assert.match(panel, /→ xcodebuild test -flag1 /);
    assert.match(panel, /-flag20/, "the end of the command is visible on a later row");
    assert.doesNotMatch(panel, /…/);
  } finally {
    ui.unmount();
  }
});

test("step gate 'd' shows the full staged diff, not just the file list", async () => {
  const repo = mkdtempSync(join(tmpdir(), "jarvis-ui-"));
  const git = (...args) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "Feature.swift"), "let greeting = \"hello from step one\"\n");
  git("add", "Feature.swift");
  const engine = new FakeEngine({ repo, phase: "implement", gate: GATES.step, step: 1, totalSteps: 2 });
  const ui = mount(engine);
  try {
    await tick();
    ui.stdin.write("d");
    await tick();
    assert.match(ui.lastFrame(), /Staged changes for step 1/);
    assert.match(ui.lastFrame(), /Feature\.swift \| 1 \+/);
    for (let i = 0; i < 10; i++) ui.stdin.write("\u001B[B");
    await tick();
    const plain = ui.lastFrame().replace(/\u001B\[[0-9;]*m/g, "");
    assert.match(plain, /\+let greeting = "hello from step one"/);
  } finally {
    ui.unmount();
  }
});

test("checks in parallel show both jobs; the final gate shows both results and 'f' fixes them", async () => {
  const engine = new FakeEngine({ phase: "check", busy: true, jobs: { review: "done", test: "running" }, review: { verdict: "needs-changes", mustFix: 2, shouldConsider: 1 } });
  const ui = mount(engine);
  try {
    await tick();
    assert.match(ui.lastFrame(), /🔍 2 must-fix · 🧪 testing…/);
    engine.set({ phase: "implement", busy: false, gate: GATES.final, jobs: { review: "done", test: "done" }, test: { passed: 3, failed: 1, notTested: 1 } });
    await tick();
    assert.match(ui.lastFrame(), /⚠️ 🔍 2 must-fix · ⚠️ 🧪 3 passed, 1 failed/);
    assert.match(ui.lastFrame(), /\[f\] fix review & test findings/);
    assert.match(ui.lastFrame(), /\[i\] open test screenshots/);
    ui.stdin.write("f");
    await tick();
    assert.deepEqual(engine.calls.at(-1), ["fixReviewFindings"]);
    ui.stdin.write("t");
    await tick();
    assert.deepEqual(engine.calls.at(-1), ["rerunCheck", "test"]);
  } finally {
    ui.unmount();
  }
});

test("after publishing: waiting, the 💬 feedback checkpoint keys, and the 🧹 clean-up checkpoint", async () => {
  const engine = new FakeEngine({ phase: "awaiting-review", pr: { number: 7 }, round: 1 });
  const ui = mount(engine);
  try {
    await seen(ui, /⏳ Waiting for 🤖 Copilot's review on PR #7 \(round 1/);
    assert.match(ui.lastFrame(), /⏳ Waiting for 🤖 Copilot's review on PR #7 \(round 1/);
    engine.set({ phase: "respond", gate: GATES.feedback, feedback: { comments: 3, fix: 2, decline: 1 } });
    await seen(ui, /💬 3 comments on PR #7: 2 to fix, 1 to decline \(round 1\)/);
    assert.match(ui.lastFrame(), /💬 3 comments on PR #7: 2 to fix, 1 to decline \(round 1\)/);
    ui.stdin.write("d");
    await seen(ui, /PR feedback: T-1/);
    assert.match(ui.lastFrame(), /PR feedback: T-1/);
    ui.stdin.write("r");
    await seen(ui, /Change the plan:/);
    await tick();
    ui.stdin.write("decline #2");
    await tick();
    ui.stdin.write("\r");
    await called(engine, "reviseFeedback");
    assert.deepEqual(engine.calls.at(-1), ["reviseFeedback", "decline #2"]);
    ui.stdin.write("a");
    await called(engine, "approveFeedback");
    assert.deepEqual(engine.calls.at(-1), ["approveFeedback"]);

    engine.set({ phase: "merged", gate: GATES.cleanup, feedback: null });
    await seen(ui, /🔀 PR #7 was merged · 🧹 ready to clean up/);
    assert.match(ui.lastFrame(), /🔀 PR #7 was merged · 🧹 ready to clean up/);
    assert.match(ui.lastFrame(), /Remove 12\.0 MB of generated files/);
    ui.stdin.write("c");
    await called(engine, "cleanUp");
    assert.deepEqual(engine.calls.at(-1), ["cleanUp"]);
  } finally {
    ui.unmount();
  }
});

test("long replies start at the top and scroll with the arrow keys; Esc cancels text input", async () => {
  const lastMessage = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
  const engine = new FakeEngine({ gate: GATES.plan, lastMessage });
  const ui = mount(engine);
  await tick();
  assert.match(ui.lastFrame(), /lines 1-\d+ of 200/);
  assert.match(ui.lastFrame(), /│ line 1 /);
  ui.stdin.write("\u001B[B");
  await tick();
  assert.match(ui.lastFrame(), /lines 2-\d+ of 200/);
  ui.stdin.write("\u001B[A");
  ui.stdin.write("\u001B[A");
  await tick();
  assert.match(ui.lastFrame(), /lines 1-\d+ of 200/, "can't scroll above the top");

  ui.stdin.write("r");
  await tick();
  assert.match(ui.lastFrame(), /Changes:/);
  ui.stdin.write("\u001B");
  await tick(80);
  assert.doesNotMatch(ui.lastFrame(), /Changes:/);
  assert.equal(engine.calls.length, 0);
  ui.unmount();
});
