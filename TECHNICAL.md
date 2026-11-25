# Jarvis: Technical Reference

JARVIS stands for **J**ira **A**utomation & **R**eview **V**alidation **I**ntegration **S**ystem.

The plain-English overview and setup are in [README.md](./README.md). This page covers how Jarvis is built.

Jarvis is built on the GitHub Copilot SDK (`@github/copilot-sdk`) and uses the Copilot CLI bundled with the SDK. It runs the same agents and skills as VS Code and the Copilot CLI: `ticket-planner`, `ticket-planner-lite`, `ticket-implementer`, `ticket-reviewer`, `ticket-tester` and `ticket-pr-publisher` (see [the skill's technical reference](./copilot/skills/ticket-to-pr/TECHNICAL.md)). The difference is that the checkpoints are keys in a terminal UI, and **the code enforces them**, so they don't rely on the AI remembering to stop.

## Commands

```text
jarvis                                   the app (home screen); needs a terminal
jarvis <TICKET> [--repo <path>] [--quick] [--fresh] [--headless] [--no-review] [--no-notify]
jarvis status [--repo <path>]            every known ticket (or one repo's)
jarvis check  [--repo <path>]
```

`jarvis <TICKET>` opens the app straight on that ticket. Without a terminal (or with `--headless`), it runs the ticket to its next checkpoint and exits.

| Option | Meaning |
|---|---|
| `--repo <path>` | Repository for the ticket. Default: the repo the ticket already ran in; a new ticket shows the repo picker (headless: the repo you're in) |
| `--quick` | Plan with the cheaper `ticket-planner-lite` (Sonnet) instead of `ticket-planner` (Opus) |
| `--fresh` | Ignore saved progress for this ticket and start again |
| `--headless` | No UI: print progress, run until the next checkpoint, then exit. Also used automatically when stdin isn't a TTY |
| `--no-review` | Skip the `ticket-reviewer` turn before the final gate. The choice is saved with the ticket's progress |
| `--no-notify` | No desktop notifications |

| Environment variable | Default |
|---|---|
| `JARVIS_RULES` | `~/.copilot/skills/ticket-to-pr/permissions.json` |
| `JARVIS_VSCODE_SETTINGS` | `~/Library/Application Support/Code/User/settings.json` |
| `JARVIS_CLI_LAUNCHER` | `~/.copilot/skills/ticket-to-pr/copilot-ticket.sh` |
| `JARVIS_NOTIFY` | Set to `0` to turn off desktop notifications |
| `JARVIS_HOME` | `~/.copilot/jarvis` (where the cross-repo index is kept) |

## App structure

| Screen | File | Purpose |
|---|---|---|
| Root | `src/ui/Root.mjs` | Switches between screens; holds one `Orchestrator` per opened ticket (in a `Map` owned by `cli.mjs`); parses tickets and `/commands`; applies the one-working-ticket rule |
| Home | `src/ui/Home.mjs` | Ticket list across repos (newest first) and the prompt |
| Repo picker | `src/ui/RepoPicker.mjs` | Filterable repo list for a new ticket, plus "Clone a repo from GitHub…" |
| Ticket | `src/ui/App.mjs` | One ticket's checkpoints. `Esc`/`b` (`onBack`) returns home; `blockedBy` disables actions while another ticket is working |

- **One Copilot client** is started when the app opens and shared by every ticket. Opening a ticket creates its `Orchestrator` once; going back home leaves it (and any running turn) alive.
- **One working ticket at a time.** A ticket may only start a turn if no other ticket is busy. Opening a ticket that is waiting at a checkpoint (or finished) is always allowed, because `start()` makes no model call then. Its actions are blocked until the busy ticket reaches a checkpoint.
- **Permission requests** are queued on the engine (`engine.pendingPermissions`) until answered. Root listens to every open engine: a request from a ticket you're not viewing shows a notice on the home screen and a desktop notification, and the ticket screen shows the queued prompt when opened. In headless mode nothing listens, so requests that need a human are declined, as before.
- **Quitting** (`/quit`, Ctrl-C on the home screen, or `q` on a ticket) stops any running turn with `shutdown()`. The turn stays saved as `pending` and re-runs when the ticket is next opened. `/quit` asks for confirmation if a ticket is working.
- **`services`.** Root gets file-system, git, Copilot and process access through a `services` object built in `cli.mjs`, so the UI tests use fakes.

## Working across repos

`src/registry.mjs` keeps a small index at `$JARVIS_HOME/index.json`:

```json
{
  "version": 1,
  "runs":     { "PROJ-123": { "repo": "/Users/you/Repositories/my-ios-app", "updatedAt": "…" } },
  "projects": { "PROJ": ["/Users/you/…/my-ios-app", "/Users/you/…/other-ios-app"] },
  "roots":    ["~/Repositories"],
  "recent":   ["/Users/you/…/my-ios-app"]
}
```

- Each ticket's progress is still in `<repo>/.jarvis/<TICKET>/jarvis.json`. The index only maps tickets to repos. Tickets whose progress file has gone are left out of the list.
- **Choosing a repo (`resolveRepo`):**
  1. `--repo` or `/repo <path>`
  2. the repo the ticket already ran in (from the index, or a progress file in the current folder's repo)
  3. otherwise none, so a **new ticket always shows the picker**

  The Jira project is deliberately **not** used to choose a repo, because a project can have tickets for several repos.
- **Picker order (`pickerEntries`):**
  1. `projects[<KEY>]`, most recent first
  2. the current folder's repo
  3. `recent`
  4. repos found under `roots`

  The scan goes up to 4 levels deep. It stops at a folder containing `.git`, and skips hidden folders, `node_modules`, `Pods`, `DerivedData`, `Carthage`, `build` and `vendor`. Paths are stored with symlinks resolved, so a repo is never listed twice.
- **Cloning** accepts `owner/name` or a GitHub URL, checks it against a strict pattern, and runs `gh repo clone <owner/name> <first root>/<name>` with an argument list (no shell). It refuses if the folder already exists.
- **First run.** If the index doesn't exist yet, Jarvis scans `roots` once and imports any progress files saved before the index existed.
- `recordRun` is called when a ticket is started or opened (picker choice, existing ticket or headless run). It updates `runs`, moves the repo to the front of `projects[<KEY>]`, and updates `recent`. The index is written atomically (temporary file, then rename).

## How it works

- **One fresh Copilot session per turn.** The agent is chosen with `session.rpc.agent.select`, so each turn's context and cost stay small. Sessions need `enableConfigDiscovery: true` to load the agents and skills from `~/.copilot`.
- **Phases.** The phases are plan → implement (one turn per step) → review → publish. When the implementer reports `finalised` (or a PR draft exists), Jarvis saves the implementer's summary and immediately runs a `ticket-reviewer` turn. The reviewer writes `<repo>/.jarvis/<TICKET>/review.md` and reports `verdict`, `mustFix` and `shouldConsider` counts. The final gate then shows the review followed by the implementer summary. `f` (`fixReviewFindings`) sends the review file to the implementer as an extra step. That step goes through the step gate, and the review runs again once it's finalised.
- **Manual test (optional).** At the final gate, `t` calls `runManualTest()`, which runs one `ticket-tester` turn and always returns to the final gate. The reply ends with `JARVIS_STATUS: {"phase":"test","passed":…,"failed":…,"notTested":…,"reportFile":…}`, saved as `state.test`. The final gate shows the test report, then the earlier review and implementer summary (`state.finalMessage`). `fixReviewFindings()` (`f`) sends the review file and/or the test report (when anything failed) to the implementer as one extra step. Finalising again clears `state.test`, so the next final gate starts untested. Nothing runs the tester automatically.
- **Status lines.** Every agent prompt asks for a final `JARVIS_STATUS: {...}` line (branch, step N of M, awaiting-review / finalised / stopped, PR URL), which Jarvis hides from the reply. If the line is missing, Jarvis works out the state from git: staged changes mean a step is awaiting review, and a PR draft file means all steps are done.
- **Permissions.** Every tool request goes through `src/permissions.mjs`, using the shared rules in `~/.copilot/skills/ticket-to-pr/permissions.json`:
  - Allowed requests run.
  - Denied requests are refused, with a message telling the AI not to work around the block.
  - Anything else opens a prompt.

  The runtime approves read-only commands such as `git status` by itself. File writes are allowed inside the repo, except inside `.git`. If an organisation policy requires a human decision, Jarvis asks, even for requests the rules would allow.
- **Ticket folders.** Everything generated for a ticket lives in `<repo>/.jarvis/<TICKET>/`: `plan.md`, `pr.md`, `review.md`, `test.md`, `test/` (driver, builds, results, `screens/`) and `jarvis.json`. The paths come from `src/repo.mjs` (`ticketDir`, `planPath`, …), and the agents are given the exact file paths in their prompts. `listStates` finds runs by looking for `<folder>/jarvis.json`.
- **Resume.** Progress is saved after every change to `<repo>/.jarvis/<TICKET>/jarvis.json`. That file is git-ignored, and holds the phase, checkpoint, step, branch, session IDs, usage and any interrupted turn. If you quit mid-turn (or press Ctrl-C), that turn re-runs when you resume. The skills themselves pick up from the commits and staged changes.
- **Step diff.** At the step gate, `d` shows `git diff --cached --stat` followed by the full colourised `git diff --cached`. It is read only when the view opens or `d` is pressed again, not on every redraw.
- **Wrapping.** The output and activity panels wrap long lines to the terminal width with `wrap-ansi`, which keeps git's colours. Scrolling counts wrapped rows.
- **Notifications.** `src/notify.mjs` turns `gate` and `error` activity into a desktop notification. On macOS it uses `osascript`, passing the text as script arguments so quotes are safe; on Linux it uses `notify-send`; elsewhere it does nothing. Notifications are fire-and-forget and never fail the run.
- **Voice.** The skills already speak their milestones through `announce.sh`. The `v` key toggles the flag file `~/.copilot/ticket-to-pr.voice`.

## Manual testing: how it drives the app

The `ticket-test` skill uses only Xcode's tools:

1. `xcodebuild build` (scheme and simulator UDID from the plan) into `<repo>/.jarvis/<TICKET>/test/build`, then `PlistBuddy` for the bundle ID, then `xcrun simctl boot`, `install` and `status_bar override`.
2. **Test driver:** `copilot/skills/ticket-test/driver/` is a minimal Xcode project (objectVersion 77, file-system-synchronised groups): a placeholder host app `JarvisDriver` plus a UI-test target `JarvisDriverUITests`. It's copied to `<repo>/.jarvis/<TICKET>/test/driver/`. The tester writes `Target.swift` (the bundle ID under test) and `CriteriaTests.swift` (one test per acceptance criterion). `Support.swift` provides `Jarvis.launch()`, which uses `XCUIApplication(bundleIdentifier:)` so the tests drive the **real app** rather than the host, plus `screenshot(_:of:)` and `waitFor(_:timeout:)`. It's built for the simulator only, with ad-hoc signing, so no team or certificate is needed.
3. `xcodebuild test` on the driver with `-resultBundlePath results-<n>.xcresult`, then `xcrun xcresulttool export attachments` to export the screenshots. Its `manifest.json` maps tests to files. For failures, XCTest also attaches the app's **UI hierarchy** as text, which the tester uses to tell a wrong selector from a real bug (at most 2 corrective re-runs).
4. Other `simctl` features: `openurl`, `privacy grant`, `push`, `location`, `ui appearance`, `io screenshot`.
5. The report goes to `<repo>/.jarvis/<TICKET>/test.md`, and screenshots to `<repo>/.jarvis/<TICKET>/test/screens/`. Everything is git-ignored; the app's project is never modified.

Permissions added for this: the `xcrun simctl` subcommands above (plus `bootstatus`, `shutdown`, `launch`, `terminate`, `listapps`, `get_app_container`, `spawn <id> log`), `xcrun xcresulttool`, `PlistBuddy -c Print` and `open -a Simulator`. **Denied:** `xcrun simctl erase` and `xcrun simctl delete`.

The approach was checked on Xcode 26 by driving a separate sample app by bundle ID: launching, tapping, screenshots, a deliberate failure, and exporting attachments including the UI hierarchy.

## Shared permission rules

`copilot/skills/ticket-to-pr/permissions.json`, linked into `~/.copilot` by `install.sh`, is the single source of rules for Jarvis, VS Code and the Copilot CLI. A leading `$HOME` in a rule is expanded when the rules are loaded.

```bash
npm run sync-rules                          # preview
npm run sync-rules -- --write               # VS Code autoApprove block (settings backed up first) + regenerate copilot-ticket.sh
npm run sync-rules -- --write --cli-only    # only regenerate copilot-ticket.sh (what install.sh runs)
```

The CLI can only match a command plus its first subcommand. The sync never broadens a rule. It drops any CLI allow that would also let through a blocked form (for example `git branch` vs `git branch -D`), unless you list it in `cliExtraAllow`.

## Repository layout

| Path | Purpose |
|---|---|
| `install.sh` | One-time setup: links `copilot/` into `~/.copilot`, ignores `.jarvis/` globally, checks tools, generates the CLI launcher |
| `copilot/agents/` | The six agent files (model per phase) |
| `copilot/skills/` | `ticket-to-pr` (orchestrator, rules, voice helper), `ticket-plan`, `ticket-implement`, `ticket-review`, `ticket-test` (with the `driver/` Xcode project), `ticket-pr-publish` |
| `src/cli.mjs` | Command-line entry: arguments, `check` / `status`, headless or the app |
| `src/engine.mjs` | `Orchestrator`: phases, checkpoints, status parsing, permissions, usage |
| `src/repo.mjs` | Git helpers, `.jarvis/` paths, state persistence |
| `src/permissions.mjs` | Rule loading (`$HOME` expansion) and decisions |
| `src/notify.mjs` | Desktop notifications at checkpoints |
| `src/registry.mjs` | Cross-repo index, repo scan, picker order, `gh repo clone` |
| `src/check.mjs` | Agent/skill check used by `jarvis check` and `/check` |
| `src/ui/Root.mjs`, `Home.mjs`, `RepoPicker.mjs` | App screens (see App structure) |
| `src/ui/App.mjs` | Ink terminal UI |
| `scripts/sync-rules.mjs` | permissions.json → VS Code settings + CLI launcher |

## Develop

```bash
npm install
npm test     # engine (fake Copilot client, real git), rules + sync, and UI (ink-testing-library)
```

Some tests read the installed rules and the generated launcher from `~/.copilot`, so run `./install.sh` first.

## Tests

41 unit tests, all passing. They use a simulated Copilot client and a real git repo, and cover:
- the full flow from plan through each step, the AI review and the final check to publish
- fixing review findings, and skipping the review
- the optional manual test: only when asked at the final gate, results kept, and failures included in `f`
- the cross-repo index, repo scan and picker order (including "a new ticket is never assigned a repo from its Jira project"), and cloning
- the home screen, picker and navigation: opening tickets across repos, Esc back home, the clone flow, one working ticket at a time, slash commands, and permission requests from a ticket you're not viewing
- permission decisions, `$HOME` expansion and desktop notifications
- resuming, and interrupted or failed turns
- rule sync
- the UI keys, prompts, scrolling, line wrapping and the full step diff

## Technical limitations

- **The Copilot conversation itself isn't resumed.** A resumed turn starts a fresh session, and the skills recover from git and the plan file.
- **Unlisted commands still ask.** The planner is told to read `twg` output with `jq` rather than `python3`, but any command not on the allow list still opens a prompt in the UI (or is declined in headless mode).
- **"Allow similar for this run"** remembers the command plus its subcommand (for example `npm install`), not the exact arguments, and only until Jarvis exits.
- **Some features are macOS-only:** voice (`say`) and the VS Code settings path used by `sync-rules`.
- **One working ticket at a time.** Running turns in parallel would need separate worktrees per ticket (two tickets in one repo can't share a working copy) and a permission UI that handles several tickets at once.
- **The repo scan isn't cached.** It runs each time the picker opens. That takes well under a second for a typical `~/Repositories`, but very large search folders slow the picker.
