# Ticket-to-PR: from a Jira ticket to a reviewed pull request, with you in charge

## What it is

**Ticket-to-PR** is a set of instructions for GitHub Copilot, the AI coding assistant. You give it a Jira ticket number. It reads the ticket, writes a plan, makes the code changes in small steps, tests them, and opens a **pull request** on GitHub with **🤖 GitHub Copilot asked to review it**. It then answers the review comments (once you've approved what it will say) and, after the merge, helps tidy up.

Think of it as a junior developer who works very quickly but **checks with you before every important move**. It never pushes code or replies on GitHub until you say so, and it never changes anything in Jira.

It's built for **iOS apps** (Xcode, Swift, SwiftUI).

## How a ticket becomes a pull request

```text
 Jira ticket
   ──► 📋 1. Plan ─────────────────────────────► 🛑 you approve the plan
   ──► 🛠️ 2. Build, one small step at a time ───► 🛑 you approve each step
   ──► 3. Check: 🔍 AI review + 🧪 manual test, side by side ──► 🛑 your final go-ahead
   ──► 🚀 4. Publish: PR ready for review, 🤖 Copilot asked to review
   ──► 💬 5. Feedback: proposed fixes and replies ──► 🛑 you approve (at most 2 rounds)
   ──► 🔀 merged by your team ──► 🧹 6. Clean up
```

1. **📋 Plan:** the 🧠 Planner reads the ticket, its comments, and any linked pages or designs. Then it looks around the codebase and writes a step-by-step plan. It also picks a branch name: `fix/...` for bugs, `feat/...` for everything else.
   **🛑 You read the plan.** Approve it, or say what to change and it rewrites the plan.
2. **🛠️ Build:** the Implementer does **one step at a time**. For each step it changes the code, builds the app, and runs the tests and linter. Then it stops.
   **🛑 You review each change** (in VS Code it's under *Source Control → Staged Changes*). Approve it and it saves the step as a commit on your computer. Or say what's wrong and it fixes that step. If you trust the rest, say *"run the rest without review"*.
   When every step is done, it runs the full test suite and writes a pull request description. If the repo has a PR template, it fills that in.
3. **🔍🧪 Check:** two helpers look at the finished work **at the same time**. Neither changes the code; they only report.
   - The **🔍 Reviewer** reads the whole change with fresh eyes. It ticks off each acceptance criterion and points out likely bugs, leftover debug code and missing tests, sorted into *must fix* and *should consider*.
   - The **🧪 Tester** builds the app and taps through it in the iOS Simulator for each acceptance criterion, like a manual tester. It reports ✅ passed, ❌ failed or ⚪ not tested, with screenshots. It uses only Xcode's own tools.

   **🛑 Nothing has left your computer yet.** Read the review and test results, then check the commits and the PR description (you can edit it). Say *"fix the findings"* to have them fixed as one more step you approve, or *"carry on"*.
4. **🚀 Publish:** it pushes the branch and opens the pull request **ready for review** (not a draft), with 🤖 Copilot asked to review it. You get the link.
5. **💬 Feedback:** when the review arrives (from Copilot or from people), the 💬 Responder reads every comment and proposes what to do with each one: **fix** it, or **politely decline** it and say why. **🛑 You approve that plan first.** It then makes the fixes as one commit, pushes, replies to every comment, and marks the fixed ones as resolved. After the first round it asks Copilot to look again. **At most two rounds**, then it leaves the PR to your team.
6. **🧹 Clean up:** once the PR is merged, it removes the bulky files it generated (screenshots and test results), keeps the text notes, takes the test build off the simulator, and deletes the ticket's local branch if that's safe.

## Safety built in

- **Jira is read-only.** It never comments on, moves, or edits your ticket.
- **Nothing is pushed until your final go-ahead.** All commits stay on your computer until then.
- **Nothing is replied until you approve.** You see every proposed fix and reply before anything is posted on the PR.
- **It never merges or closes the pull request.** That stays with you and your team.
- **Risky commands are blocked.** Deleting files or branches, force-pushing, rewriting git history, merging or closing PRs, and skipping git checks are all refused. One rules file controls this for VS Code, the Copilot CLI and Jarvis.
- **It stops instead of guessing.** If you have uncommitted work, it stops and asks. It does the same if a step still fails after 3 fix attempts, or if the plan turns out to be wrong.
- **Its notes stay private.** The plan, PR description, review, test results and feedback live in a `.jarvis/<TICKET>/` folder that git ignores, so they're never committed.

## Where you can use it

| Where | How | Good for |
|---|---|---|
| **VS Code**, Copilot Chat (Agent mode) | Type `Run ticket-to-pr on PROJ-123` | Reviewing changes visually in the editor |
| **Copilot CLI** (terminal) | Run `~/.copilot/skills/ticket-to-pr/copilot-ticket.sh` instead of `copilot` (it starts Copilot with the safety rules), then type the same request | Terminal users who want a chat |
| **[Jarvis](../../../README.md)** (terminal app: Jira Automation & Review Validation Integration System) | Type `jarvis` from any folder, then the ticket key | One-key approvals; all your tickets across every repo in one list; progress saved; cost shown on screen; spots reviews and merges by itself |

## Limitations

- **iOS projects only.** The plan looks for Xcode projects, simulators and SwiftLint. Other kinds of project aren't supported yet.
- **GitHub and Jira (Atlassian Cloud) only.** You need access to both. The workflow is called *ticket*-to-PR so other trackers could be added later, but today it reads tickets from Jira.
- **It's AI, so it can be wrong.** That's why every step waits for you. Treat each step like a colleague's pull request. The AI review is a useful second opinion, but it can miss things too.
- **A vague ticket gives a vague result.** Clear acceptance criteria give a much better plan.
- **Screenshots aren't added to the PR for you.** GitHub only accepts images dragged in on its website. The tester's screenshots are saved for you, and the PR description says which to add (a `TODO(author)` note).
- **It needs a clean starting point.** If you have unsaved or uncommitted changes, it stops rather than touching them.
- **It costs Copilot premium requests.** Planning uses a stronger, pricier model. Reviewing every step, plus the AI review, manual test and feedback rounds, means more AI calls than one long run. Copilot's own review of the PR also uses premium requests. For small tickets, ask for a *"quick plan"*, which uses a cheaper planner.
- **The AI models must be on your Copilot plan:** Claude Opus for full plans, Claude Sonnet for quick plans, building, the AI review, manual testing and responding to comments, Claude Haiku for publishing. If one isn't available, change the `model:` line in the matching file under `copilot/agents/`.
- **Copilot code review must be turned on** for your GitHub account or organisation, on GitHub.com (not GitHub Enterprise Server). Without it, the PR still opens, just without Copilot asked to review.
- **Replies are posted under your GitHub account.** You approve them first, but your team will see them.
- **It doesn't merge or update Jira,** and it only asks Copilot to review, not specific people.
- **Manual testing is simulator-only.** It can't check anything needing a sign-in, live data, payments, the camera or a real device; those are marked "not tested". It takes several minutes, and screen timing occasionally makes a test fail when nothing is wrong. Accessibility identifiers on buttons and screens make it much more reliable.
- **The setup script and voice updates are Mac-focused.** The setup script also works on Linux. Spoken updates need macOS.
- **In VS Code and the Copilot CLI, you have to come back for the review.** The chat checks for Copilot's review for up to 15 minutes. After that, or for the clean-up, ask it again. Jarvis watches for you.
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
The installer connects the skills to Copilot. It also keeps the `.jarvis/` notes folder out of every git repo, and checks for the tools above. Each ticket gets its own folder inside it, such as `.jarvis/PROJ-123/`. It's safe to run again; add `--dry-run` to see what it would do without changing anything. If you already had files with the same names, they are moved to a backup folder first. To get updates later, run `git pull` in this folder.

**3. Optional: iOS coding standards.** If you have a `modern-ios-engineer` skill, put it in `~/.copilot/skills/modern-ios-engineer/`. The workflow then follows it when planning and coding. Without it, everything still works and the AI follows your project's existing style.

**4. Optional: turn on Copilot code review** for your account or organisation on GitHub, if it isn't already, so 🤖 Copilot can review the pull requests.

**5. Optional: fewer permission pop-ups.** VS Code users can run this from the cloned folder:
```bash
npm run sync-rules -- --write
```
Copilot Chat will then run the workflow's safe commands (building, testing, git status, and so on) without asking each time. Your settings are backed up first.

**6. Check it works.** Open your iOS project in VS Code, open Copilot Chat in **Agent** mode, and type:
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
| Have the review's findings and test failures fixed | `Fix the findings` |
| Run the manual test again | `Test it again` |
| Skip the AI review or the manual test | `Run ticket-to-pr on PROJ-123 without AI review` / `… without testing` |
| Push and open the PR for review | `Carry on` |
| Approve the proposed fixes and replies to review comments | `Approved` (or say what to change, e.g. `fix #2 as well`) |
| Stop waiting for a review | `Stop waiting` |
| Clean up after the PR is merged | `Clean up PROJ-123` (or `jarvis cleanup PROJ-123`) |
| Only plan | `Use ticket-plan on PROJ-123` |
| Continue a saved plan | `Use ticket-implement on PROJ-123` |
| Only get an AI review of a finished branch | `Use ticket-review on PROJ-123` |
| Only manually test a finished branch | `Use ticket-test on PROJ-123` |
| Only open the PR for work already committed | `Use ticket-pr-publish on PROJ-123` |
| Only answer the review comments on an open PR | `Use ticket-pr-respond on PROJ-123` |
| Hear spoken progress updates (Mac) | `Jarvis mode on` / `Jarvis mode off` |

**Tip:** the PR has one commit per step, plus one per feedback round. Use **Squash and merge** if your team wants one commit per ticket.

## Jargon buster

- **Skill:** a written set of instructions that Copilot follows for a particular job.
- **Agent:** a helper that follows a skill using a chosen AI model, for example a careful model for planning and a fast one for publishing.
- **Branch:** a separate line of work in git, so the change doesn't affect anyone else until it's merged.
- **Commit:** a saved snapshot of changes, here one per step.
- **Pull request (PR):** a proposed change on GitHub that the team reviews before it's merged.
- **Copilot code review (🤖):** GitHub's AI reviewer, which leaves comments on a pull request like a colleague would.
- **Resolving a comment:** marking a review conversation on GitHub as dealt with.
- **Checkpoint (🛑):** a point where the workflow stops and waits for you.

## More detail

For how it's built (agents and models, every workflow rule, permission rules, file layout), see [TECHNICAL.md](./TECHNICAL.md).
