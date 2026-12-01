# Jarvis

*JARVIS: **J**ira **A**utomation & **R**eview **V**alidation **I**ntegration **S**ystem.*

**Jarvis is a terminal app that takes a Jira ticket and turns it into a pull request on GitHub, with you approving each stage at the press of a key. It then answers the review comments for you (with your OK) and tidies up once the PR is merged.**

It's the easiest way to run the **[Ticket-to-PR workflow](./copilot/skills/ticket-to-pr/README.md)**. Under the hood, GitHub Copilot plans the work from the ticket, writes the code in small tested steps, checks it, and opens a pull request ready for review. Jarvis is the dashboard on top: it shows what the AI is doing, stops at every checkpoint, and waits for you.

This repository contains **everything you need**: the Jarvis app and the Copilot skills and agents it runs. Clone it once and run one setup script.

Type `jarvis` in any terminal, from any folder, and it opens like the Copilot CLI: a home screen listing your tickets **from every repo**, with a prompt at the bottom.

```
╭──────────────────────────────────────────────────────────────────────────────╮
│ 🤖 Jarvis  /Users/you   3 tickets                                            │
╰──────────────────────────────────────────────────────────────────────────────╯
┌──────────────────────────────────────────────────────────────────────────────┐
│ ▸ PROJ-123   my-ios-app       step 2/4 ready for review 12.0 req 2h ago      │
│   APP-77     another-ios-app  plan ready for approval   3.0 req  yesterday   │
│   PROJ-140   my-ios-app       🚀 PR #42 open · waiting  8.5 req  3 days ago  │
└──────────────────────────────────────────────────────────────────────────────┘
 ❯ type a ticket (e.g. PROJ-123 --quick) or /help
 ↑/↓ choose · Enter open · /help commands · Ctrl-C quit
```

Open a ticket and you get its own screen, where every checkpoint is a single key:

```
╭──────────────────────────────────────────────────────────────────────────────╮
│ 🤖 Jarvis  PROJ-123   ✔ Plan ─ 🛠️ Build 2/4 ─ 🔍🧪 Check ─ 🚀 Publish        │
│ ─ 💬 Feedback ─ ✅ Done                                                      │
│ ⏱ 12m34s   💳 41.0 req · 41 calls   🧠 full plan                              │
╰──────────────────────────────────────────────────────────────────────────────╯
┌ what the AI is doing right now (🛠️ Implementer: ✔ allowed / ✖ blocked) ──────┐
┌ the AI's latest reply, the plan, or the changes (↑/↓ to scroll) ─────────────┐
 🛑 Step 2 of 4 is staged and ready for your review
 [a] approve & commit step   [r] revise step   [s] run the rest without review   [d] staged diff
```

## What it does

Type `jarvis`, then a ticket key such as `PROJ-123` at the prompt (or run `jarvis PROJ-123` to go straight there). For a new ticket, Jarvis asks **which repo it's for** (see [Working across repos](#working-across-repos)). Then:

1. **📋 Plan.** Jarvis reads the Jira ticket and writes a step-by-step plan. **🛑 You press `a` to approve**, or `r` to ask for changes.
2. **🛠️ Build.** It makes the first small change, builds the app and runs the tests. **🛑 You check the change and press `a`** to save it, or `r` to say what's wrong. Then it moves to the next step.
3. **🔍🧪 Check.** When every step is done, it runs all the tests and writes the pull request description. Then two checks run **at the same time**:
   - **🔍 an AI review** reads the whole change as a fresh pair of eyes. It checks each acceptance criterion and looks for bugs, leftover debug code and missing tests.
   - **🧪 a manual test** tries the app in the iOS Simulator the way a person would (see [Manual testing](#manual-testing)).

   Neither changes your code; they only report. Each one's result appears as soon as it finishes.
4. **🛑 Final check.** You see the review's verdict and the test results first, then the commits and the PR description. **Nothing has been sent anywhere yet.** Press `f` to have the findings fixed as one more step you approve, or `c` to carry on.
5. **🚀 Publish.** It pushes the branch and opens the pull request **ready for review** (not a draft), with **🤖 GitHub Copilot asked to review it**. You get the link.
6. **💬 Feedback.** Jarvis waits for the review (⏳ up to 15 minutes, then it asks whether to keep waiting). When comments arrive, from Copilot or from people, the AI works out which to fix and which to politely decline, and why. **🛑 You approve that plan before anything is pushed or replied to.** It then fixes, pushes one commit, replies to every comment and, after the first round, asks Copilot to look again. This happens **at most twice**, so it can't loop forever. See [Feedback on the pull request](#feedback-on-the-pull-request).
7. **🧹 Clean up.** Once the PR is merged, Jarvis notices and offers to delete what it generated for the ticket. See [After the PR is merged](#after-the-pr-is-merged).

### The agents at a glance

Each AI helper has its own emoji, shown next to everything it does and in notifications:

| | Agent | What it does |
|---|---|---|
| 🧠 | Planner (⚡ Quick planner with `--quick`) | Reads the ticket and writes the plan |
| 🛠️ | Implementer | Writes the code one step at a time, builds and tests it |
| 🔍 | Reviewer | Reviews the finished branch, reports only |
| 🧪 | Tester | Tries the app in the simulator, reports only |
| 🚀 | Publisher | Pushes the branch and opens the pull request |
| 💬 | Responder | Reads the review comments, proposes fixes or replies, then carries them out once you approve |
| 🤖 | Copilot | GitHub's own code reviewer, which reviews the pull request |
| 🧹 | Clean up | Plain Jarvis code, not AI. Tidies up after the merge |

If your terminal draws emojis badly, start Jarvis with `--no-emoji` (or set `JARVIS_EMOJI=0`) for plain text such as `[Reviewer]`.

## Why use Jarvis instead of chatting with Copilot?

The same workflow runs in VS Code chat or the Copilot CLI. Jarvis adds:

- **Checkpoints you can rely on.** The app's code makes it stop and wait. It doesn't depend on the AI remembering to.
- **One key per decision**, so there's no need to type replies.
- **All your tickets in one place,** across every repo, with where each one is up to.
- **Progress is saved.** Quit at any time and open the ticket again later to continue where you left off.
- **You can see the cost.** The header shows elapsed time and how many Copilot premium requests have been used.
- **Safety prompts.** Safe commands run automatically, risky ones are blocked, and anything unusual pops up and asks you first.
- **A desktop notification at every checkpoint**, so you can get on with something else while it works.
- **Checks run side by side.** The AI review and the manual test run at the same time, so you're not waiting for one to finish before the other starts.
- **Review comments answered for you,** but only after you've approved what it will say and change.
- **The full code changes for each step**, in colour, right in the terminal (`d`).
- **Optional spoken updates** on a Mac ("Step two is ready for your review").

## Keys

**On the home screen:** `↑`/`↓` to choose a ticket, `Enter` to open it, or type at the prompt:

| Type | To |
|---|---|
| `PROJ-123` | Start or continue a ticket. Add `--quick` (cheaper plan), `--fresh` (start again), `--no-review` (skip the AI review), `--no-test` (skip the manual test) or `--repo <path>` |
| `/help` | See all commands |
| `/repos` | See the folders Jarvis searches for repos. `/repos add <folder>` or `/repos remove <folder>` to change them |
| `/repo <path>` | Use this repo for the next new ticket, without the picker |
| `/forget PROJ-123` | Remove a ticket from the list (its branch and files are left alone) |
| `/cleanup PROJ-123` | 🧹 Clean up a ticket whose PR has been merged (or closed) |
| `/check` | Check the agents and skills are installed |
| `/voice` | Spoken updates on or off |
| `/quit` (or Ctrl-C) | Leave Jarvis. Progress is saved |

**On a ticket's screen:**

| When Jarvis shows… | Press |
|---|---|
| **The plan is ready** | `a` approve · `r` request changes · `f` redo with the full planner (after a quick plan) · `o` open the plan in VS Code |
| **A step is ready for review** | `a` approve and save it · `r` ask for changes · `s` do the rest without stopping · `d` see the full code changes (press again to refresh after editing) |
| **🔍🧪 Checks running** | Wait for them, or look around. Each result shows as soon as it's ready |
| **🛑 Final check** | `c` carry on: push and open the PR for review · `f` fix the review's findings and test failures · `t` run the test again · `v` run the review again · `i` open the test screenshots · `r` ask for other changes · `d` see the commits and PR description · `o` open the PR description to edit |
| **⏳ Waiting for a review** | `s` stop waiting (Jarvis just watches for the merge) |
| **⏳ No review after 15 minutes** | `w` keep waiting · `s` stop waiting |
| **🛑 💬 Comments to approve** | `a` approve: fix, push and reply · `r` change the plan (e.g. "fix #2 as well") · `d` show the comments and the plan · `s` leave them unanswered |
| **🚀 PR open, waiting for merge** | `k` check for the merge now (Jarvis also checks every few minutes) |
| **🛑 🧹 PR merged** | `c` clean up |
| **Jarvis stopped / something went wrong** | `t` try again · `r` give it guidance |
| **Permission needed** (shows which agent is asking) | `y` allow once · `a` allow similar commands until you quit · `n` say no |
| **Any time** | `p` show plan · `m` show latest reply · `↑`/`↓` scroll · `v` voice on/off · `Esc` back to the home screen · `q` quit (progress is saved) |

## Working across repos

Jarvis isn't tied to one project. It remembers which repo each ticket belongs to, so you can start it from any folder.

- **Continuing a ticket** opens it in the repo it was started in.
- **Starting a new ticket** always asks which repo it's for, because one Jira project can have tickets for several repos. To make that quick, the list puts the most likely repos first:
  1. repos you've used for that Jira project before (marked "used for PROJ")
  2. the folder you started Jarvis in
  3. other recent repos
  4. every repo found in `~/Repositories` (change this with `/repos`)

  The first one is already selected, so usually you just press Enter. Type to filter the list.
- **Repo not on your machine?** Choose **"Clone a repo from GitHub…"** and type `owner/name`. Jarvis clones it into your first search folder using the GitHub CLI, then starts the ticket there.
- **One ticket works at a time.** A ticket that's only waiting for a review or a merge doesn't count, so you can start the next one. While one ticket is working you can go back to the home screen and look at others. Tickets waiting at a checkpoint can be opened, but their actions wait until the working ticket reaches a checkpoint. If a ticket you're not looking at needs permission to run a command, the home screen tells you (and you get a notification).

## Manual testing

An AI tester 🧪 tries the app the way a person would, before anything is pushed. It runs **automatically, alongside the AI review** (skip it with `--no-test`). It uses only Xcode's own tools, so there's nothing extra to install, and it never changes your app.

- **What it does:**
  - builds the branch and opens it in the iOS Simulator chosen in the plan;
  - for each acceptance criterion in the plan, writes a small UI test that taps through the real app and checks what it should see;
  - takes screenshots and looks at them;
  - if a test fails, reads what was really on screen to tell its own mistake (a wrong button name, say) from a real bug, and corrects its test up to twice.
- **What you get:** `.jarvis/PROJ-123/test.md`, with ✅ passed, ❌ failed (with steps to reproduce) or ⚪ not tested for each criterion. The status line shows something like `🧪 4 passed, 1 failed`. Press `i` to open the screenshots, which are handy for the PR's Demo section. GitHub only accepts images dragged into the PR on its website, so the PR description lists which screenshots to add.
- **Nothing is fixed automatically.** Press `f` to have the failures fixed as an extra step you approve, or `c` to carry on anyway. Press `t` to run the test again after fixes.
- **It doesn't fill up your repo.** The app builds go in Xcode's usual DerivedData folder, not in `.jarvis/`, and only the latest test run's screenshots are kept.
- **It works best when** the app's buttons and screens have accessibility identifiers, and when each criterion can be reached without signing in.

## Feedback on the pull request

Once the PR is open, Jarvis waits for the 🤖 Copilot review. This is plain code checking GitHub every so often, not AI, so it costs nothing. The ticket isn't "working" while it waits, so you can get on with another ticket.

1. **⏳ Waiting.** If no review arrives within 15 minutes (change this with `--review-wait <minutes>`), Jarvis asks whether to keep waiting or stop.
2. **💬 Triage.** When a review arrives, the 💬 Responder reads every unanswered comment, from Copilot **and** from people, and writes a plan to `.jarvis/PROJ-123/feedback.md`. For each comment it says **fix** (and how) or **decline** (and why, politely). It leans towards fixing what people ask for, and marks anything it would decline from a person as 👤 *needs your OK*.
3. **🛑 You approve.** Press `d` to read the comments and the plan, `r` to change it, or `a` to go ahead. **Nothing is pushed or posted until you do.**
4. **Act.** It makes the fixes, builds and tests, pushes **one commit for the round**, replies to every comment, and marks the fixed threads as resolved. After the first round it also asks Copilot to review again.
5. **At most two rounds.** After the second round, or if a review has no comments, Jarvis stops responding and just waits for the merge.

It never merges, closes or force-pushes the PR. Those stay with you.

## After the PR is merged

Testing creates a lot of files (screenshots and test results), so Jarvis offers to clean up once the work is in.

- **Spotting the merge.** Jarvis checks every few minutes while it's open, and whenever you press `k`. Merged tickets show `🔀 PR #42 merged · 🧹 ready to clean up` on the home screen. A PR closed without merging can be cleaned up too.
- **🛑 Press `c`** (or type `/cleanup PROJ-123`, or run `jarvis cleanup PROJ-123`). You see exactly what will be removed first. Clean-up then:
  - **keeps** the text notes (`plan.md`, `pr.md`, `review.md`, `test.md`, `feedback.md`, `jarvis.json`) so you have a record;
  - **deletes** everything else in `.jarvis/PROJ-123/` (screenshots, test results, saved replies);
  - **uninstalls the test build** from the simulator;
  - **switches back to the main branch, pulls it, and deletes the ticket's local branch**, but only if the PR was merged, everything on the branch is in the merge, and you have no unsaved changes. Otherwise it leaves the branch alone and tells you why.

## Limitations

- **iOS projects only**, on GitHub, with tickets in Jira. The names say "ticket" so other trackers can be added later, but today the tickets must be in Jira. These limits come from the workflow; see [its limitations](./copilot/skills/ticket-to-pr/README.md#limitations).
- **The AI can make mistakes.** Jarvis makes ticket workflows easy, but you still need to review.
- **It uses Copilot premium requests.** The header shows the running total. Use `--quick` on small tickets to save cost.
- **Resuming restarts the AI's conversation.** Progress is kept, but the AI rereads the plan and git history rather than remembering the earlier chat.
- **Expect an occasional permission prompt** when the AI wants to run a command that isn't on the safe list. You can allow it or say no.
- **The AI review is a second opinion, not a guarantee.** It can miss things or flag something that's fine, and it adds one more AI call per finished ticket (skip it with `--no-review`).
- **Manual testing is a strong hint, not QA sign-off.** It can only check what the simulator can reach. Anything needing a sign-in, live data, payments, the camera or a real device is marked "not tested". It takes several minutes, and screen timing occasionally makes a test fail when nothing is wrong.
- **Copilot code review must be turned on** for your GitHub account or organisation, and each review uses premium requests. If it isn't available, the PR is still opened, just without Copilot asked to review it, and Jarvis can still answer people's comments.
- **GitHub.com only** for the review and feedback steps. GitHub Enterprise Server isn't supported.
- **Replies and pushes are public to your team.** You approve them first, but they're posted under your GitHub account.
- **Waiting for reviews and merges only happens while Jarvis is open.** If it's closed, it catches up next time you open it.
- **Built for macOS.** Voice and the VS Code settings sync need a Mac. The setup script works on Linux too. Windows isn't supported.
- **One ticket works at a time.** Others wait at their checkpoints until it's done (waiting for a review or merge doesn't count).
- **Finish (or set aside) a ticket before starting another in the same repo,** because each ticket uses its own git branch and needs a clean working copy.
- **Repos must be on your machine** (or cloneable with your `gh` login) to be picked.

## First-time setup

You only do this once, on a Mac.

**1. Install the tools Jarvis relies on:**

| Tool | Why | Install |
|---|---|---|
| Node.js 22+ | Runs Jarvis | `brew install node` |
| GitHub CLI (`gh`) | Opens the pull request | `brew install gh`, then `gh auth login` |
| Atlassian Teamwork Graph CLI (`twg`) | Reads the Jira ticket (read-only) | `curl -fsSL --retry 2 https://teamwork-graph.atlassian.com/cli/install \| bash`, then `twg doctor` to sign in |
| GitHub Copilot | The AI | A Copilot plan with the Claude Opus, Sonnet and Haiku models. Jarvis uses your existing Copilot sign-in |

**2. Clone this repository** to any folder you like, then run the setup script:
```bash
git clone https://github.com/BradChes/jarvis.git
cd jarvis
./install.sh
```
The setup script connects the Ticket-to-PR skills and agents to Copilot (VS Code and the Copilot CLI use them too). It also keeps the workflow's private `.jarvis/` notes folder out of git, and tells you if any tool is missing. Inside `.jarvis/`, each ticket gets its own folder, such as `.jarvis/PROJ-123/`, holding its plan, PR description, AI review, test results, review feedback and saved progress. It's safe to run again; add `--dry-run` to preview. If you already had files with the same names, they're moved to a backup folder first.

**3. Install the `jarvis` command:**
```bash
npm install
npm link            # makes `jarvis` available everywhere (undo with: npm unlink -g jarvis)
```

**4. Check everything is connected:**
```bash
jarvis check
```
You should see a ✔ next to each agent and skill. `modern-ios-engineer` is **optional**, so a ✖ there is fine. If you have that iOS coding-standards skill, put it in `~/.copilot/skills/modern-ios-engineer/` and the AI will follow it.

**To update later:** run `git pull` in the cloned folder. The skills update automatically because the setup script links to them rather than copying them. If an update renames or adds skills, run `./install.sh` again.

## Everyday use

Most of the time, just type `jarvis` and use the home screen. These commands also work from any folder:

```bash
jarvis                        # open the home screen
jarvis PROJ-123 --quick       # go straight to a ticket, with a cheaper, faster plan (good for small tickets)
jarvis PROJ-123               # go straight to a ticket with the full plan, or continue where you left off
jarvis status                 # print where every ticket, in every repo, is up to
jarvis status --repo <path>   # only tickets in one repo
jarvis PROJ-123 --fresh       # throw away saved progress and start again
jarvis PROJ-123 --headless    # no screen: run to the next checkpoint, print progress, then exit
                              # (never asks: uses the ticket's repo, --repo, or the repo you're in)
jarvis PROJ-123 --no-review   # skip the 🔍 AI review before the final check
jarvis PROJ-123 --no-test     # skip the 🧪 manual test (it runs alongside the review by default)
jarvis PROJ-123 --review-wait 30   # wait up to 30 minutes for Copilot's review (default 15)
jarvis PROJ-123 --no-notify   # no desktop notifications
jarvis --no-emoji             # plain text instead of emojis (or set JARVIS_EMOJI=0)
jarvis cleanup PROJ-123       # 🧹 clean up after the PR is merged (add --yes to skip the question)
```

## Troubleshooting

| Problem | Fix |
|---|---|
| `jarvis: command not found` | Run `npm link` in the cloned folder |
| `jarvis check` shows ✖ next to an agent or `ticket-*` skill | Run `./install.sh` again in the cloned folder |
| ✖ next to `twg-jira` | Install `twg` (see step 1) and run `twg doctor` |
| My repo isn't in the picker | Type `/repos add <folder that contains it>`, or start the ticket with `--repo <path>` |
| A ticket opened in the wrong repo | `/forget PROJ-123`, then start it again and choose the right repo |
| "isn't a git repository" (headless) | Run it from inside the repo, or add `--repo <path>` |
| Cloning fails | Check `gh auth status`, and that you have access to the repo |
| "permission rules not found" | Run `./install.sh` |
| No desktop notifications | In macOS System Settings → Notifications, allow notifications for **Script Editor** (that's how Jarvis sends them) |
| Jarvis stopped and wants guidance | Read its last message (`m`), then press `r` and tell it what to do, or `t` to retry |
| Copilot never reviews the PR | Check Copilot code review is turned on for your account or organisation. Press `s` to stop waiting; Jarvis still watches for the merge |
| Clean-up kept the branch | It only deletes a branch that is fully merged with no unsaved changes. Read the reason it gave, then delete it yourself if you're sure |
| Emojis look broken or misaligned | Start with `--no-emoji` or set `JARVIS_EMOJI=0` |
| The AI isn't available / model errors | Check that your Copilot plan includes the Claude models, or change the `model:` line in `copilot/agents/` |

## More detail

- [Ticket-to-PR workflow, in plain English](./copilot/skills/ticket-to-pr/README.md): use it from VS Code or the Copilot CLI as well
- [Jarvis technical reference](./TECHNICAL.md): how it works, the safety rules, development and tests
- [Workflow technical reference](./copilot/skills/ticket-to-pr/TECHNICAL.md): agents, models and every workflow rule
