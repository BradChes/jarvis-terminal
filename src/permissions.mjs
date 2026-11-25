import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";

export const DEFAULT_RULES_PATH =
  process.env.JARVIS_RULES ?? join(homedir(), ".copilot/skills/ticket-to-pr/permissions.json");

export const isRegexRule = (rule) => /^\/.+\/[a-z]*$/.test(rule);

export function toMatcher(rule) {
  if (isRegexRule(rule)) return new RegExp(rule.slice(1, rule.lastIndexOf("/")));
  const escaped = rule.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}(\\s|$)`);
}

export function parseRules(raw) {
  return {
    raw,
    allow: raw.allow.map((rule) => ({ rule, re: toMatcher(rule) })),
    deny: raw.deny.map((rule) => ({ rule, re: toMatcher(rule) })),
  };
}

/** Replace a leading $HOME / ${HOME} in each rule with the user's home folder, so one rules file works on any machine. */
export function expandHome(raw, home = homedir()) {
  const expand = (rule) => rule.replace(/^\$(HOME\b|\{HOME\})/, home);
  const list = (xs) => (xs ? xs.map(expand) : xs);
  return { ...raw, allow: list(raw.allow), deny: list(raw.deny), cliExtraAllow: list(raw.cliExtraAllow) };
}

export const loadRawRules = (path = DEFAULT_RULES_PATH) => expandHome(JSON.parse(readFileSync(path, "utf8")));
export const loadRules = (path = DEFAULT_RULES_PATH) => parseRules(loadRawRules(path));

// Fallback splitter when the runtime does not provide parsed segments.
export const splitCommand = (text) =>
  text.split(/\s*(?:&&|\|\||;|\||\n)\s*/).map((s) => s.trim()).filter(Boolean);

/** Decide a shell command: { decision: "allow" | "deny" | "ask", reason }. Deny wins. */
export function evaluateShell(rules, request) {
  const segments = request.commandSegments?.length
    ? request.commandSegments.map((s) => s.fullCommandText.trim()).filter(Boolean)
    : splitCommand(request.fullCommandText ?? "");

  for (const segment of segments) {
    const denied = rules.deny.find((d) => d.re.test(segment));
    if (denied) return { decision: "deny", reason: `"${segment}" is blocked by rule ${denied.rule}` };
  }
  const unmatched = segments.filter((s) => !rules.allow.some((a) => a.re.test(s)));
  if (unmatched.length === 0) return { decision: "allow", reason: "matches allow rules" };
  return { decision: "ask", reason: `not on the allow list: ${unmatched.join(" | ")}` };
}

const insideRepo = (repo, file) => {
  const rel = relative(repo, resolve(repo, file));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(".git/") && rel !== ".git";
};

/** Short human-readable description of a permission request. */
export function describeRequest(request) {
  switch (request.kind) {
    case "shell": return request.fullCommandText ?? "";
    case "write": return `write ${request.fileName ?? ""}`;
    case "read": return `read ${request.path ?? request.fileName ?? ""}`;
    case "url": return `fetch ${request.url ?? ""}`;
    case "mcp": return `MCP ${request.serverName ?? ""} ${request.toolName ?? ""}`.trim();
    default: return request.kind;
  }
}

/** Decide any permission request for a session working in `repo`. */
export function evaluateRequest(rules, request, repo) {
  let verdict;
  if (request.kind === "shell") verdict = evaluateShell(rules, request);
  else if (request.kind === "read") verdict = { decision: "allow", reason: "reads are allowed" };
  else if (request.kind === "write") {
    verdict = request.fileName && insideRepo(repo, request.fileName)
      ? { decision: "allow", reason: "write inside the repo" }
      : { decision: "ask", reason: "write outside the repo (or inside .git)" };
  } else verdict = { decision: "ask", reason: `${request.kind} request` };

  if (request.managedApprovalRequired && verdict.decision === "allow") {
    verdict = { decision: "ask", reason: "organisation policy requires a human decision" };
  }
  return verdict;
}
