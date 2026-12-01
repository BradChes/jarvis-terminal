import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { Root, parseTicketCommand } from "../src/ui/Root.mjs";
import { GATES } from "../src/engine.mjs";
import { FakeEngine } from "./fakes.mjs";

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const ESC = "\u001B";
const DOWN = "\u001B[B";

const run = (ticket, repo, patch = {}) => ({
  ticket, repo, phase: "plan", gate: GATES.plan, busy: false, step: 0, usage: { cost: 2 }, updatedAt: new Date().toISOString(), ...patch,
});

function fakeServices({ runs = [], known = {}, entries = [] } = {}) {
  const calls = [];
  const created = [];
  return {
    calls,
    created,
    listRuns: () => runs,
    resolveRepo: ({ ticket, explicit }) => explicit ?? known[ticket] ?? null,
    recordRun: (...a) => calls.push(["recordRun", ...a]),
    forgetRun: (...a) => calls.push(["forgetRun", ...a]),
    pickerEntries: () => entries,
    cloneRepo: async (spec, root) => { calls.push(["cloneRepo", spec, root]); return `${root}/${spec.split("/")[1]}`; },
    searchRoots: () => ["/roots"],
    addRoot: (...a) => calls.push(["addRoot", ...a]),
    removeRoot: (...a) => calls.push(["removeRoot", ...a]),
    loadState: (repo, ticket) => runs.find((r) => r.ticket === ticket) ?? null,
    isRepo: () => true,
    createEngine: (opts) => {
      calls.push(["createEngine", opts.ticket, opts.repo]);
      const saved = runs.find((r) => r.ticket === opts.ticket);
      const engine = new FakeEngine({ ...saved, ticket: opts.ticket, repo: opts.repo });
      created.push(engine);
      return engine;
    },
    runCheck: async () => ({ ok: true, lines: ["✔ agent ticket-planner"] }),
    toggleVoice: () => "Spoken updates on.",
  };
}

function mount(services, { engines = new Map(), initial = null } = {}) {
  let quit = 0;
  const ui = render(React.createElement(Root, { cwd: "/here", engines, services, initial, onQuit: () => { quit++; } }));
  return { ui, engines, quits: () => quit };
}

async function type(ui, text) {
  ui.stdin.write(text);
  await tick();
  ui.stdin.write("\r");
  await tick();
}

test("parseTicketCommand reads a ticket key and its options", () => {
  assert.deepEqual(parseTicketCommand("proj-12 --quick --no-review --repo ~/x"),
    { ticket: "PROJ-12", quick: true, fresh: false, review: false, test: undefined, repo: "~/x" });
  assert.equal(parseTicketCommand("PROJ-1 --no-test").test, false);
  assert.equal(parseTicketCommand("/help"), null);
  assert.equal(parseTicketCommand("hello"), null);
});

test("home lists tickets from every repo; Enter opens the selected one in its repo; Esc comes back", async () => {
  const services = fakeServices({
    runs: [
      run("PROJ-1", "/r/ios-app", { gate: GATES.step, step: 2, totalSteps: 4, updatedAt: "2026-11-25T10:00:00Z" }),
      run("WEB-9", "/r/web-app", { phase: "done", gate: null, prUrl: "https://pr/9", updatedAt: "2026-11-24T10:00:00Z" }),
    ],
    known: { "PROJ-1": "/r/ios-app", "WEB-9": "/r/web-app" },
  });
  const { ui } = mount(services);
  try {
    await tick();
    const home = ui.lastFrame();
    assert.ok(home.indexOf("PROJ-1") < home.indexOf("WEB-9"), "newest first");
    assert.match(home, /PROJ-1\s+ios-app\s+🛠️ step 2\/4 ready for review/);
    assert.match(home, /WEB-9\s+web-app\s+🚀 PR open · waiting for merge/);

    ui.stdin.write(DOWN);
    await tick();
    ui.stdin.write("\r");
    await tick();
    assert.deepEqual(services.calls.find((c) => c[0] === "createEngine"), ["createEngine", "WEB-9", "/r/web-app"]);
    assert.match(ui.lastFrame(), /🤖 Jarvis {2}WEB-9/);
    assert.match(ui.lastFrame(), /\[esc\] home/);

    ui.stdin.write(ESC);
    await tick(100);
    assert.match(ui.lastFrame(), /❯/);
    assert.match(ui.lastFrame(), /PROJ-1/);
  } finally {
    ui.unmount();
  }
});

test("a new ticket always asks which repo, even when its Jira project has been used before", async () => {
  const services = fakeServices({
    entries: [
      { path: "/r/ios-app", name: "ios-app", tag: "used for PROJ" },
      { path: "/r/other-app", name: "other-app", tag: "" },
    ],
  });
  const { ui } = mount(services);
  try {
    await tick();
    await type(ui, "PROJ-2 --quick");
    assert.match(ui.lastFrame(), /Which repo is PROJ-2 for\?/);
    assert.match(ui.lastFrame(), /ios-app\s+used for PROJ/);
    assert.ok(!services.calls.some((c) => c[0] === "createEngine"), "nothing starts until you choose");

    ui.stdin.write("other");
    await tick();
    assert.doesNotMatch(ui.lastFrame(), /ios-app/);
    ui.stdin.write("\r");
    await tick();
    assert.deepEqual(services.calls.filter((c) => c[0] !== "addRoot"), [
      ["recordRun", "PROJ-2", "/r/other-app"],
      ["createEngine", "PROJ-2", "/r/other-app"],
    ]);
    assert.equal(services.created[0].started, 1);
  } finally {
    ui.unmount();
  }
});

test("the picker can clone a repo with gh and start the ticket there", async () => {
  const services = fakeServices({ entries: [{ path: "/r/ios-app", name: "ios-app", tag: "" }] });
  const { ui } = mount(services);
  try {
    await tick();
    await type(ui, "APP-5");
    ui.stdin.write(DOWN);
    await tick();
    ui.stdin.write("\r");
    await tick();
    assert.match(ui.lastFrame(), /GitHub repo:/);
    await type(ui, "example-org/new-app");
    await tick();
    assert.deepEqual(services.calls.find((c) => c[0] === "cloneRepo"), ["cloneRepo", "example-org/new-app", "/roots"]);
    assert.deepEqual(services.calls.find((c) => c[0] === "createEngine"), ["createEngine", "APP-5", "/roots/new-app"]);
  } finally {
    ui.unmount();
  }
});

test("only one ticket works at a time; tickets waiting at a checkpoint can still be viewed but not acted on", async () => {
  const busy = new FakeEngine({ ticket: "PROJ-1", repo: "/r/a", busy: true, gate: null, phase: "implement" });
  const services = fakeServices({
    runs: [run("PROJ-3", "/r/b")],
    known: { "PROJ-3": "/r/b" },
    entries: [{ path: "/r/c", name: "c-app", tag: "" }],
  });
  const { ui, quits } = mount(services, { engines: new Map([["PROJ-1", busy]]) });
  try {
    await tick();
    assert.match(ui.lastFrame(), /PROJ-1.*working…/);

    await type(ui, "NEW-1");
    ui.stdin.write("\r");
    await tick();
    assert.match(ui.lastFrame(), /PROJ-1 is working\. Only one ticket works at a time/);
    assert.ok(!services.calls.some((c) => c[0] === "createEngine"));

    await type(ui, "PROJ-3");
    assert.match(ui.lastFrame(), /🤖 Jarvis {2}PROJ-3/, "a ticket at a checkpoint opens without starting work");
    ui.stdin.write("a");
    await tick();
    assert.deepEqual(services.created[0].calls, []);
    assert.match(ui.lastFrame(), /PROJ-1 is working\. Wait for it to reach a checkpoint/);

    ui.stdin.write(ESC);
    await tick(100);
    await type(ui, "/quit");
    assert.match(ui.lastFrame(), /Type \/quit again to stop it/);
    assert.equal(quits(), 0);
    await type(ui, "/quit");
    assert.equal(quits(), 1);
  } finally {
    ui.unmount();
  }
});

test("slash commands: help, repos, forget, check, and unknown input", async () => {
  const services = fakeServices({ runs: [run("PROJ-1", "/r/a")] });
  const { ui } = mount(services);
  try {
    await tick();
    await type(ui, "/help");
    assert.match(ui.lastFrame(), /\/repos add <folder>/);
    await type(ui, "/repos add ~/Work");
    assert.deepEqual(services.calls.at(-1), ["addRoot", "~/Work"]);
    assert.match(ui.lastFrame(), /Searching for repos in:\s+\/roots/);
    await type(ui, "/forget proj-1");
    assert.deepEqual(services.calls.at(-1), ["forgetRun", "PROJ-1"]);
    await type(ui, "/check");
    await tick();
    assert.match(ui.lastFrame(), /✔ agent ticket-planner/);
    await type(ui, "do the thing");
    assert.match(ui.lastFrame(), /isn't a ticket key or a command/);
  } finally {
    ui.unmount();
  }
});

test("a permission request from a ticket you're not looking at waits until you open it", async () => {
  const engine = new FakeEngine({ ticket: "PROJ-1", repo: "/r/a", busy: true, gate: null, phase: "plan" });
  const services = fakeServices({ known: { "PROJ-1": "/r/a" } });
  const engines = new Map();
  const { ui } = mount(services, { engines });
  try {
    await tick();
    engines.set("PROJ-1", engine);
    await type(ui, "PROJ-1");
    ui.stdin.write(ESC);
    await tick(100);

    const answers = [];
    const prompt = { ticket: "PROJ-1", kind: "shell", text: "python3 x.py", reason: "not on the allow list" };
    prompt.respond = (a) => { answers.push(a); engine.pendingPermissions = []; };
    engine.pendingPermissions = [prompt];
    engine.emit("permission", prompt);
    await tick();
    assert.match(ui.lastFrame(), /PROJ-1: the AI needs your permission: python3 x\.py/);

    await type(ui, "PROJ-1");
    assert.match(ui.lastFrame(), /Permission needed/);
    ui.stdin.write("y");
    await tick();
    assert.deepEqual(answers, ["once"]);
  } finally {
    ui.unmount();
  }
});

test("the home screen spots merged PRs in the background and /cleanup cleans up that ticket", async () => {
  const services = fakeServices({
    runs: [run("PROJ-4", "/r/ios-app", { phase: "awaiting-merge", gate: null, pr: { number: 9 } })],
    known: { "PROJ-4": "/r/ios-app" },
  });
  services.refreshPr = async (state) => ({ ...state, phase: "merged", gate: GATES.cleanup });
  const { ui } = mount(services);
  try {
    await tick(80);
    assert.match(ui.lastFrame(), /🔀 PROJ-4 merged\. Open it or type \/cleanup PROJ-4 to 🧹 clean up/);
    await type(ui, "/cleanup proj-4");
    await tick(80);
    const engine = services.created[0];
    assert.ok(engine, "the ticket is opened");
    assert.deepEqual(engine.calls.map((c) => c[0]), ["checkMerge"], "not merged according to the engine, so nothing is removed");
    engine.state = { ...engine.state, gate: GATES.cleanup, phase: "merged" };
    ui.stdin.write("\u001B"); // back to the home screen
    await tick(100);
    await type(ui, "/cleanup PROJ-4");
    await tick(80);
    assert.deepEqual(engine.calls.at(-1), ["cleanUp"]);
  } finally {
    ui.unmount();
  }
});
