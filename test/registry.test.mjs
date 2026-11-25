import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as registry from "../src/registry.mjs";
import { saveState } from "../src/repo.mjs";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "jarvis-registry-")));
let roots;

function makeRepo(path) {
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: path });
  return path;
}

const saveRun = (repo, ticket, patch = {}) =>
  saveState(repo, { ticket, repo, phase: "plan", gate: "plan-review", usage: { cost: 1 }, updatedAt: new Date().toISOString(), ...patch });

beforeEach(() => {
  process.env.JARVIS_HOME = tmp();
  roots = tmp();
  registry.saveIndex({ ...registry.loadIndex(), roots: [roots] });
});

test("finds repos a few folders down, without looking inside repos or build folders", () => {
  const a = makeRepo(join(roots, "Work", "iOS", "app-one"));
  const b = makeRepo(join(roots, "Personal", "app-two"));
  makeRepo(join(a, "Packages", "nested"));
  makeRepo(join(roots, "Work", "node_modules", "dep"));
  makeRepo(join(roots, "a", "b", "c", "d", "too-deep"));
  assert.deepEqual(registry.findRepos([roots]), [a, b]);
});

test("existing tickets reopen in their repo; a new ticket is never auto-assigned from its Jira project", () => {
  const ios = makeRepo(join(roots, "ios-app"));
  const other = makeRepo(join(roots, "other-app"));
  saveRun(ios, "PROJ-1");
  registry.recordRun("PROJ-1", ios);

  assert.equal(registry.resolveRepo({ ticket: "PROJ-1" }), ios);
  assert.equal(registry.resolveRepo({ ticket: "PROJ-2" }), null, "new ticket in a known project still asks");
  assert.equal(registry.resolveRepo({ ticket: "PROJ-2", cwd: ios }), null, "being inside a repo doesn't decide either");
  assert.equal(registry.resolveRepo({ ticket: "PROJ-2", explicit: other }), other);

  saveRun(other, "OLD-9");
  assert.equal(registry.resolveRepo({ ticket: "OLD-9", cwd: join(other) }), other, "progress saved before the index existed");
});

test("picker lists project repos, then the current folder, recent repos and everything else, without duplicates", () => {
  const ios = makeRepo(join(roots, "ios-app"));
  const web = makeRepo(join(roots, "web-app"));
  const here = makeRepo(join(roots, "here-app"));
  const rest = makeRepo(join(roots, "zzz-app"));
  saveRun(web, "WEB-1");
  registry.recordRun("WEB-1", web);
  saveRun(ios, "PROJ-1");
  registry.recordRun("PROJ-1", ios);

  // Reach the same repos through a symlink (like /var vs /private/var on macOS): each must still be listed once.
  const link = join(tmp(), "link");
  symlinkSync(roots, link);
  registry.saveIndex({ ...registry.loadIndex(), roots: [link] });
  const entries = registry.pickerEntries({ ticket: "PROJ-7", cwd: join(link, "here-app") });
  assert.deepEqual(entries.map((e) => [e.name, e.tag]), [
    ["ios-app", "used for PROJ"],
    ["here-app", "current folder"],
    ["web-app", "recent"],
    ["zzz-app", ""],
  ]);
  assert.equal(entries.at(-1).path, rest);
});

test("the run list drops tickets whose progress is gone, and imports older runs the first time", () => {
  const repo = makeRepo(join(roots, "ios-app"));
  saveRun(repo, "PROJ-1", { updatedAt: "2026-01-01T00:00:00Z" });
  registry.importExistingRuns();
  assert.deepEqual(registry.listRuns().map((s) => s.ticket), ["PROJ-1"]);
  assert.deepEqual(registry.loadIndex().projects.PROJ, [repo]);

  registry.recordRun("GONE-1", join(roots, "deleted"));
  assert.deepEqual(registry.listRuns().map((s) => s.ticket), ["PROJ-1"]);
  registry.forgetRun("PROJ-1");
  assert.deepEqual(registry.listRuns().map((s) => s.ticket), []);
});

test("search folders can be added and removed", () => {
  registry.addRoot("~/Elsewhere");
  registry.addRoot("~/Elsewhere");
  assert.equal(registry.loadIndex().roots.filter((r) => r === "~/Elsewhere").length, 1);
  assert.ok(registry.searchRoots().at(-1).endsWith("/Elsewhere"));
  registry.removeRoot("~/Elsewhere");
  assert.deepEqual(registry.searchRoots(), [roots]);
});

test("cloning validates the repo name and calls gh with an argument list", async () => {
  assert.deepEqual(registry.parseRepoSpec("example-org/my-ios-app"), { spec: "example-org/my-ios-app", name: "my-ios-app" });
  assert.deepEqual(registry.parseRepoSpec("https://github.com/example-org/app.git"), { spec: "example-org/app", name: "app" });
  assert.equal(registry.parseRepoSpec("example-org/app; rm -rf ~"), null);
  assert.equal(registry.parseRepoSpec("-x/app"), null);

  const calls = [];
  const run = (cmd, args, cb) => { calls.push([cmd, ...args]); cb(null, "", ""); };
  const dest = await registry.cloneRepo("example-org/new-app", roots, { run });
  assert.equal(dest, join(roots, "new-app"));
  assert.deepEqual(calls, [["gh", "repo", "clone", "example-org/new-app", join(roots, "new-app")]]);

  await assert.rejects(registry.cloneRepo("not a repo", roots, { run }), /isn't a GitHub repo/);
  makeRepo(join(roots, "exists"));
  await assert.rejects(registry.cloneRepo("example-org/exists", roots, { run }), /already exists/);
  const failing = (cmd, args, cb) => cb(new Error("exit 1"), "", "repository not found");
  await assert.rejects(registry.cloneRepo("example-org/missing", roots, { run: failing }), /repository not found/);
  assert.ok(!existsSync(join(roots, "missing")));
});
