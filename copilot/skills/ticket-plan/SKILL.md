---
name: ticket-plan
description: 📋 Fetch a Jira ticket via twg CLI and produce a sequential, incremental iOS implementation plan, saved to <repo>/.jarvis/<TICKET-ID>/plan.md, without modifying the working tree.
compatibility: Requires twg CLI, the twg and twg-jira skills, and the modern-ios-engineer skill.
---

**🔊 Voice updates (Jarvis mode):** At the milestones listed below, announce progress by prefixing a command you are already running with `~/.copilot/skills/ticket-to-pr/announce.sh "<message>";` (it returns instantly, speaks in the background only if the user has voice turned on, and never fails). Do not make extra tool calls just to announce, except for the final message. Messages: one short spoken sentence (≤ 15 words), calm and crisp like a British AI butler, plain words only (no code, paths, URLs, or symbols).
Milestones: starting to read the ticket; exploring the codebase; plan ready for review (include number of steps).

When asked to plan a Jira ticket `<TICKET-ID>` (or to revise an existing plan with user feedback — in that case read `$(git rev-parse --show-toplevel)/.jarvis/<TICKET-ID>/plan.md`, apply the feedback, and skip to step 6):

1. **Load and follow the root `twg` skill and the `twg-jira` skill**, then gather the ticket context in the terminal (prefix calls with `TWG_AGENT_DEFAULTS=1`):
   - `twg jira workitem get <TICKET-ID>` — work type (`issuetype`), summary, description, acceptance criteria, status.
   - `twg jira workitem comment query --issue-id <TICKET-ID>` — comments and clarifications.
   - `twg context jira workitem <TICKET-ID>` — linked work items, Confluence pages, PRs, and designs. Read any linked spec pages that define the requirements.
   - To read or filter `twg` output, use `jq`, `grep`, `head`, or `sed -n` (these run without a permission prompt). Do **not** pipe output into `python3`, `node`, or other scripting languages.
2. **Load and follow the `modern-ios-engineer` skill** (`~/.copilot/skills/modern-ios-engineer/SKILL.md`) so the architecture aligns with its iOS engineering standards.
3. Determine the branch name from the Jira work type (`issuetype`), using lowercase kebab-case for `<title-of-branch>` (derived from the ticket summary, max ~50 chars):
   - `fix/<TICKET-ID>/<title-of-branch>` if `issuetype` is `Bug` or `Defect`.
   - `feat/<TICKET-ID>/<title-of-branch>` for all other work types (`Story`, `Task`, etc.).
4. Inspect the local codebase (read-only) and identify:
   - The Xcode workspace/project or Swift package, the scheme, and a simulator destination to build/test with. Prefer fast, read-only sources: shared schemes (`ls *.xcworkspace/xcshareddata/xcschemes */*.xcodeproj/xcshareddata/xcschemes`), CI/fastlane config (`fastlane/Fastfile`, `.github/workflows`), and `xcrun simctl list devices available` (record the simulator **UDID**, not just its name). Avoid `xcodebuild -list` unless those sources are insufficient — it resolves packages and can take minutes.
   - Existing lint setup (e.g. `.swiftlint.yml`) and test framework in use.
5. Break the work into **small, sequential, incremental steps** (vertical slices where each step leaves the project compiling and its tests passing).
6. Write the **Implementation Plan** to `$(git rev-parse --show-toplevel)/.jarvis/<TICKET-ID>/plan.md`. First make sure the folder is git-ignored so it is never committed: from the repo root, run `mkdir -p .jarvis/<TICKET-ID> && (git check-ignore -q .jarvis/x || echo '.jarvis/' >> "$(git rev-parse --git-common-dir)/info/exclude")` (the `info/exclude` write happens at most once per repo). Write the plan with the file-creation tool, not a shell heredoc. The plan must cover:
   - Ticket work type (`issuetype`) & summary of requirements, acceptance criteria, and edge cases
   - Proposed branch name
   - Build/test/lint commands (scheme, destination, test targets)
   - Numbered **Incremental Steps** (exact files to create/modify and how each slice is verified)
   - Overall testing strategy
   - Open questions or assumptions
7. Return the full plan and its file path in chat.
8. **STOP HERE.** Do **NOT** create branches or modify any files in the working tree. The plan file under the git dir is the only file you may write.
