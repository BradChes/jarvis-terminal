import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const git = (repo, args) => {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch {
    return null;
  }
};

// Everything generated for a ticket lives in <repo>/.jarvis/<TICKET>/.
export const notesDir = (repo) => join(repo, ".jarvis");
export const ticketDir = (repo, ticket) => join(notesDir(repo), ticket);
export const planPath = (repo, ticket) => join(ticketDir(repo, ticket), "plan.md");
export const prDraftPath = (repo, ticket) => join(ticketDir(repo, ticket), "pr.md");
export const reviewPath = (repo, ticket) => join(ticketDir(repo, ticket), "review.md");
export const testReportPath = (repo, ticket) => join(ticketDir(repo, ticket), "test.md");
export const testDir = (repo, ticket) => join(ticketDir(repo, ticket), "test");
export const statePath = (repo, ticket) => join(ticketDir(repo, ticket), "jarvis.json");
export const feedbackPath = (repo, ticket) => join(ticketDir(repo, ticket), "feedback.md");

/**
 * Keep the tester's working folder small: only the latest results-<n>.xcresult and attachments-<n> are kept,
 * and build folders (from older versions of the tester) are removed. Screenshots in screens/ are kept.
 */
export function pruneTestRuns(repo, ticket) {
  const dir = testDir(repo, ticket);
  if (!existsSync(dir)) return;
  const names = readdirSync(dir);
  const runs = names.map((n) => Number(n.match(/^(?:results|attachments)-(\d+)/)?.[1])).filter(Boolean);
  const latest = Math.max(0, ...runs);
  for (const name of names) {
    const n = Number(name.match(/^(?:results|attachments)-(\d+)/)?.[1]);
    if ((n && n !== latest) || name === "build" || name === "driver-build") rmSync(join(dir, name), { recursive: true, force: true });
  }
}

export const isGitRepo = (repo) => git(repo, ["rev-parse", "--is-inside-work-tree"]) === "true";
/** Top folder of the repo containing `path`, or null if it isn't in a git repo. */
export const repoRoot = (path) => git(path, ["rev-parse", "--show-toplevel"]);

/** Make sure <repo>/.jarvis exists and is ignored by git (global ignore or the repo's info/exclude). */
const ignoredRepos = new Set(); // repos already checked this run, so saving progress doesn't start git every time

export function ensureNotesDir(repo) {
  mkdirSync(notesDir(repo), { recursive: true });
  if (ignoredRepos.has(repo)) return;
  ignoredRepos.add(repo);
  if (git(repo, ["check-ignore", "-q", ".jarvis/x"]) === null) {
    const common = git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (common) {
      const exclude = join(common, "info", "exclude");
      mkdirSync(join(exclude, ".."), { recursive: true });
      appendFileSync(exclude, "\n.jarvis/\n");
    }
  }
}

export const defaultBase = (repo) =>
  (git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) ?? "origin/main").replace(/^origin\//, "");

export const currentBranch = (repo) => git(repo, ["branch", "--show-current"]) ?? "";
export const stagedStat = (repo) => git(repo, ["diff", "--cached", "--stat"]) ?? "";
/** File summary followed by the full, colourised staged diff. */
export function stagedDiff(repo) {
  const stat = stagedStat(repo);
  if (!stat) return "";
  return `${stat}\n\n${git(repo, ["-c", "color.ui=always", "diff", "--cached"]) ?? ""}`;
}
export const hasStaged = (repo) => stagedStat(repo).length > 0;
export const commitsAhead = (repo, base = defaultBase(repo)) =>
  (git(repo, ["log", "--oneline", `origin/${base}..HEAD`]) ?? "").split("\n").filter(Boolean);

export function loadState(repo, ticket) {
  const file = statePath(repo, ticket);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function saveState(repo, state) {
  ensureNotesDir(repo);
  mkdirSync(ticketDir(repo, state.ticket), { recursive: true });
  writeFileSync(statePath(repo, state.ticket), `${JSON.stringify(state, null, 2)}\n`);
}

export function listStates(repo) {
  const dir = notesDir(repo);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(statePath(repo, e.name)))
    .map((e) => JSON.parse(readFileSync(statePath(repo, e.name), "utf8")));
}
