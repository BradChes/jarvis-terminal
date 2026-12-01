---
name: ticket-pr-respond
description: 💬 Respond to review comments on a ticket's pull request (GitHub Copilot's and people's). Triage writes a fix-or-decline proposal per comment to <repo>/.jarvis/<TICKET-ID>/feedback.md for the user to approve; act applies it as one commit per round, pushes, replies to every comment, resolves fixed threads, and can request another Copilot review.
compatibility: Requires git and gh CLI. Expects the plan from ticket-plan and an open PR from ticket-pr-publish. Optionally uses the modern-ios-engineer skill.
---

**🔊 Voice updates (Jarvis mode):** At the milestones listed below, announce progress by prefixing a command you are already running with `~/.copilot/skills/ticket-to-pr/announce.sh "<message>";` (it returns instantly, speaks in the background only if the user has voice turned on, and never fails). Do not make extra tool calls just to announce, except for the final message. Messages: one short spoken sentence (≤ 15 words), calm and crisp like a British AI butler, plain words only (no code, paths, URLs, or symbols).
Milestones: review comments read and proposal ready (say how many to fix and decline); fixes pushed and replies posted; any STOP condition.

You handle feedback on a pull request you helped write. Comments can come from **GitHub Copilot** (🤖) and from **people** (👤). Be helpful and humble: fix what's right; decline politely, with a clear reason, what isn't.

**Never** merge, close, or convert the PR to a draft. Never force-push or rewrite history. Never use `--no-verify`. Don't post anything to Jira.

Paths and values used below:
- `REPO` = `$(git rev-parse --show-toplevel)`; `NOTES` = `REPO/.jarvis/<TICKET-ID>`
- `FEEDBACK` = `NOTES/feedback.md` (the feedback file you're given)
- `OWNER/NAME` = `gh repo view --json nameWithOwner -q .nameWithOwner`
- `N` = the PR number you're given

Use only the commands shown here, plus `cat`, `grep`, `head`, `jq`, `ls`, `mkdir`, `git status`, `git diff`, `git log`, `git show`, and the plan's build/test/lint commands. Write files with the file-creation tool.

## Mode: triage (no changes, no replies)

1. **Collect what needs an answer:**
   ```bash
   gh api repos/OWNER/NAME/pulls/N/comments --paginate                      # inline review comments (id, user.login, path, line, body, in_reply_to_id)
   gh api repos/OWNER/NAME/pulls/N/reviews --paginate                       # review summaries (id, user.login, state, body)
   gh api repos/OWNER/NAME/issues/N/comments --paginate                     # conversation comments (id, user.login, body)
   gh api graphql -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved comments(first:1){nodes{databaseId}}}}}}}' -F o=OWNER -F r=NAME -F n=N
   ```
   - Pipe through `jq` to keep only the fields you need.
   - Answer **top-level** inline comments (`in_reply_to_id` is null) whose thread is **not resolved** and that don't already have a reply from you.
   - Answer review summaries and conversation comments that ask for something and haven't been answered.
   - Skip bots other than Copilot (CI and coverage bots, for example), praise, and your own earlier replies. Copilot's inline comments come from `Copilot` and its review summary from `copilot-pull-request-reviewer`.
   - Read the code around each comment (`git show HEAD:<path>`, or `cat` the file) and the plan, so you understand what the comment means.
2. **Decide, for each comment:**
   - **Fix:** the comment is correct and within the ticket's scope. Say exactly what will change.
   - **Decline:** the comment is wrong, out of scope for this ticket, conflicts with the plan or acceptance criteria, is a preference the repo's linter or conventions already settle, or would make the code worse. Give a short, specific, polite reason that a reviewer would accept.
   - **People's comments:** lean towards fixing. If you propose declining one, mark it `👤 needs your OK`.
   - If a comment is a question, answer it in the reply (proposal: **Answer**).
3. **Write `FEEDBACK`** with the file-creation tool, overwriting it each round:
   ```markdown
   # PR feedback: <TICKET-ID> · PR #N · round <R>
   **Summary:** <C> comments · <F> to fix · <D> to decline · <A> to answer

   ## 1. 🤖 Copilot · `path/File.swift:42`
   comment-id: 123456789 · thread-id: PRRT_kw… · type: inline
   > <the comment, quoted, shortened if long>

   **Proposal:** Fix: <what will change, in one or two sentences>

   ## 2. 👤 alice · conversation
   comment-id: 987654321 · type: conversation
   > <the comment>

   **Proposal:** Decline: <reason> · 👤 needs your OK
   ```
   `type` is `inline`, `review` (a review summary) or `conversation`.
4. Show the summary and the list in chat and **STOP**. The user approves or asks for changes.

## Mode: revise

Read `FEEDBACK`, apply the user's instructions (for example "decline #3", "fix #5 by renaming instead"), rewrite `FEEDBACK` the same way, show it, and **STOP**.

## Mode: act (only after the user approved `FEEDBACK`)

1. **Fix:** make every change marked **Fix**, following the plan's conventions (and the `modern-ios-engineer` skill if available). Keep to what was agreed; don't fix other things.
2. **Verify:** run the plan's build, tests and linter. If something fails and you can't fix it in 3 attempts, **STOP**: report it, commit nothing, and post no replies.
3. **Commit (one per round), if anything changed:** stage only the files you changed, then:
   ```bash
   git commit -m "<TICKET-ID>: Address review feedback (round <R>)" -m "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
   git push
   ```
   Record the short commit hash. If every comment was declined or answered, make no commit.
4. **Reply to every comment in `FEEDBACK`.** Write each reply to `NOTES/replies/<comment-id>.md` with the file-creation tool, then post it:
   ```bash
   gh api repos/OWNER/NAME/pulls/N/comments/<comment-id>/replies -F body=@NOTES/replies/<comment-id>.md    # inline comments
   gh pr comment N --body-file NOTES/replies/<comment-id>.md                                                  # review summaries and conversation comments (start with "@<author>")
   ```
   Reply wording:
   - **Fixed:** "Fixed in `<hash>`: <one sentence on what changed>."
   - **Declined:** "Not changed: <reason>."
   - **Answered:** the answer.
   - End every reply with a new line containing `_(AI-assisted reply via Jarvis)_`.
5. **Resolve** the threads of inline comments you **fixed**, never declined or answered ones, so a person can still see and challenge them:
   ```bash
   gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -F id=<thread-id>
   ```
6. **Ask for another review,** only if your instruction says so and you made a commit: `gh pr edit N --add-reviewer @copilot`.
7. Report: what was fixed (with the hash), declined and answered, the replies posted, and whether a new review was requested. Then **STOP**.
