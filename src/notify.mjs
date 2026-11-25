import { execFile } from "node:child_process";

/** Which activity entries are worth a desktop notification: checkpoints and stops. */
export function notificationFor(entry, ticket) {
  if (entry.kind === "gate") return { title: `Jarvis · ${ticket}`, message: entry.text };
  if (entry.kind === "error") return { title: `Jarvis · ${ticket} needs you`, message: entry.text };
  return null;
}

/** The command that shows a notification on this platform, or null if there isn't one. */
export function notifyCommand(platform, { title, message }) {
  if (platform === "darwin") {
    // Text is passed as arguments, never inserted into the script, so quotes in messages are safe.
    return ["osascript", [
      "-e", "on run argv",
      "-e", 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"',
      "-e", "end run",
      title, message,
    ]];
  }
  if (platform === "linux") return ["notify-send", [title, message]];
  return null;
}

/** Show a desktop notification without waiting for it or ever failing. */
export function notify(note, { platform = process.platform, run = execFile } = {}) {
  const command = notifyCommand(platform, note);
  if (!command) return;
  try {
    run(command[0], command[1], () => {});
  } catch {
    // Notifications are best-effort.
  }
}
