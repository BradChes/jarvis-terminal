import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateShell, expandHome, isRegexRule, loadRules, parseRules } from "../src/permissions.mjs";
import { notificationFor, notify, notifyCommand } from "../src/notify.mjs";
import { buildCli, findObjectSpan, toCliPattern, updateVsCodeSettings } from "../scripts/sync-rules.mjs";

// The rules in this repo, so the tests pass before install.sh has linked them into ~/.copilot.
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const RULES = join(REPO, "copilot/skills/ticket-to-pr/permissions.json");
const rules = loadRules(RULES);
const decide = (cmd) => evaluateShell(rules, { fullCommandText: cmd }).decision;

test("shared rules: allow, deny and ask decisions", () => {
  assert.equal(decide("xcodebuild test -scheme X"), "allow");
  assert.equal(decide("cd repo && git add a.swift && git commit -m 'T: Step 1'"), "allow");
  assert.equal(decide("git commit --no-verify -m x"), "deny");
  assert.equal(decide("git status; rm -rf build"), "deny", "any denied segment denies the whole command");
  assert.equal(decide("git switch --discard-changes main"), "deny");
  assert.equal(decide("TWG_AGENT_DEFAULTS=1 twg jira workitem get P-1"), "allow");
  assert.equal(decide("twg jira workitem comment create --issue-id P-1 --body x"), "deny");
  assert.equal(decide("twg jira workitem comment create --help"), "allow");
  assert.equal(decide("find . -name x -delete"), "deny");
  assert.equal(decide("python3 -c 'print(1)'"), "ask");
  assert.equal(decide("xcrun simctl install ABC My.app && xcrun simctl launch ABC com.example"), "allow");
  assert.equal(decide("xcrun xcresulttool export attachments --path r.xcresult --output-path out"), "allow");
  assert.equal(decide("xcrun simctl erase all"), "deny");
  assert.equal(decide("xcrun simctl delete ABC"), "deny");
  assert.equal(decide("/usr/libexec/PlistBuddy -c 'Set :X 1' Info.plist"), "ask", "only Print is allowed");
  // Publishing a ready PR and responding to review comments
  assert.equal(decide("gh pr create --base main --title T --body-file b.md --reviewer @copilot"), "allow");
  assert.equal(decide("gh pr edit 7 --add-reviewer @copilot"), "allow");
  assert.equal(decide("gh pr edit 7 --add-reviewer someone"), "ask");
  assert.equal(decide("gh api repos/o/r/pulls/7/comments --paginate"), "allow");
  assert.equal(decide("gh api repos/o/r/pulls/7/comments -X POST -f body=x"), "ask", "only reads, and replies to existing comments");
  assert.equal(decide("gh api repos/o/r/pulls/7/comments/99/replies -F body=@reply.md"), "allow");
  assert.equal(decide("gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -F id=PRRT_1"), "allow");
  assert.equal(decide("gh api graphql -f query='mutation{deleteRepository(input:{})}'"), "ask");
  assert.equal(decide("git push"), "allow");
  for (const blocked of ["gh pr merge 7 --squash", "gh pr close 7", "gh pr ready 7 --undo", "git push --force-with-lease",
    "git push origin +main", "git push --delete origin x", "git branch -D feat/x", "gh api -X DELETE repos/o/r/pulls/comments/1"]) {
    assert.equal(decide(blocked), "deny", blocked);
  }
  assert.equal(decide(`${homedir()}/.copilot/skills/ticket-to-pr/announce.sh "hi"`), "allow");
});

test("$HOME at the start of a rule becomes the user's home folder", () => {
  const raw = expandHome({ allow: ["$HOME/bin/a.sh", "${HOME}/b.sh", "echo $HOME"], deny: ["rm"], cliExtraAllow: ["shell($HOME/x)"] }, "/home/me");
  assert.deepEqual(raw.allow, ["/home/me/bin/a.sh", "/home/me/b.sh", "echo $HOME"]);
  assert.deepEqual(raw.deny, ["rm"]);
  assert.deepEqual(raw.cliExtraAllow, ["shell($HOME/x)"], "only a leading $HOME is expanded");
  assert.equal(evaluateShell(parseRules(raw), { fullCommandText: "/home/me/bin/a.sh hi" }).decision, "allow");
});

test("absolute paths are prefix rules, not regexes", () => {
  assert.equal(isRegexRule("/Users/me/bin/tool.sh"), false);
  assert.equal(isRegexRule("/^git push/"), true);
  assert.equal(isRegexRule("/abc/i"), true);
});

test("runtime-parsed segments are used when provided", () => {
  const r = parseRules({ allow: ["git status"], deny: [] });
  const request = { fullCommandText: "ignored", commandSegments: [{ fullCommandText: "git status --short" }] };
  assert.equal(evaluateShell(r, request).decision, "allow");
});

test("CLI conversion never broadens a rule, and skips allows that would bypass an unexpressible deny", () => {
  assert.equal(toCliPattern("git commit"), "shell(git commit)");
  assert.equal(toCliPattern("git checkout -b"), null, "would become 'git checkout', which includes 'checkout --'");
  assert.equal(toCliPattern("xcrun simctl list"), null);
  assert.equal(toCliPattern("xcodebuild"), "shell(xcodebuild)");
  assert.equal(toCliPattern("/^git/"), null);

  const cli = buildCli({ allow: ["git switch", "git status"], deny: ["/^git switch\\b.*--force/", "rm"], cliExtraAllow: ["write"] });
  assert.deepEqual(cli.allow, ["shell(git status)", "write"]);
  assert.deepEqual(cli.deny, ["shell(rm)"]);
  assert.ok(cli.skipped.some((s) => s.startsWith("allow git switch")));
});

test("VS Code sync replaces only the autoApprove block and keeps other settings and comments", () => {
  const raw = { allow: ["git status"], deny: ["rm"] };
  const before = `{
    // my comment with { braces }
    "editor.fontSize": 13,
    "chat.tools.terminal.autoApprove": {
        "old \\"quoted\\" }": true,
        "nested": { "x": 1 }
    },
    "after": "kept"
}`;
  const after = updateVsCodeSettings(before, raw);
  assert.match(after, /\/\/ my comment with \{ braces \}/);
  assert.match(after, /"after": "kept"/);
  assert.doesNotMatch(after, /old/);
  const block = after.slice(...findObjectSpan(after, "chat.tools.terminal.autoApprove"));
  assert.deepEqual(JSON.parse(block), { "git status": true, rm: false });

  const inserted = updateVsCodeSettings(`{\n    "a": 1\n}\n`, raw);
  assert.deepEqual(JSON.parse(inserted)["chat.tools.terminal.autoApprove"], { "git status": true, rm: false });
});

test("sync-rules writes a CLI launcher matching the shared rules, even when started through a symlinked path", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-sync-"));
  symlinkSync(REPO, join(dir, "link"));
  const out = join(dir, "copilot-ticket.sh");
  execFileSync("node", [join(dir, "link", "scripts/sync-rules.mjs"), "--write", "--cli-only"], {
    env: { ...process.env, JARVIS_RULES: RULES, JARVIS_CLI_LAUNCHER: out },
  });
  const launcher = readFileSync(out, "utf8");
  for (const p of buildCli(rules.raw).allow) assert.ok(launcher.includes(`--allow-tool '${p}'`), p);
  assert.ok(launcher.includes("--deny-tool 'shell(rm)'"));
});

test("desktop notifications: only checkpoints and stops, with message text passed as arguments", () => {
  assert.equal(notificationFor({ kind: "tool", text: "git status" }, "T-1"), null);
  assert.deepEqual(notificationFor({ kind: "gate", text: "Step 2 of 3 is ready" }, "T-1"), { title: "Jarvis · T-1", message: "Step 2 of 3 is ready" });
  assert.match(notificationFor({ kind: "error", text: "stopped" }, "T-1").title, /needs you/);

  const note = { title: "Jarvis", message: 'say "hi"; do shell script "rm -rf /"' };
  const [cmd, args] = notifyCommand("darwin", note);
  assert.equal(cmd, "osascript");
  assert.deepEqual(args.slice(-2), [note.title, note.message]);
  assert.ok(!args.slice(0, -2).some((a) => a.includes("rm -rf")), "message is never part of the script");
  assert.deepEqual(notifyCommand("linux", note), ["notify-send", [note.title, note.message]]);
  assert.equal(notifyCommand("win32", note), null);

  const calls = [];
  notify(note, { platform: "darwin", run: (...a) => calls.push(a) });
  notify(note, { platform: "win32", run: (...a) => calls.push(a) });
  assert.equal(calls.length, 1);
  assert.doesNotThrow(() => notify(note, { platform: "darwin", run: () => { throw new Error("no osascript"); } }));
});
