import { execFile } from "node:child_process";

// Pull request status checks used by Jarvis's own code (no AI): waiting for reviews and spotting merges.

const run = (cwd, args) => new Promise((resolve, reject) => {
  execFile("gh", args, { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim()));
    else resolve(stdout);
  });
});

/** The PR number from a GitHub PR URL, or null. */
export const prNumberFromUrl = (url) => Number(String(url ?? "").match(/\/pull\/(\d+)/)?.[1]) || null;

/**
 * { number, url, state: "OPEN" | "MERGED" | "CLOSED", author, mergedAt, headRefOid, baseRefName,
 *   reviews: [{ author, state, submittedAt }] }
 */
export async function prStatus(repo, pr) {
  const json = await run(repo, ["pr", "view", String(pr), "--json", "number,url,state,author,mergedAt,headRefOid,baseRefName,reviews"]);
  const data = JSON.parse(json);
  return {
    number: data.number,
    url: data.url,
    state: data.state,
    author: data.author?.login ?? null,
    mergedAt: data.mergedAt || null,
    headRefOid: data.headRefOid,
    baseRefName: data.baseRefName,
    reviews: (data.reviews ?? []).map((r) => ({ author: r.author?.login ?? "unknown", state: r.state, submittedAt: r.submittedAt })),
  };
}

/** Copilot's review bot shows up under a few logins depending on where you look. */
export const isCopilot = (login) => /copilot/i.test(login ?? "");

export const defaultGithub = { prStatus };
