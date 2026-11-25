# Ticket-to-PR: from a Jira ticket to a draft pull request, with you in charge

## What it is

**Ticket-to-PR** is a set of instructions for GitHub Copilot, the AI coding assistant. You give it a Jira ticket number. It reads the ticket, writes a plan, makes the code changes in small steps, tests them, and opens a **draft pull request** on GitHub so the team can review it.

Think of it as a junior developer who works very quickly but **checks with you before every important move**. It never pushes code, and it never changes anything in Jira, until you say so.

It's built for **iOS apps** (Xcode, Swift, SwiftUI).

## How a ticket becomes a pull request

```text
 Jira ticket ──► 1. Plan ──► 🛑 you approve ──► 2. Build, one small step at a time ──► 🛑 you approve each step
                                                                                              │
 Draft PR on GitHub ◄── 4. Publish ◄── 🛑 you give the final go-ahead ◄── 3. AI review ◄──────┘
```

1. **Plan:** it reads the ticket, its comments, and any linked pages or designs. Then it looks around the codebase and writes a step-by-step plan. It also picks a branch name: `fix/...` for bugs, `feat/...` for everything else.
   **🛑 You read the plan.** Approve it, or say what to change and it rewrites the plan.
2. **Build:** it does **one step at a time**. For each step it changes the code, builds the app, and runs the tests and linter. Then it stops.
   **🛑 You review each change** (in VS Code it's under *Source Control → Staged Changes*). Approve it and it saves the step as a commit on your computer. Or say what's wrong and it fixes that step. If you trust the rest, say *"run the rest without review"*.
   When every step is done, it runs the full test suite and writes a pull request description. If the repo has a PR template, it fills that in.
3. **AI review:** a separate AI reviewer reads the whole change with fresh eyes. It ticks off each acceptance criterion and points out likely bugs, leftover debug code and missing tests, sorted into *must fix* and *should consider*. It only reports; it never changes the code.
4. **Publish:** **🛑 Nothing has left your computer yet.** Read the AI review, then check the commits and the PR description (you can edit it). Optionally say *"test it"*: an AI tester builds the app, taps through it in the iOS Simulator for each acceptance criterion, and reports ✅ passed, ❌ failed or ⚪ not tested, with screenshots. It uses only Xcode's own tools and never changes the app. Say *"fix the review findings"* to have the review's findings and any test failures fixed as one more step you approve, or say *"carry on"*. It pushes the branch and opens a **draft** pull request. You get the link.

## Safety built in

- **Jira is read-only.** It never comments on, moves, or edits your ticket.
- **Nothing is pushed until your final go-ahead.** All commits stay on your computer until then.
- **The pull request is always a draft.** You decide when it's ready for review.
- **Risky commands are blocked.** Deleting files, force-pushing, rewriting git history, and skipping git checks are all refused. One rules file controls this for VS Code, the Copilot CLI and Jarvis.
- **It stops instead of guessing.** If you have uncommitted work, it stops and asks. It does the same if a step still fails after 3 fix attempts, or if the plan turns out to be wrong.
- **Its notes stay private.** The plan and PR draft live in a `.jarvis/` folder that git ignores, so they're never committed.

## Where you can use it

| Where | How | Good for |
|---|---|---|
| **VS Code**, Copilot Chat (Agent mode) | Type `Run ticket-to-pr on PROJ-123` | Reviewing changes visually in the editor |
| **Copilot CLI** (terminal) | Run `~/.copilot/skills/ticket-to-pr/copilot-ticket.sh` instead of `copilot` (it starts Copilot with the safety rules), then type the same request | Terminal users who want a chat |
| **[Jarvis](../../../README.md)** (terminal app: Jira Automation & Review Validation Integration System) | Type `jarvis` from any folder, then the ticket key | One-key approvals; all your tickets across every repo in one list; progress saved; cost shown on screen |

## Limitations

- **iOS projects only.** The plan looks for Xcode projects, simulators and SwiftLint. Other kinds of project aren't supported yet.
- **GitHub and Jira (Atlassian Cloud) only.** You need access to both. The workflow is called *ticket*-to-PR so other trackers could be added later, but today it reads tickets from Jira.
- **It's AI, so it can be wrong.** That's why every step waits for you. Treat each step like a colleague's pull request. The AI review is a useful second opinion, but it can miss things too.
- **A vague ticket gives a vague result.** Clear acceptance criteria give a much better plan.
- **No screenshots or videos.** If the PR template asks for a demo, it leaves a `TODO(author)` note for you to fill in.
- **It needs a clean starting point.** If you have unsaved or uncommitted changes, it stops rather than touching them.
- **It costs Copilot premium requests.** Planning uses a stronger, pricier model. Reviewing every step, plus the AI review at the end, means more AI calls than one long run. For small tickets, ask for a *"quick plan"*, which uses a cheaper planner.
- **The AI models must be on your Copilot plan:** Claude Opus for full plans, Claude Sonnet for quick plans, building, the AI review and manual testing, Claude Haiku for publishing. If one isn't available, change the `model:` line in the matching file under `copilot/agents/`.
- **It stops at a draft PR.** It doesn't request reviewers, mark the PR ready, merge, or update Jira.
- **Manual testing is optional and simulator-only.** It can't check anything needing a sign-in, live data, payments, the camera or a real device; those are marked "not tested". It takes several minutes, and screen timing occasionally makes a test fail when nothing is wrong. Accessibility identifiers on buttons and screens make it much more reliable.
- **The setup script and voice updates are Mac-focused.** The setup script also works on Linux. Spoken updates need macOS.
- **The Copilot CLI asks permission more often** than VS Code or Jarvis, because it can't apply some of the finer-grained safety rules.

## First-time setup

You only do this once, on a Mac.

**1. Install the tools.** You need:
- **Node.js 22 or newer:** `brew install node`
- **GitHub CLI:** `brew install gh`, then `gh auth login`
- **Atlassian Teamwork Graph CLI (`twg`)**, which reads Jira:
  ```bash
  curl -fsSL --retry 2 https://teamwork-graph.atlassian.com/cli/install | bash
  twg doctor        # signs you in to Atlassian and checks it works
  ```
  If your terminal says `twg: command not found`, add `~/.local/bin` to your PATH.
- **GitHub Copilot**, with access to the Claude models listed above. You also need VS Code with the Copilot extension, or the Copilot CLI (`npm install -g @github/copilot`), or both.

**2. Get the files.** Clone the repository to any folder you like, then run the installer:
```bash
git clone https://github.com/BradChes/jarvis.git
cd jarvis
./install.sh
```
The installer connects the skills to Copilot. It also keeps the `.jarvis/` notes folder out of every git repo, and checks for the tools above. It's safe to run again; add `--dry-run` to see what it would do without changing anything. If you already had files with the same names, they are moved to a backup folder first. To get updates later, run `git pull` in this folder.

**3. Optional: iOS coding standards.** If you have a `modern-ios-engineer` skill, put it in `~/.copilot/skills/modern-ios-engineer/`. The workflow then follows it when planning and coding. Without it, everything still works and the AI follows your project's existing style.

**4. Optional: fewer permission pop-ups.** VS Code users can run this from the cloned folder:
```bash
npm run sync-rules -- --write
```
Copilot Chat will then run the workflow's safe commands (building, testing, git status, and so on) without asking each time. Your settings are backed up first.

**5. Check it works.** Open your iOS project in VS Code, open Copilot Chat in **Agent** mode, and type:
> `Use ticket-plan on PROJ-123`

This only writes a plan and changes no code, so it's a safe first try.

## Everyday use

| You want to… | Say (VS Code / CLI) |
|---|---|
| Do a whole ticket | `Run ticket-to-pr on PROJ-123` |
| Use a cheaper plan for a small ticket | `Run ticket-to-pr on PROJ-123 with a quick plan` |
| Approve the plan or a step | `Approved` / `next` |
| Change the plan or a step | Just describe what to change |
| Skip reviewing the remaining steps | `Run the rest without review` |
| Manually test the app in the simulator (at the final check) | `Test it` |
| Have the AI review's findings (and test failures) fixed | `Fix the review findings` |
| Skip the AI review | `Run ticket-to-pr on PROJ-123 without AI review` |
| Push and open the draft PR | `Carry on` |
| Only plan | `Use ticket-plan on PROJ-123` |
| Continue a saved plan | `Use ticket-implement on PROJ-123` |
| Only get an AI review of a finished branch | `Use ticket-review on PROJ-123` |
| Only manually test a finished branch | `Use ticket-test on PROJ-123` |
| Only open the PR for work already committed | `Use ticket-pr-publish on PROJ-123` |
| Hear spoken progress updates (Mac) | `Jarvis mode on` / `Jarvis mode off` |

**Tip:** the PR has one commit per step. Use **Squash and merge** if your team wants one commit per ticket.

## Jargon buster

- **Skill:** a written set of instructions that Copilot follows for a particular job.
- **Agent:** a helper that follows a skill using a chosen AI model, for example a careful model for planning and a fast one for publishing.
- **Branch:** a separate line of work in git, so the change doesn't affect anyone else until it's merged.
- **Commit:** a saved snapshot of changes, here one per step.
- **Draft pull request (PR):** a proposed change on GitHub that the team can see but that isn't yet ready to merge.
- **Checkpoint (🛑):** a point where the workflow stops and waits for you.

## More detail

For how it's built (agents and models, every workflow rule, permission rules, file layout), see [TECHNICAL.md](./TECHNICAL.md).
