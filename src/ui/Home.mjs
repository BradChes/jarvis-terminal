import React, { useEffect, useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import TextInput from "ink-text-input";
import { basename } from "node:path";
import { describeState } from "../engine.mjs";

const h = React.createElement;

export const relativeTime = (iso, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
};

/** Pad or cut text to exactly `width` columns (plain text only). */
const fit = (text, width) => (text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text.padEnd(width));

/**
 * Home screen: every ticket Jarvis knows about, in any repo, plus a prompt for tickets and /commands.
 * `runs` are saved states (live engine state where a ticket is open), newest first.
 */
export function Home({ runs, notice, cwd, onOpen, onSubmit, onQuit }) {
  const { columns = 80, rows = 30 } = useWindowSize();
  const [selected, setSelected] = useState(0);
  const [value, setValue] = useState("");

  useEffect(() => { setSelected((x) => Math.min(x, Math.max(0, runs.length - 1))); }, [runs.length]);

  useInput((ch, key) => {
    if (key.ctrl && ch === "c") return onQuit();
    if (key.upArrow) return setSelected((x) => Math.max(0, x - 1));
    if (key.downArrow) return setSelected((x) => Math.min(Math.max(0, runs.length - 1), x + 1));
    if (key.escape) return setValue("");
  });

  const submit = (text) => {
    setValue("");
    if (text.trim()) return onSubmit(text.trim());
    if (runs[selected]) onOpen(runs[selected].ticket);
  };

  const width = Math.max(40, (columns || 80) - 4);
  const statusWidth = Math.max(16, width - 12 - 22 - 10 - 12 - 2);
  const noticeLines = notice ? notice.split("\n").length : 0;
  const listHeight = Math.max(3, (rows || 30) - 10 - noticeLines);
  const start = Math.min(Math.max(0, selected - listHeight + 1), Math.max(0, runs.length - listHeight));
  const visible = runs.slice(start, start + listHeight);

  return h(Box, { flexDirection: "column" },
    h(Box, { borderStyle: "round", borderColor: "cyan", paddingX: 1 },
      h(Text, { bold: true, color: "cyan" }, "🤖 Jarvis  "),
      h(Text, { color: "gray", wrap: "truncate-start" }, `${cwd}   ${runs.length} ticket${runs.length === 1 ? "" : "s"}`)),
    h(Box, { flexDirection: "column", borderStyle: "single", borderColor: "gray", paddingX: 1 },
      runs.length === 0
        ? h(Text, { color: "gray" }, "No tickets yet. Type a ticket key below to start one, e.g. PROJ-123 --quick")
        : null,
      ...visible.map((s, i) => {
        const isSelected = start + i === selected;
        const status = describeState(s);
        const color = s.busy ? "yellow" : s.phase === "done" ? "green" : s.gate === "error" || s.gate === "stopped" ? "red" : s.gate ? "cyan" : "white";
        return h(Text, { key: s.ticket, wrap: "truncate-end" },
          h(Text, { color: isSelected ? "cyan" : "gray" }, isSelected ? "▸ " : "  "),
          h(Text, { bold: true }, fit(s.ticket, 12)),
          h(Text, { color: "gray" }, fit(basename(s.repo ?? ""), 22)),
          h(Text, { color }, fit(status, statusWidth)),
          h(Text, { color: "gray" }, ` ${fit(`${(s.usage?.cost ?? 0).toFixed(1)} req`, 10)}${relativeTime(s.updatedAt)}`));
      })),
    notice ? h(Box, { paddingX: 1 }, h(Text, { color: "yellow" }, notice)) : null,
    h(Box, { paddingX: 1 },
      h(Text, { color: "cyan", bold: true }, "❯ "),
      h(TextInput, { value, onChange: setValue, onSubmit: submit, placeholder: "type a ticket (e.g. PROJ-123 --quick) or /help" })),
    h(Box, { paddingX: 1 },
      h(Text, { color: "gray" }, runs.length ? "↑/↓ choose · Enter open · " : "", "/help commands · Ctrl-C quit")));
}
