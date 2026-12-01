// One identity (emoji + name) per agent and per step, used everywhere Jarvis shows who is doing what.
// JARVIS_EMOJI=0 (or --no-emoji) swaps the emojis for plain text, for terminals that draw them badly.

export const emojiEnabled = () => process.env.JARVIS_EMOJI !== "0";

export const AGENTS = {
  "ticket-planner": { emoji: "🧠", name: "Planner" },
  "ticket-planner-lite": { emoji: "⚡", name: "Quick planner" },
  "ticket-implementer": { emoji: "🛠️", name: "Implementer" },
  "ticket-reviewer": { emoji: "🔍", name: "Reviewer" },
  "ticket-tester": { emoji: "🧪", name: "Tester" },
  "ticket-pr-publisher": { emoji: "🚀", name: "Publisher" },
  "ticket-responder": { emoji: "💬", name: "Responder" },
  copilot: { emoji: "🤖", name: "Copilot" },
  jarvis: { emoji: "🧹", name: "Clean up" },
};

const ICONS = {
  plan: "📋", build: "🛠️", check: "🔍🧪", review: "🔍", test: "🧪", publish: "🚀", feedback: "💬", done: "✅",
  merged: "🔀", closed: "❌", cleanup: "🧹", waiting: "⏳", copilot: "🤖", stop: "🛑", warn: "⚠️",
};

/** The emoji for a step or state, or "" when emojis are off. */
export const icon = (name) => (emojiEnabled() ? ICONS[name] ?? "" : "");

/** `icon(name)` followed by a space, or "" when emojis are off. Handy for prefixes. */
export const iconSp = (name) => (emojiEnabled() && ICONS[name] ? `${ICONS[name]} ` : "");

/** "🔍 Reviewer", or "[Reviewer]" when emojis are off. */
export function agentTag(agent) {
  const a = AGENTS[agent] ?? { emoji: "•", name: agent ?? "Jarvis" };
  return emojiEnabled() ? `${a.emoji} ${a.name}` : `[${a.name}]`;
}

/** Just the agent's emoji, or "" when emojis are off. */
export const agentIcon = (agent) => (emojiEnabled() ? AGENTS[agent]?.emoji ?? "" : "");
