import React, { useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import TextInput from "ink-text-input";
import { projectKey } from "../registry.mjs";

const h = React.createElement;
const CLONE = { clone: true };

export const filterEntries = (entries, filter) => {
  const f = filter.trim().toLowerCase();
  return f ? entries.filter((e) => e.name.toLowerCase().includes(f) || e.path.toLowerCase().includes(f)) : entries;
};

/**
 * Choose the repo for a new ticket. Best guesses are listed first, but nothing is chosen for you:
 * a Jira project can have tickets for several repos. The last option clones a repo with `gh`.
 */
export function RepoPicker({ ticket, entries, cloneRoot, onChoose, onCancel, onClone }) {
  const { rows = 30 } = useWindowSize();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState("list"); // list | clone | cloning
  const [spec, setSpec] = useState("");
  const [error, setError] = useState(null);

  const items = [...filterEntries(entries, filter), CLONE];
  const index = Math.min(selected, items.length - 1);

  useInput((ch, key) => {
    if (mode === "cloning") return;
    if (key.escape) {
      setError(null);
      return mode === "clone" ? setMode("list") : onCancel();
    }
    if (mode !== "list") return;
    if (key.upArrow) return setSelected(Math.max(0, index - 1));
    if (key.downArrow) return setSelected(Math.min(items.length - 1, index + 1));
  });

  const choose = () => {
    const item = items[index];
    if (item.clone) { setError(null); return setMode("clone"); }
    onChoose(item.path);
  };

  const clone = (text) => {
    if (!text.trim()) return;
    setMode("cloning");
    setError(null);
    onClone(text.trim()).then(onChoose, (e) => { setError(e.message); setMode("clone"); });
  };

  const listHeight = Math.max(3, (rows || 30) - 9);
  const start = Math.min(Math.max(0, index - listHeight + 1), Math.max(0, items.length - listHeight));
  const visible = items.slice(start, start + listHeight);

  return h(Box, { flexDirection: "column" },
    h(Box, { borderStyle: "round", borderColor: "cyan", paddingX: 1, flexDirection: "column" },
      h(Text, { bold: true }, `Which repo is ${ticket} for?`),
      h(Text, { color: "gray" }, `Repos you've used for ${projectKey(ticket)} are listed first. Tickets in one Jira project can belong to different repos, so please check.`)),
    mode === "list"
      ? h(Box, { flexDirection: "column", borderStyle: "single", borderColor: "gray", paddingX: 1 },
          ...visible.map((item, i) => {
            const isSelected = start + i === index;
            const pointer = h(Text, { color: isSelected ? "cyan" : "gray" }, isSelected ? "▸ " : "  ");
            if (item.clone) return h(Text, { key: "clone" }, pointer, h(Text, { color: "cyan" }, "＋ Clone a repo from GitHub…"));
            return h(Text, { key: item.path, wrap: "truncate-end" }, pointer,
              h(Text, { bold: isSelected }, item.name),
              item.tag ? h(Text, { color: "green" }, `  ${item.tag}`) : null,
              h(Text, { color: "gray" }, `  ${item.path}`));
          }))
      : h(Box, { flexDirection: "column", borderStyle: "single", borderColor: "gray", paddingX: 1 },
          h(Text, null, `Clone into ${cloneRoot}/<name> using the GitHub CLI (gh).`),
          mode === "cloning" ? h(Text, { color: "yellow" }, `Cloning ${spec}…`) : null),
    error ? h(Box, { paddingX: 1 }, h(Text, { color: "red" }, `⚠ ${error}`)) : null,
    h(Box, { paddingX: 1 },
      mode === "list"
        ? [h(Text, { key: "l", color: "cyan", bold: true }, "Filter: "),
           h(TextInput, { key: "i", value: filter, onChange: (v) => { setFilter(v); setSelected(0); }, onSubmit: choose, placeholder: "type part of a repo name" })]
        : mode === "clone"
          ? [h(Text, { key: "l", color: "cyan", bold: true }, "GitHub repo: "),
             h(TextInput, { key: "i", value: spec, onChange: setSpec, onSubmit: clone, placeholder: "owner/name or https://github.com/owner/name" })]
          : h(Text, { color: "gray" }, "Please wait…")),
    h(Box, { paddingX: 1 }, h(Text, { color: "gray" },
      mode === "list" ? "↑/↓ choose · Enter select · Esc cancel" : "Enter clone · Esc back")));
}
