import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { loadState, listStates, repoRoot, statePath } from "./repo.mjs";

// Global (cross-repo) record of Jarvis runs. Each ticket's progress still lives in <repo>/.jarvis/<TICKET>/jarvis.json;
// this file only remembers which repo each ticket is in, recent repos, repos used per Jira project and where to look for repos.

const RECENT_LIMIT = 10;
const SKIP_DIRS = new Set(["node_modules", "Pods", "DerivedData", "Carthage", "build", "vendor"]);

export const jarvisHome = () => process.env.JARVIS_HOME ?? join(homedir(), ".copilot", "jarvis");
export const indexPath = () => join(jarvisHome(), "index.json");

export const expandHome = (path) => (path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
/** The real path (symlinks resolved), so the same repo is never listed twice under different names. */
export const canonical = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };

export const projectKey = (ticket) => ticket.split("-")[0];

const emptyIndex = () => ({ version: 1, runs: {}, projects: {}, roots: ["~/Repositories"], recent: [] });

export function loadIndex() {
  try {
    return { ...emptyIndex(), ...JSON.parse(readFileSync(indexPath(), "utf8")) };
  } catch {
    return emptyIndex();
  }
}

export function saveIndex(index) {
  mkdirSync(jarvisHome(), { recursive: true });
  const tmp = `${indexPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`);
  renameSync(tmp, indexPath());
}

const update = (fn) => {
  const index = loadIndex();
  fn(index);
  saveIndex(index);
  return index;
};

const moveToFront = (list = [], item) => [item, ...list.filter((x) => x !== item)];

/** Remember that `ticket` runs in `repo`; also moves the repo to the front of its project's and the recent list. */
export const recordRun = (ticket, path) => update((index) => {
  const repo = canonical(path);
  index.runs[ticket] = { repo, updatedAt: new Date().toISOString() };
  const key = projectKey(ticket);
  index.projects[key] = moveToFront(index.projects[key], repo).slice(0, RECENT_LIMIT);
  index.recent = moveToFront(index.recent, repo).slice(0, RECENT_LIMIT);
});

export const forgetRun = (ticket) => update((index) => { delete index.runs[ticket]; });

export const searchRoots = (index = loadIndex()) => index.roots.map((r) => resolve(expandHome(r)));

export const addRoot = (dir) => update((index) => {
  const absolute = resolve(expandHome(dir));
  if (!index.roots.some((r) => resolve(expandHome(r)) === absolute)) index.roots.push(dir);
});

export const removeRoot = (dir) => update((index) => {
  const absolute = resolve(expandHome(dir));
  index.roots = index.roots.filter((r) => resolve(expandHome(r)) !== absolute);
});

/**
 * Every known run whose progress file still exists, newest first.
 * Also picks up runs saved in `extraRepo` (e.g. the current folder) before the global index existed.
 */
export function listRuns({ extraRepo } = {}) {
  if (!existsSync(indexPath())) importExistingRuns();
  const runs = new Map();
  for (const [ticket, { repo }] of Object.entries(loadIndex().runs)) {
    const state = existsSync(statePath(repo, ticket)) ? safeLoad(repo, ticket) : null;
    if (state) runs.set(ticket, state);
  }
  const extra = extraRepo && repoRoot(extraRepo);
  if (extra) {
    for (const state of safeList(extra)) if (!runs.has(state.ticket)) runs.set(state.ticket, state);
  }
  return [...runs.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/** First run only: find progress saved in repos under the search folders before the global index existed. */
export function importExistingRuns() {
  const index = loadIndex();
  for (const repo of findRepos(searchRoots(index))) {
    for (const state of safeList(repo)) {
      if (index.runs[state.ticket]) continue;
      index.runs[state.ticket] = { repo, updatedAt: state.updatedAt };
      const key = projectKey(state.ticket);
      if (!(index.projects[key] ?? []).includes(repo)) index.projects[key] = [...(index.projects[key] ?? []), repo];
    }
  }
  saveIndex(index);
  return index;
}

const safeLoad = (repo, ticket) => { try { return loadState(repo, ticket); } catch { return null; } };
const safeList = (repo) => { try { return listStates(repo); } catch { return []; } };

/**
 * The repo an existing ticket already runs in, or null for a new ticket (which needs the picker).
 * `explicit` (--repo or /repo) always wins. `cwd` is checked for progress saved before the global index existed.
 */
export function resolveRepo({ ticket, explicit, cwd }) {
  if (explicit) return canonical(explicit);
  const known = loadIndex().runs[ticket]?.repo;
  if (known && existsSync(statePath(known, ticket))) return known;
  const here = cwd && repoRoot(cwd);
  if (here && existsSync(statePath(here, ticket))) return here;
  return null;
}

/** Git repos under `roots`, up to `depth` folders down. Doesn't look inside a repo once found. */
export function findRepos(roots, depth = 4) {
  const found = new Set();
  const walk = (dir, level) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === ".git")) { found.add(canonical(dir)); return; }
    if (level >= depth) return;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(join(dir, e.name), level + 1);
    }
  };
  for (const root of roots) walk(root, 0);
  return [...found].sort((a, b) => basename(a).localeCompare(basename(b)));
}

/**
 * Picker entries for a new ticket, best guesses first: repos used for this Jira project, the current folder,
 * other recent repos, then everything found under the search folders. Nothing is chosen automatically.
 */
export function pickerEntries({ ticket, cwd, index = loadIndex(), scanned = findRepos(searchRoots(index)) }) {
  const entries = [];
  const seen = new Set();
  const add = (path, tag) => {
    if (!existsSync(path)) return;
    const abs = canonical(path);
    if (seen.has(abs)) return;
    seen.add(abs);
    entries.push({ path: abs, name: basename(abs), tag });
  };
  const key = projectKey(ticket);
  for (const repo of index.projects[key] ?? []) add(repo, `used for ${key}`);
  const here = cwd && repoRoot(cwd);
  if (here) add(here, "current folder");
  for (const repo of index.recent ?? []) add(repo, "recent");
  for (const repo of scanned) add(repo, "");
  return entries;
}

/** Accepts owner/name or a GitHub URL; returns { spec, name } or null. */
export function parseRepoSpec(input) {
  const text = input.trim().replace(/\.git$/, "");
  const match = text.match(/^(?:https:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match || match[1].startsWith("-") || match[2].startsWith("-")) return null;
  return { spec: `${match[1]}/${match[2]}`, name: match[2] };
}

/** Clone with the GitHub CLI into `root/<name>` and return the new path. */
export function cloneRepo(input, root, { run = execFile } = {}) {
  const parsed = parseRepoSpec(input);
  if (!parsed) return Promise.reject(new Error(`"${input}" isn't a GitHub repo (expected owner/name)`));
  const dest = join(root, parsed.name);
  if (existsSync(dest)) return Promise.reject(new Error(`${dest} already exists`));
  mkdirSync(root, { recursive: true });
  return new Promise((resolvePromise, reject) => {
    run("gh", ["repo", "clone", parsed.spec, dest], (error, _stdout, stderr) => {
      if (error) reject(new Error(`gh repo clone failed: ${String(stderr || error.message).trim()}`));
      else resolvePromise(dest);
    });
  });
}
