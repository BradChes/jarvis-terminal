#!/usr/bin/env node
import React from "react";
import { render } from "ink";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Orchestrator, describeState } from "./engine.mjs";
import { DEFAULT_RULES_PATH, loadRules } from "./permissions.mjs";
import { isGitRepo, loadState, repoRoot } from "./repo.mjs";
import * as registry from "./registry.mjs";
import { notificationFor, notify } from "./notify.mjs";
import { checkSetup } from "./check.mjs";
import { Root } from "./ui/Root.mjs";

const HELP = `Jarvis (Jira Automation & Review Validation Integration System): ticket-to-pr assistant on the GitHub Copilot SDK

Usage:
  jarvis                       open the app: every ticket in every repo, plus a prompt (type /help inside)
  jarvis <TICKET> [options]    open the app straight on a ticket
  jarvis status [--repo <path>]
  jarvis check  [--repo <path>]

Options:
  --repo <path>   repository for the ticket (default: the repo it already ran in; a new ticket asks you)
  --quick         plan with the cheaper ticket-planner-lite (Sonnet)
  --fresh         ignore saved progress for this ticket and start again
  --headless      no UI: print progress, run until the next checkpoint, then exit (resume later in the UI)
  --no-review     skip the AI review of the finished branch before the final check
  --no-notify     no desktop notifications at checkpoints (or set JARVIS_NOTIFY=0)

Everything for a ticket (plan, PR draft, reviews, progress) is kept in <repo>/.jarvis/<TICKET>/, so quitting and re-running continues where you left off.
The list of tickets across repos is kept in ${registry.indexPath()}.
Permission rules: ${DEFAULT_RULES_PATH}`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--repo");
const cwd = process.cwd();
const explicitRepo = option("--repo") ? resolve(option("--repo")) : undefined;
const notifyOn = !flag("--no-notify") && process.env.JARVIS_NOTIFY !== "0";
const VOICE_FLAG = join(homedir(), ".copilot/ticket-to-pr.voice");
const ANNOUNCE = join(homedir(), ".copilot/skills/ticket-to-pr/announce.sh");

function fail(message) {
  console.error(`jarvis: ${message}`);
  process.exit(1);
}

async function createClient() {
  const { CopilotClient } = await import("@github/copilot-sdk");
  const client = new CopilotClient({ logLevel: "error" });
  await client.start();
  return client;
}

async function stopClient(client) {
  await Promise.race([client.stop(), new Promise((r) => setTimeout(r, 5000))]);
}

function printStatus() {
  const runs = registry.listRuns({ extraRepo: explicitRepo ?? cwd })
    .filter((s) => !explicitRepo || resolve(s.repo) === explicitRepo);
  if (runs.length === 0) return console.log(explicitRepo ? `No Jarvis runs in ${explicitRepo}` : "No Jarvis runs yet");
  for (const s of runs) {
    console.log(`${s.ticket.padEnd(12)} ${basename(s.repo).padEnd(24)} ${describeState(s).padEnd(40)} ${(s.usage?.cost ?? 0).toFixed(1)} req  updated ${s.updatedAt}`);
  }
}

async function check() {
  const client = await createClient();
  try {
    const { ok, lines } = await checkSetup(client, explicitRepo ?? cwd);
    for (const line of lines) console.log(line);
    if (!ok) process.exitCode = 1;
  } finally {
    await stopClient(client);
  }
}

function createEngine(client, { ticket, repo, quick, fresh, review }) {
  const engine = new Orchestrator({ client, rules: loadRules(), ticket, repo, quick, resume: !fresh, review });
  engine.on("error", () => {});
  if (notifyOn) {
    engine.on("activity", (entry) => {
      const note = notificationFor(entry, ticket);
      if (note) notify(note);
    });
  }
  return engine;
}

async function runHeadless(engine, client) {
  const icons = { tool: "→", allow: "✔", deny: "✖", skill: "📘", phase: "▶", gate: "🛑", error: "⚠", info: "ℹ" };
  const t0 = Date.now();
  engine.on("activity", (a) => console.log(`[${((a.at - t0) / 1000).toFixed(1).padStart(6)}s] ${icons[a.kind] ?? "·"} ${a.text}`));
  engine.on("error", () => {});
  await engine.start();
  const s = engine.state;
  if (s.lastMessage) console.log(`\n${s.lastMessage}\n`);
  console.log(`State: ${s.phase === "done" ? "done" : s.gate ?? s.phase}. Usage: ${s.usage.calls} calls, ${s.usage.cost.toFixed(1)} req.`);
  if (s.phase !== "done") console.log(`Continue with: jarvis ${s.ticket} --repo ${s.repo}`);
  await stopClient(client);
}

async function runApp(initial) {
  const client = await createClient();
  const engines = new Map();
  const services = {
    ...registry,
    loadState: (repo, ticket) => { try { return loadState(repo, ticket); } catch { return null; } },
    isRepo: isGitRepo,
    createEngine: (opts) => createEngine(client, opts),
    runCheck: () => checkSetup(client, cwd),
    toggleVoice: () => {
      const on = !existsSync(VOICE_FLAG);
      execFile(ANNOUNCE, [on ? "--on" : "--off"], () => {});
      return `Spoken updates ${on ? "on" : "off"}.`;
    },
    notifyPermission: (prompt) => notifyOn && notify({ title: `Jarvis · ${prompt.ticket} needs permission`, message: prompt.text }),
  };
  const app = render(React.createElement(Root, { cwd, engines, services, initial }), { exitOnCtrlC: false });
  await app.waitUntilExit();
  // A turn still running is stopped; it stays saved as pending and re-runs when the ticket is opened again.
  for (const engine of engines.values()) if (engine.state.busy) engine.shutdown();
  await stopClient(client);
  console.log("Progress saved. Run jarvis to pick up where you left off.");
  process.exit(0);
}

async function main() {
  const command = positional[0];
  if (flag("--help") || command === "help") return console.log(HELP);
  if (command === "status") return printStatus();
  if (command === "check") return check();
  if (explicitRepo && !isGitRepo(explicitRepo)) fail(`${explicitRepo} is not a git repository`);
  if (!existsSync(DEFAULT_RULES_PATH)) fail(`permission rules not found at ${DEFAULT_RULES_PATH} (run ./install.sh)`);

  let ticket;
  if (command) {
    ticket = command.toUpperCase();
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(ticket)) fail(`"${command}" doesn't look like a Jira ticket key`);
  }
  const options = { quick: flag("--quick"), fresh: flag("--fresh"), review: flag("--no-review") ? false : undefined };
  const headless = flag("--headless") || !process.stdin.isTTY;
  if (!headless) return runApp(ticket ? { ticket, repo: explicitRepo, ...options } : null);
  if (!ticket) return console.log(HELP);

  // Headless never asks: the ticket's known repo, --repo, or the repo you're in.
  const repo = registry.resolveRepo({ ticket, explicit: explicitRepo, cwd }) ?? repoRoot(cwd);
  if (!repo) fail(`${ticket} is new and ${cwd} isn't a git repository: add --repo <path>`);
  registry.recordRun(ticket, repo);
  const client = await createClient();
  const engine = createEngine(client, { ticket, repo, ...options });
  process.on("SIGINT", async () => {
    engine.shutdown();
    console.log("\nInterrupted. Progress saved; the current turn will re-run when you resume.");
    await stopClient(client);
    process.exit(130);
  });
  return runHeadless(engine, client);
}

main().catch((e) => fail(e.message));
