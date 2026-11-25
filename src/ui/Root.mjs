import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp } from "ink";
import { resolve } from "node:path";
import { App } from "./App.mjs";
import { Home } from "./Home.mjs";
import { RepoPicker } from "./RepoPicker.mjs";

const h = React.createElement;
const TICKET = /^[A-Z][A-Z0-9]+-\d+$/;

export const HELP_TEXT = `Type a ticket key to start or continue it:  PROJ-123  [--quick] [--fresh] [--no-review] [--repo <path>]
/repos                 show the folders searched for repos
/repos add <folder>    search another folder      /repos remove <folder>   stop searching a folder
/repo <path>           use this repo for the next new ticket (skips the picker)   /repo  clear it
/forget <TICKET>       remove a ticket from this list (doesn't change the repo)
/check                 check the agents and skills are installed
/voice                 spoken updates on/off
/quit                  leave Jarvis (progress is saved)`;

/** Parse "PROJ-123 --quick --repo ~/x" into { ticket, quick, fresh, review, repo }, or null if it isn't a ticket. */
export function parseTicketCommand(text) {
  const words = text.trim().split(/\s+/);
  const ticket = words[0]?.toUpperCase();
  if (!TICKET.test(ticket ?? "")) return null;
  const repoAt = words.indexOf("--repo");
  return {
    ticket,
    quick: words.includes("--quick"),
    fresh: words.includes("--fresh"),
    review: words.includes("--no-review") ? false : undefined,
    repo: repoAt > 0 ? words[repoAt + 1] : undefined,
  };
}

// Would opening this saved state make the AI do work? (No when it's waiting at a checkpoint or finished.)
const wouldRun = (state, fresh) => fresh || !state || (!state.gate && state.phase !== "done");

/**
 * The Jarvis app: home screen, repo picker and one screen per ticket. Only one ticket works at a time.
 * `services` keeps file system, Copilot and process access out of the UI (and lets tests fake them).
 */
export function Root({ cwd, engines, services, initial, onQuit }) {
  const { exit } = useApp();
  const [screen, setScreen] = useState({ name: "home" });
  const [notice, setNotice] = useState(null);
  const [nextRepo, setNextRepo] = useState(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [, setTick] = useState(0);
  const detachers = useRef(new Map());
  const bump = useCallback(() => setTick((x) => x + 1), []);

  const busyTicket = () => [...engines.values()].find((e) => e.state.busy)?.state.ticket ?? null;

  const quit = () => { onQuit?.(); exit(); };

  const attach = (engine) => {
    const ticket = engine.state.ticket;
    detachers.current.get(ticket)?.();
    const onState = () => bump();
    const onPermission = (prompt) => {
      services.notifyPermission?.(prompt);
      setNotice(`⚠️ ${ticket} needs your permission: ${prompt.text}. Open ${ticket} to answer.`);
    };
    engine.on("state", onState);
    engine.on("permission", onPermission);
    detachers.current.set(ticket, () => { engine.off("state", onState); engine.off("permission", onPermission); });
  };

  const launch = (ticket, repo, opts = {}) => {
    const busy = busyTicket();
    const saved = opts.fresh ? null : services.loadState(repo, ticket);
    if (busy && busy !== ticket && wouldRun(saved, opts.fresh)) {
      setScreen({ name: "home" });
      return setNotice(`${busy} is working. Only one ticket works at a time: start ${ticket} once ${busy} reaches a checkpoint.`);
    }
    services.recordRun(ticket, repo);
    setNextRepo(null);
    const engine = services.createEngine({ ticket, repo, quick: opts.quick, fresh: opts.fresh, review: opts.review });
    engines.set(ticket, engine);
    attach(engine);
    setNotice(null);
    setScreen({ name: "ticket", ticket });
    engine.start().catch((e) => setNotice(`⚠️ ${ticket}: ${e.message}`));
  };

  const openTicket = (ticket, opts = {}) => {
    const existing = engines.get(ticket);
    if (existing && !opts.fresh) {
      setNotice(null);
      return setScreen({ name: "ticket", ticket });
    }
    if (existing?.state.busy) return setNotice(`${ticket} is working; wait for a checkpoint before starting it again.`);
    const explicit = opts.repo ?? nextRepo;
    const repo = services.resolveRepo({ ticket, explicit: explicit ? resolve(cwd, explicit) : undefined, cwd });
    if (!repo) {
      setNotice(null);
      return setScreen({ name: "picker", ticket, opts, entries: services.pickerEntries({ ticket, cwd }) });
    }
    launch(ticket, repo, opts);
  };

  const command = (text) => {
    setConfirmQuit(false);
    const [name, ...rest] = text.split(/\s+/);
    const arg = rest.join(" ");
    switch (name) {
      case "/help": return setNotice(HELP_TEXT);
      case "/quit": case "/exit": {
        const busy = busyTicket();
        if (busy && !confirmQuit) {
          setConfirmQuit(true);
          return setNotice(`${busy} is working. Type /quit again to stop it (it re-runs from the same point next time).`);
        }
        return quit();
      }
      case "/check":
        setNotice("Checking agents and skills…");
        return services.runCheck().then((r) => setNotice(r.lines.join("\n")), (e) => setNotice(`⚠️ ${e.message}`));
      case "/voice": return setNotice(services.toggleVoice());
      case "/repos": {
        const [sub, ...dir] = rest;
        if (sub === "add" && dir.length) services.addRoot(dir.join(" "));
        else if (sub === "remove" && dir.length) services.removeRoot(dir.join(" "));
        else if (sub) return setNotice("Usage: /repos, /repos add <folder>, /repos remove <folder>");
        return setNotice(`Searching for repos in:\n${services.searchRoots().map((r) => `  ${r}`).join("\n") || "  (none)"}`);
      }
      case "/repo": {
        if (!arg) { setNextRepo(null); return setNotice("Next new ticket will ask which repo to use."); }
        const path = resolve(cwd, arg.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
        if (!services.isRepo(path)) return setNotice(`⚠️ ${path} isn't a git repository.`);
        setNextRepo(path);
        return setNotice(`The next new ticket will use ${path}.`);
      }
      case "/forget": {
        const ticket = arg.toUpperCase();
        if (!TICKET.test(ticket)) return setNotice("Usage: /forget <TICKET>");
        if (engines.get(ticket)?.state.busy) return setNotice(`${ticket} is working; wait for a checkpoint first.`);
        detachers.current.get(ticket)?.();
        detachers.current.delete(ticket);
        engines.delete(ticket);
        services.forgetRun(ticket);
        return setNotice(`${ticket} removed from the list. Its branch and .jarvis/${ticket} folder are untouched.`);
      }
      default: {
        const parsed = parseTicketCommand(text);
        if (parsed) return openTicket(parsed.ticket, parsed);
        return setNotice(`"${text}" isn't a ticket key or a command. Type /help.`);
      }
    }
  };

  // Listen to every open ticket (including ones handed in), so permission requests and progress reach the home screen.
  useEffect(() => {
    for (const engine of engines.values()) if (!detachers.current.has(engine.state.ticket)) attach(engine);
  });

  useEffect(() => {
    if (initial?.ticket) openTicket(initial.ticket, initial);
    return () => { for (const off of detachers.current.values()) off(); };
  }, []);

  const runs = useMemo(() => {
    if (screen.name !== "home") return [];
    const byTicket = new Map(services.listRuns({ extraRepo: cwd }).map((s) => [s.ticket, s]));
    for (const engine of engines.values()) byTicket.set(engine.state.ticket, engine.state);
    return [...byTicket.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  });

  const banner = notice && screen.name !== "home"
    ? h(Box, { paddingX: 1 }, h(Text, { color: "yellow", wrap: "truncate-end" }, notice))
    : null;

  if (screen.name === "picker") {
    return h(Box, { flexDirection: "column" },
      h(RepoPicker, {
        ticket: screen.ticket,
        entries: screen.entries,
        cloneRoot: services.searchRoots()[0] ?? cwd,
        onChoose: (repo) => launch(screen.ticket, repo, screen.opts),
        onCancel: () => setScreen({ name: "home" }),
        onClone: (spec) => services.cloneRepo(spec, services.searchRoots()[0] ?? cwd),
      }));
  }

  if (screen.name === "ticket" && engines.get(screen.ticket)) {
    const busy = busyTicket();
    return h(Box, { flexDirection: "column" },
      banner,
      h(App, {
        key: screen.ticket,
        engine: engines.get(screen.ticket),
        onBack: () => { setNotice(null); setScreen({ name: "home" }); },
        onQuit,
        blockedBy: busy && busy !== screen.ticket ? busy : null,
      }));
  }

  return h(Home, {
    runs,
    notice,
    cwd,
    onOpen: (ticket) => openTicket(ticket),
    onSubmit: command,
    onQuit: () => command("/quit"),
  });
}
