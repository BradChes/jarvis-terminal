import { existsSync } from "node:fs";
import { DEFAULT_RULES_PATH } from "./permissions.mjs";

export const REQUIRED_AGENTS = ["ticket-planner", "ticket-planner-lite", "ticket-implementer", "ticket-reviewer", "ticket-tester", "ticket-pr-publisher", "ticket-responder"];
export const SKILLS = ["ticket-plan", "ticket-implement", "ticket-review", "ticket-test", "ticket-pr-publish", "ticket-pr-respond", "twg-jira", "modern-ios-engineer"];

/** Ask Copilot which agents and skills it can see from `cwd`. Returns { ok, lines }. */
export async function checkSetup(client, cwd) {
  const session = await client.createSession({
    workingDirectory: cwd,
    enableConfigDiscovery: true,
    onPermissionRequest: () => ({ kind: "user-not-available" }),
  });
  try {
    const agents = (await session.rpc.agent.list()).agents?.map((a) => a.name) ?? [];
    const skills = (await session.rpc.skills.list()).skills?.map((s) => s.name) ?? [];
    const lines = [
      ...REQUIRED_AGENTS.map((a) => `${agents.includes(a) ? "✔" : "✖"} agent ${a}`),
      ...SKILLS.map((s) => `${skills.includes(s) ? "✔" : "✖"} skill ${s}${s === "modern-ios-engineer" ? " (optional)" : ""}`),
      `${existsSync(DEFAULT_RULES_PATH) ? "✔" : "✖"} rules ${DEFAULT_RULES_PATH}`,
    ];
    return { ok: REQUIRED_AGENTS.every((a) => agents.includes(a)), lines };
  } finally {
    await session.disconnect();
  }
}
