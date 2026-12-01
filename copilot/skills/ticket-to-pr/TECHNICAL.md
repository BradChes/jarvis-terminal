# Ticket-to-PR Workflow: Technical Reference

The plain-English overview and first-time setup are in [README.md](./README.md). This page covers how the workflow is built.

## 1. Key Concepts: Skills vs. Custom Agents

* **Agent Skills (`~/.copilot/skills/<name>/SKILL.md`):** Reusable instruction playbooks that Copilot loads progressively on demand, keeping context-window token usage low across both **VS Code Copilot** and **GitHub Copilot CLI**. Skills define the workflow steps, conventions, and approval gates, but they cannot select an AI model on their own.
* **Custom Agents (`~/.copilot/agents/<name>.agent.md`):** Specialized subagents that specify `model:` in YAML frontmatter, enabling automatic model switching per phase while delegating the actual instructions to the modular `SKILL.md` files.

---

## 2. Architecture Overview

The workflow combines **seven modular skills** (plus the external `twg`/`twg-jira` and `modern-ios-engineer` skills) with **seven model-specific subagents** (two interchangeable planners) and **human review at every stage**: the plan, each incremental step, a final check (informed by an AI review and a manual test in the simulator, run side by side) before anything is pushed, and the proposed fixes and replies before anything is posted on the PR. Each agent has an emoji used in chat and in Jarvis: 🧠 Planner, ⚡ Quick planner, 🛠️ Implementer, 🔍 Reviewer, 🧪 Tester, 🚀 Publisher, 💬 Responder (and 🤖 for GitHub's Copilot reviewer, 🧹 for clean-up):

```text
ticket-to-pr (Main Orchestrator Skill)
 │
 ├── Phase 1: Discovery & Incremental Planning
 │    ├── Subagent: ticket-planner.agent.md (Model: claude-opus-5.5)            ← default
 │    │     or      ticket-planner-lite.agent.md (Model: claude-sonnet-5.5)  ← "with a quick plan"
 │    └── Skill:    ticket-plan/SKILL.md ──► uses twg + twg-jira + modern-ios-engineer
 │                                        writes <repo>/.jarvis/<TICKET-ID>/plan.md
 │
 ├── 🛑 GATE 1: Human approves the plan (or requests changes → planner revises)
 │
 ├── Phase 2: Incremental Coding, One Reviewed Step at a Time
 │    ├── Subagent: ticket-implementer.agent.md (Model: claude-sonnet-5.5)
 │    └── Skill:    ticket-implement/SKILL.md ──► branches from latest base, then for each step:
 │                                             implement → build/test/lint → stage → 🛑 STEP GATE
 │                                             ├─ "approve" → commit locally, move to next step
 │                                             └─ feedback  → revise the same step, review again
 │                                             finally: full test suite + drafts <repo>/.jarvis/<TICKET-ID>/pr.md
 │
 ├── Phase 2b: 🔍 AI Review + 🧪 Manual Test, side by side (each skippable: "no AI review" / "no testing",
 │    │                                                       jarvis --no-review / --no-test)
 │    ├── Subagent: ticket-reviewer.agent.md (Model: claude-sonnet-5.5)
 │    │   Skill:    ticket-review/SKILL.md ──► reads the full branch diff against the plan, writes
 │    │                                    <repo>/.jarvis/<TICKET-ID>/review.md (verdict, acceptance-criteria
 │    │                                    checklist, must-fix / should-consider findings); never edits code
 │    └── Subagent: ticket-tester.agent.md (Model: claude-sonnet-5.5)
 │        Skill:    ticket-test/SKILL.md ──► builds the branch (shared DerivedData), copies the driver/ Xcode
 │                                         project into .jarvis/, writes one XCUITest per acceptance criterion
 │                                         that drives the real app by bundle ID, exports screenshots + UI
 │                                         hierarchy, writes <repo>/.jarvis/<TICKET-ID>/test.md (✅/❌/⚪);
 │                                         Xcode tools only, never edits the app
 │
 ├── 🛑 FINAL GATE: Human reads the review and test results, checks commits & PR description, then:
 │    ├── "fix the findings" (review + any test failures → implementer extra step → step gate → checks again)
 │    ├── "test it again" / "review it again"
 │    └── "carry on"
 │
 ├── Phase 3: 🚀 Push & Open the PR for Review
 │    ├── Subagent: ticket-pr-publisher.agent.md (Model: claude-haiku-5.5)
 │    └── Skill:    ticket-pr-publish/SKILL.md ──► pushes commits, opens a ready-for-review PR via gh with
 │                                             --reviewer @copilot (falls back without it), returns commits,
 │                                             PR URL and whether Copilot was requested (nothing posted to Jira)
 │
 ├── Phase 4: 💬 Respond to Review Comments (at most 2 rounds)
 │    ├── ⏳ wait for a review (every 30 s, up to 15 min; ignores the PR author's own replies)
 │    ├── Subagent: ticket-responder.agent.md (Model: claude-sonnet-5.5)
 │    └── Skill:    ticket-pr-respond/SKILL.md ──► triage: reads unanswered comments (Copilot's and people's),
 │                                             writes <repo>/.jarvis/<TICKET-ID>/feedback.md (fix / decline /
 │                                             answer per comment); changes nothing
 │         🛑 FEEDBACK GATE: Human approves the proposal (or asks for changes → revise)
 │                                             act: one commit per round, verify, push, reply to every comment,
 │                                             resolve fixed threads, re-request Copilot in round 1 only
 │
 └── Phase 5: 🧹 Clean Up After Merge (on request, or Jarvis's 🛑 clean-up gate)
      └── no agent: keeps the text notes, removes the rest of <repo>/.jarvis/<TICKET-ID>/, uninstalls the
          test build from the simulator, and deletes the local branch only if it's merged and clean
          (jarvis cleanup <TICKET-ID>; in chat the AI gives you the commands, because it can't delete)
```

### Built-In Workflow Rules
1. **Automatic Branch Naming from Jira Work Type:** The planner reads `issuetype` via `twg jira workitem get <TICKET-ID>`:
   * `Bug` / `Defect` → `fix/<TICKET-ID>/<title-of-branch>`
   * All other types (`Story`, `Task`, etc.) → `feat/<TICKET-ID>/<title-of-branch>`
   * `<title-of-branch>` is lowercase kebab-case derived from the ticket summary.
2. **Full Ticket Context:** Besides `workitem get`, the planner reads comments (`twg jira workitem comment query`) and linked items/Confluence pages (`twg context jira workitem`).
3. **iOS Standards Integration:** Loads `~/.copilot/skills/modern-ios-engineer/SKILL.md` during both planning and implementation.
4. **Persisted Plan:** The approved plan is saved to `<repo>/.jarvis/<TICKET-ID>/plan.md`. The `.jarvis/` folder is git-ignored (via your global gitignore, or the planner adds it to `.git/info/exclude` once per repo), so it is never committed. It deliberately lives outside `.git`, because Copilot asks for permission before every write inside `.git`, which stalled runs while waiting for approval. This is what lets `ticket-implement` run standalone.
5. **You Review Every Step Before It's Committed:** One vertical slice at a time (`edit → build/test/lint → stage → you review → commit`). After each step passes its checks, the implementer stages it and stops. Review it in VS Code's Source Control **Staged Changes**, then reply **approve** to commit it locally and move to the next step, or give feedback to revise the same step (no extra "review" commits). Each helper call does one step, so you stay in control; say **"run the rest without review"** to finish the remaining steps in one go. Commit format:
   ```text
   <TICKET-ID>: Step <N> – <concise summary of this step>

   Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
   ```
   Earlier commits are never amended or rewritten. The implementer stops after 3 failed fix attempts, or if the plan turns out to be wrong. If interrupted, it works out where it was from the commits and any staged step awaiting review.
6. **Safe Staging:** Each commit contains only the files changed for that step — never build products, `DerivedData`, or `xcuserdata`. Git hooks are never skipped.
7. **Nothing Leaves Your Machine Before the Final Gate:** Commits stay local until you say "carry on"; only then does the publisher push. After that, nothing is pushed or replied on the PR until you approve the feedback proposal.
8. **Reviewable PR Description:** The implementer writes the PR title (line 1) and description to `<repo>/.jarvis/<TICKET-ID>/pr.md`. Edit it at the final gate (`code .jarvis/<TICKET-ID>/pr.md`) and the publisher uses your version.
9. **Follows the Repo's PR Template & Title Convention:** If the repo has a pull request template (`pull_request_template.md` in the root, `docs/`, or `.github/`, or a `PULL_REQUEST_TEMPLATE/` folder), the PR description fills it in section by section, keeping every heading and checklist. Anything the AI can't supply, such as screenshots for a **Demo** section, is left as a `TODO(author): …` note for you to complete at the final gate. The final gate warns about any left, because the PR is visible to the team as soon as it opens. The title follows any rule the repo defines (for example, a Dangerfile that expects `[area] Description (TICKET-ID)`), otherwise `<TICKET-ID>: <summary>`.
10. **Safe Publishing:** The publisher refuses to run on the default branch, never force-pushes, asks before including uncommitted changes, and targets the repo's default base branch explicitly. The PR opens **ready for review** with `--reviewer @copilot`; if that request fails, it opens without it and says so. An existing PR for the branch is reused (`gh pr ready` if it was a draft, `gh pr edit --add-reviewer @copilot`). It never merges or closes PRs (both denied by the rules).
11. **AI Review Before the Final Gate:** after the last step, a separate reviewer agent sees the change fresh, alongside the manual test. It checks every acceptance criterion from the plan and looks for bugs, leftover debug code, missing tests and out-of-scope files, reporting only high-confidence findings graded **must fix** or **should consider**. It is read-only. Fixes happen only if you ask, as an extra implementer step that you review like any other.
12. **Read Ticket Output Without Prompts:** the planner reads `twg` output with `jq`, `grep`, `head` or `sed -n` (all on the allow list) and never pipes it into `python3` or other scripting languages, so planning doesn't stop for permission.
13. **Manual Test, Xcode Only:** alongside the AI review (unless you ask for no testing), a tester agent drives the real app in the simulator with XCUITest (a separate test-driver project launches it by bundle ID), checks each acceptance criterion, takes screenshots, and reports pass / fail / not tested. It never modifies the app's project or code, never erases simulators (denied by the rules), and only reports. Fixes happen if you ask, together with the review's findings. Screenshots are listed for the PR's Demo section, since GitHub only accepts images dragged in on its website. Builds go in Xcode's shared DerivedData (and the test driver's in `~/.copilot/jarvis/driver-build`), so `.jarvis/` stays small.
14. **Responding to Review Comments, With Approval:** the responder answers unanswered inline comments, review summaries and conversation comments, from 🤖 Copilot (inline comments by `Copilot`, summaries by `copilot-pull-request-reviewer`) and from people. It skips other bots, praise and its own replies, leans towards fixing what people ask for, and marks any proposed decline of a person's comment as 👤 *needs your OK*. Replies are written to `.jarvis/<TICKET-ID>/replies/<id>.md` and posted with `gh api …/comments/<id>/replies -F body=@file` or `gh pr comment --body-file`. Only threads it **fixed** are resolved (via the `resolveReviewThread` GraphQL mutation), so declined ones stay visible. At most 2 rounds; one commit per round; never force-pushes.
15. **Clean-Up Only When Safe:** after the merge, generated files are removed except the text notes (`plan.md`, `pr.md`, `review.md`, `test.md`, `feedback.md`, `jarvis.json`). The local branch is deleted only if the PR was **merged**, the branch has nothing GitHub doesn't, and there are no uncommitted changes. The AI itself is never allowed to delete files or branches; Jarvis's own code does it.
16. **No Jira Writes:** The workflow only *reads* from Jira (for planning). It does not comment on or update the ticket, so publishing never fails on Jira authentication.

> **Cost note:** reviewing every step means one implementer call per step, and each call re-reads the plan and skills — expect somewhat higher cost than an uninterrupted run. Use "run the rest without review" for trivial remaining steps.

> **Merging:** the PR contains one commit per step, plus one per feedback round. Use **Squash and merge** if your team prefers a single commit per ticket on the main branch, or a regular merge/rebase to keep the step history.

---

## 3. Prerequisites & CLI Setup

### A. Install & Authenticate Atlassian Teamwork Graph CLI (`twg`)
* **macOS / Linux:**
  ```bash
  curl -fsSL --retry 2 https://teamwork-graph.atlassian.com/cli/install | bash
  ```
* **Windows (PowerShell):**
  ```powershell
  curl.exe -fsSL https://teamwork-graph.atlassian.com/cli/install.ps1 -o twg-install.ps1
  powershell -ExecutionPolicy Bypass -File .\twg-install.ps1
  ```
* Used read-only, for planning. Verify installation, OAuth login, and the bundled skills (`twg`, `twg-jira`, …). The installer places them in `~/.config/twg/skills/` and symlinks them into `~/.agents/skills/`, where Copilot discovers them:
  ```bash
  twg --version
  twg doctor
  twg skills list
  ```
* If `twg` is not found, it lives at `~/.local/bin/twg` — add that directory to your `PATH`.

### B. Install & Authenticate GitHub CLI (`gh`)
```bash
# Install via brew (macOS) or winget (Windows), then authenticate:
gh auth login
gh auth status
```

### C. Install the Skills & Agents (`install.sh`)
The skills and agents live in the Jarvis repository under `copilot/`. From the repo root run `./install.sh` (or `./install.sh --dry-run` to preview). It is safe to re-run and:
* symlinks each `copilot/agents/*.agent.md` into `~/.copilot/agents/` and each `copilot/skills/<name>/` folder into `~/.copilot/skills/`, so `git pull` updates them in place. Anything already there with the same name is moved to `~/.copilot/backup-<timestamp>/` first;
* adds `.jarvis/` to your global gitignore (`core.excludesFile`, default `~/.config/git/ignore`), so the workflow's working folder is never committed in any repo and no per-repo setup or permission prompt is needed;
* checks for `git`, `gh`, `twg`, `node` (22+) and `copilot`, and whether `gh` is signed in;
* generates the Copilot CLI launcher `copilot-ticket.sh` from `permissions.json` (`npm run sync-rules -- --write --cli-only`).

Windows isn't supported by `install.sh`; copy (or `mklink /D`) the same folders into `%USERPROFILE%\.copilot\` by hand.

### D. Copilot Code Review
For 🤖 Copilot to review the PR, Copilot code review must be enabled for your account or organisation on GitHub.com, and a recent `gh` (`gh upgrade` or `brew upgrade gh`) that supports `--reviewer @copilot`. It isn't available on GitHub Enterprise Server. Each Copilot review uses premium requests. Without it, the PR still opens; the responder can still answer people's comments.

### E. Optional: iOS Engineering Skill
If `~/.copilot/skills/modern-ios-engineer/SKILL.md` exists, the planner and implementer load it for iOS architecture, Swift and testing standards. It is not shipped in this repo. Without it the workflow still runs; the AI follows the repo's existing conventions and its own defaults.

---

## 4. Directory Layout

```text
<jarvis repo>/copilot/           # source of truth, committed to git
├── agents/
│   ├── ticket-planner.agent.md
│   ├── ticket-planner-lite.agent.md
│   ├── ticket-implementer.agent.md
│   ├── ticket-reviewer.agent.md
│   ├── ticket-tester.agent.md
│   ├── ticket-pr-publisher.agent.md
│   └── ticket-responder.agent.md
└── skills/
    ├── ticket-to-pr/                  SKILL.md, README.md, TECHNICAL.md, permissions.json, announce.sh
    │                                (+ copilot-ticket.sh, generated per user and git-ignored)
    ├── ticket-plan/SKILL.md
    ├── ticket-implement/SKILL.md
    ├── ticket-review/SKILL.md
    ├── ticket-test/                 SKILL.md + driver/ (JarvisDriver.xcodeproj: host app + UI-test target)
    ├── ticket-pr-publish/SKILL.md
    └── ticket-pr-respond/SKILL.md

~/.copilot/                      # where Copilot looks; install.sh symlinks the above here
├── agents/ticket-*.agent.md       → <jarvis repo>/copilot/agents/…
└── skills/
    ├── ticket-*/                  → <jarvis repo>/copilot/skills/…
    └── modern-ios-engineer/     # optional, your own copy

~/.agents/skills/                # installed by twg (symlinks → ~/.config/twg/skills/)
├── twg/SKILL.md
├── twg-jira/SKILL.md
└── …

<repo>/.jarvis/                  # per-run artifacts (git-ignored, never committed)
└── <TICKET-ID>/                 # one folder per ticket
    ├── plan.md                  # written by ticket-plan
    ├── pr.md                    # PR title + description, written by ticket-implement
    ├── review.md                # AI review findings, written by ticket-review
    ├── test.md                  # manual test results, written by ticket-test
    ├── test/                    # test driver copy, latest .xcresult bundle, screens/ (removed by clean-up)
    ├── feedback.md              # proposed fixes / declines per review comment, written by ticket-pr-respond
    ├── replies/                 # the replies posted on the PR (removed by clean-up)
    └── jarvis.json              # Jarvis progress (only when run through Jarvis)
```

> Model names in the `.agent.md` files must match models available in your Copilot plan. If a model is unavailable, change the `model:` line in the relevant file.

---

## 5. Command Permissions (One Rule File for VS Code, the CLI and Jarvis)

All auto-approve / block rules live in **one file**: `copilot/skills/ticket-to-pr/permissions.json` (linked to `~/.copilot/skills/ticket-to-pr/permissions.json`). A leading `$HOME` in a rule is replaced with your home folder when the rules are loaded, so the file works on any machine.
* `allow`: commands that run without asking. A rule matches a command that starts with it (`"git add"` covers `git add a b`), or a `/regex/`.
* `deny`: commands that always ask or are refused. Deny always wins, and every part of a chained command (`&&`, `;`, `|`) is checked.
* `cliExtraAllow`: deliberately broader rules for the Copilot CLI (see below).

For pull requests: creating, marking ready, commenting, requesting **only** `@copilot`, reading comments and reviews, replying to a review comment and resolving a thread are allowed. `gh pr merge`, `gh pr close`, `gh pr ready --undo`, `gh repo delete`, `gh api -X DELETE`, force pushes, branch-deleting pushes and `git branch -d`/`-D` are denied. Other `gh api` writes ask.

**Jarvis** reads the file directly. For **VS Code** and the **Copilot CLI**, generate their formats from it with the Jarvis sync script after any edit:
```bash
cd <jarvis repo>
npm run sync-rules            # preview
npm run sync-rules -- --write # update VS Code settings (backed up first) and regenerate copilot-ticket.sh
```
* **VS Code:** replaces only the `chat.tools.terminal.autoApprove` block in your user `settings.json`; everything else is kept.
* **Copilot CLI:** writes `copilot-ticket.sh`. Run it instead of `copilot` (e.g. `alias cj="$HOME/.copilot/skills/ticket-to-pr/copilot-ticket.sh"`). The CLI can only match a command plus its first subcommand, so:
  * Rules it can't express exactly (e.g. the `gh api` reply and resolve regexes, `gh pr edit --add-reviewer @copilot`, the `twg` read-only regexes) are left out, and those commands ask.
  * An allow that would also let through a blocked form (e.g. `git branch` vs `git branch -D`) is left out, unless you deliberately list it in `cliExtraAllow`. That list currently holds `write`, `swift`, `git commit` and `git switch`. (`xcrun` was removed so `xcrun simctl erase` and `delete` can never be auto-allowed in the CLI; simulator commands ask there.)
  * The generated script lists everything it left out at the top.

---

## 6. Daily Usage Cheatsheet

### Run the Full End-to-End Workflow
1. Open your iOS repo in **VS Code Copilot Chat** (in **Agent** mode), or run `copilot` in the repo directory.
2. Prompt:
   > `Run ticket-to-pr on PROJ-123`
3. **At Gate 1:** Review the incremental plan and branch name (`fix/...` or `feat/...`). Reply **`Approved`**, or describe changes and the planner will revise the plan.
4. **At each step gate:** Open VS Code's **Source Control** panel (`Ctrl+Shift+G`) and review the **Staged Changes** for that step. Reply **`Approve`** (or "next") to commit it and move on, describe changes to have the same step revised, or say **`Run the rest without review`**.
5. **At the final gate:** Read the AI review and the test results (they run side by side), reply **`Fix the findings`** to have them addressed as an extra step, check the commit list and full test results, edit the PR description (`.jarvis/<TICKET-ID>/pr.md`) and fill in any `TODO(author)` items such as Demo screenshots, then reply **`Carry on`**.
6. The publisher pushes and reports the commits, the PR URL and whether 🤖 Copilot was asked to review.
7. **At the feedback gate:** read the proposal in `.jarvis/<TICKET-ID>/feedback.md`. Reply **`Approved`** to have the fixes pushed and the replies posted, or say what to change. Up to 2 rounds.
8. **After the merge:** say **`Clean up PROJ-123`**, or run `jarvis cleanup PROJ-123`.

### 🖥️ Jarvis Terminal App (Copilot SDK)
A terminal UI that runs the same agents and skills, with the checkpoints as keys instead of chat replies. It lives in the root of the same repository; see its README.
```bash
jarvis                       # home screen: every ticket in every repo; type a ticket key or /help
jarvis PROJ-123 --quick     # plan → [a]pprove → each step [a]pprove/[r]evise/[s]kip review → 🔍 review + 🧪 test side by side
                             #   → [f]ix findings or [c]arry on → 🚀 PR for review → 💬 [a]pprove replies → 🔀 merged → 🧹 [c]lean up
jarvis status                # where each ticket, in every repo, is up to; progress is saved, so reopen a ticket to resume
```

### 🔊 Jarvis Mode (Spoken Progress Updates, macOS)
The helpers can read out what they're doing using macOS's built-in `say` command, in the British "Daniel" voice by default: "Starting step two of three: removing the unused paragraph types." … "Step two is ready for your review." … "Step two committed." … "All steps are done and ready for a final look."

* Turn on: say `Jarvis mode on` in chat, or run `~/.copilot/skills/ticket-to-pr/announce.sh --on` (pick another voice with `--on Serena`; list voices with `say -v '?'`)
* Turn off: `Jarvis mode off`, or `announce.sh --off`
* Check: `announce.sh --status`

The setting persists until you turn it off. Announcements piggy-back on commands the helpers are already running, so they add almost no time or cost; messages are queued so they don't talk over each other. On non-Mac machines the script silently does nothing.

### Quick Plan for Small Tickets (Cheaper)
Prompt: `Run ticket-to-pr on PROJ-123 with a quick plan`

This plans with **Sonnet** instead of Opus; everything else is identical. In a side-by-side test on a small ticket, planning was ~70% of the total cost, so this is where small tickets save the most. Opus remains the default because it plans more thoroughly. If the quick planner finds the ticket is bigger than expected (more than 3 steps, ~8+ files, architectural decisions, or unclear requirements) it puts a **⚠️ Larger than a quick plan** warning at the top and you'll be offered a full Opus re-plan at Gate 1.

### Run Any Individual Phase Standalone
* **Plan only:** `Use ticket-plan on PROJ-123` → writes `.jarvis/PROJ-123/plan.md`
* **Implement a saved plan:** `Use ticket-implement on PROJ-123` → does the next step and stops for review; reply `approve step N` or give feedback (run `ticket-plan` first)
* **AI review of a finished branch:** `Use ticket-review on PROJ-123` → writes `.jarvis/PROJ-123/review.md`; changes no code
* **Manual test of a finished branch:** `Use ticket-test on PROJ-123` → drives the app in the simulator, writes `.jarvis/PROJ-123/test.md` and screenshots; changes no code
* **Push & open the PR for a branch with local commits:** `Use ticket-pr-publish on PROJ-123` → uses `.jarvis/PROJ-123/pr.md` if present, otherwise builds the description from the commits; asks 🤖 Copilot to review
* **Answer the review comments on an open PR:** `Use ticket-pr-respond on PROJ-123` → proposes fixes and replies in `.jarvis/PROJ-123/feedback.md`, then acts once you approve
