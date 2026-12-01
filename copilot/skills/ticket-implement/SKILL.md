---
name: ticket-implement
description: 🛠️ Implement an approved Jira plan one step at a time following modern-ios-engineer standards, pausing after each verified step for the user to review the staged change before committing it locally (no push), then drafting the PR description.
compatibility: Requires git and the modern-ios-engineer skill. Expects an approved plan from ticket-plan.
---

**🔊 Voice updates (Jarvis mode):** At the milestones listed below, announce progress by prefixing a command you are already running with `~/.copilot/skills/ticket-to-pr/announce.sh "<message>";` (it returns instantly, speaks in the background only if the user has voice turned on, and never fails). Do not make extra tool calls just to announce, except for the final message. Messages: one short spoken sentence (≤ 15 words), calm and crisp like a British AI butler, plain words only (no code, paths, URLs, or symbols).
Milestones: branch created and starting; starting step N of M (with a few words on what); step N committed; step N ready for review; any STOP condition (say why, briefly); running the full test suite; all steps done and ready for final review.

## Per-step review loop

Each invocation does **one unit of work and then STOPS**, so the user can review every step before it is committed. Work out what to do from the instruction you were given and the repo state:

| Instruction | What to do |
|---|---|
| *Start* (no step pending) | Preflight + branch (steps 1–4 below), then implement the first step without a commit and STOP for review. |
| *Approve step N* | Commit the staged step N (step 6), then implement the next step and STOP for review — or, if N was the last step, finalise (steps 7–9). |
| *Revise step N: <feedback>* | Apply the feedback to the still-uncommitted step N, re-verify (step 5), and STOP for review again. Never create a separate commit for review feedback. |
| *Run all steps without review* (only if the user explicitly asks) | Do every remaining step in one go, committing each after it passes, then finalise. |

To resume or when run standalone, inspect state first: `git log --oneline origin/<base>..HEAD` shows which steps are committed (subjects contain `Step <N>`); staged changes mean a step is awaiting review. If a step is awaiting review and you were not told to approve or revise it, STOP and show it again rather than guessing.

## Steps

1. **Load the approved plan.** Use the plan passed to you; otherwise read `$(git rev-parse --show-toplevel)/.jarvis/<TICKET-ID>/plan.md`. If neither exists, **STOP** and ask for the plan to be created with `ticket-plan` first.
2. **Preflight checks** (first invocation only):
   - `git status --porcelain` must be clean. If there are uncommitted changes, **STOP** and report them; do not stash, discard, or commit them.
   - Determine the default base branch (`git symbolic-ref --short refs/remotes/origin/HEAD`, falling back to `gh repo view --json defaultBranchRef -q .defaultBranchRef.name`) and run `git fetch origin`.
3. Create the approved branch (`fix/<TICKET-ID>/<title-of-branch>` or `feat/<TICKET-ID>/<title-of-branch>`) from the up-to-date base: `git switch -c <branch> origin/<base>`. If it already exists, switch to it and resume using the state check above.
4. **Load and follow the `modern-ios-engineer` skill** (`~/.copilot/skills/modern-ios-engineer/SKILL.md`) for all architecture, Swift patterns, and testing rules.
5. **Implement and verify the current step only:**
   - Make the minimal, focused code and unit test changes for this step.
   - Run the targeted build, tests, and linter from the plan (`xcodebuild` / `swift test` / SwiftLint) and confirm the step compiles cleanly and passes tests.
   - Fix new compiler warnings, lint violations, or test failures. If the same step still fails after 3 fix attempts, **STOP** and report the failure, the attempted fixes, and the diff instead of looping.
   - If the step reveals the plan is wrong or incomplete, **STOP** and report the deviation rather than silently changing scope.
   - Stage only the files changed for this step (`git add <paths>`; never build products, `DerivedData`, `xcuserdata`, or unrelated files) so the user can review it in VS Code's Source Control **Staged Changes**.
   - **STOP for review** and report: step N of M and what it does, `git diff --cached --stat`, the build/test/lint commands and results, and the commit message you will use. Do **NOT** commit yet.
6. **Commit an approved step** (only when told it is approved). If the user edited or staged additional files during review, include their staged changes; if they left unstaged edits, ask before including them. Then commit locally:
   ```bash
   git commit -m "<TICKET-ID>: Step <N> – <concise summary of this step>" \
              -m "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
   ```
   Do **NOT** use `--no-verify`; if a hook fails, fix the cause or STOP and report it. Never amend or rewrite earlier commits.
7. **Finalise** after the last step is committed: run the full relevant test suite and linter to confirm zero regressions. If something regresses, fix it as an extra step (`Step <M+1> – Fix regression …`) and STOP for review as usual. The working tree must end clean.
8. Draft the pull request in `$(git rev-parse --show-toplevel)/.jarvis/<TICKET-ID>/pr.md`: line 1 is the PR title, then a blank line, then the body.
   - **PR template:** look for the repo's template with `git ls-files | grep -i 'pull_request_template'` (GitHub accepts `pull_request_template.md` in the repo root, `docs/`, or `.github/`, any case, or several templates in a `PULL_REQUEST_TEMPLATE/` folder). If several exist, pick the one that best matches the change and say which. If one is found, the body **must** follow it exactly: keep every heading, section order, and checklist; replace the italic/placeholder guidance with real content; fill ticket fields (e.g. `**Jira:** PROJ-####`) with `<TICKET-ID>` and its link; tick checklist items only if you actually verified them. For anything you cannot provide (e.g. screenshots or video in a **Demo** section), leave `TODO(author): …` describing exactly what to add — never invent results. If a manual test has been run (`.jarvis/<TICKET-ID>/test/screens/` exists), name the screenshots that suit the Demo section in that TODO (e.g. `TODO(author): drag in .jarvis/<TICKET-ID>/test/screens/02-editing.png`), since images can only be added to a PR on GitHub's website. If no template exists, write: summary of changes and why, list of step commits, testing notes, and the Jira link.
   - **PR title:** follow the repo's title convention if one is defined (check `Dangerfile`, `CONTRIBUTING.md`, `.github/` workflows, or recent merged PR titles via `gh pr list --state merged --limit 10 --json title`). For example, a Dangerfile rule matching `\[.*?\].* \(.*?\)` means `[<area>] <Description> (<TICKET-ID>)`. Otherwise use `<TICKET-ID>: <concise summary of the whole change>`.
9. Summarize each committed step with its hash (`git log --oneline origin/<base>..HEAD`), the full-suite results, and display the PR draft in chat, naming the template used and listing any `TODO(author)` items the user must fill in.

Never run `git push` or `gh pr create`.
