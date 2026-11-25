---
name: ticket-pr-publish
description: Push a Jira ticket branch's local commits and open a draft GitHub PR via gh CLI using the drafted description.
compatibility: Requires git and gh CLI.
---

**🔊 Voice updates (Jarvis mode):** At the milestones listed below, announce progress by prefixing a command you are already running with `~/.copilot/skills/ticket-to-pr/announce.sh "<message>";` (it returns instantly, speaks in the background only if the user has voice turned on, and never fails). Do not make extra tool calls just to announce, except for the final message. Messages: one short spoken sentence (≤ 15 words), calm and crisp like a British AI butler, plain words only (no code, paths, URLs, or symbols).
Milestones: pushing the branch; draft pull request opened, with the number of author to-dos remaining if any; any STOP condition.

When asked to publish a PR for `<TICKET-ID>`:

1. **Preflight checks** (STOP and report if any fail):
   - Determine the default base branch (`git symbolic-ref --short refs/remotes/origin/HEAD`, minus the `origin/` prefix).
   - The current branch is not the base branch and its name contains `<TICKET-ID>`.
   - The branch has at least one commit ahead of the base (`git log --oneline origin/<base>..HEAD`).
   - If there are uncommitted or untracked changes (`git status --porcelain`), list them and **STOP** to ask whether they should be included (the user may have edited files during review). Only if the user confirms, stage those specific files and commit them as `<TICKET-ID>: Review tweaks` with the `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>` trailer. Do **NOT** use `--no-verify`.
2. Push the branch: `git push -u origin HEAD`. Never force-push.
3. Open a **Draft Pull Request** against the base branch. If `$(git rev-parse --show-toplevel)/.jarvis/<TICKET-ID>/pr.md` exists, use it as-is to preserve any user edits: title = `head -n 1 <file>`, body = `tail -n +3 <file>` written to a temp file. Otherwise build the title and body from the commit list, following the repo's PR template and title convention exactly as described in step 7 of `~/.copilot/skills/ticket-implement/SKILL.md` (`gh pr create` does **not** apply the template automatically when a body is supplied).
   - If the body still contains `TODO(author)` markers, keep them (the PR is a draft) and list them in your final report so the user can complete them before marking it ready for review.
   ```bash
   gh pr create --draft --base <base> --title "<title>" --body-file <file containing the body>
   ```
   If a PR already exists for this branch (`gh pr view --json url`), reuse it instead of creating another. Capture the PR URL.
4. Return any outstanding `TODO(author)` items from the PR body, the list of pushed commits (`git log --oneline origin/<base>..HEAD`), and the Draft PR URL in chat. Do **not** post anything to Jira.
