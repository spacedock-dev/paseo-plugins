import type { Panel } from "../shared/compass";
import { time } from "./problems";

type Citation = Panel["citations"][number];

function entryName({ subject, type, result }: Citation) {
  switch (subject) {
    case "write": return "a file write";
    case "check": return `a ${result || "recorded"} test or build`;
    case "pr": return "a pull request created";
    case "helper": return "a helper finishing";
    case "skill": return "a skill used";
    case "ci_command": return `a ${result?.toLowerCase() || "recorded"} ci check`;
    case "command": return result === "passed" ? "a command that exited 0" :
      result === "failed" ? "a command that exited non-zero" : "a command, status not recorded";
  }
  if (type === "user_message") return "your message";
  if (type === "agent_message" || type === "assistant_message") return "the agent's message";
  return "an entry";
}

function entryPhrase(entry: Citation) {
  // Paseo has no resultAt for a helper's finish.
  const at = entry.subject !== "helper" && entry.at && entry.at > 0 && time(entry.at);
  return entryName(entry) + (at ? ` at ${at}` : "");
}

// Compass frontend/src/drift/result.ts verdictLine in plain mode.
export function departureSentence({ drift_view: drift, citations }: Panel, soFar?: boolean) {
  const keys = new Set(drift.departures?.filter(Boolean));
  const count = keys.size;
  if (!count) return;
  const facts = new Map(citations.map(fact => [fact.fact_id, fact]));
  const entries = new Map<string, Citation>();
  const located = new Set<string>();
  for (const line of drift.lines ?? []) {
    if (!line.key || !keys.has(line.key)) continue;
    for (const id of line.cites ?? []) {
      const fact = facts.get(id);
      if (!fact) continue;
      located.add(line.key);
      entries.set(fact.entry_id || id, fact);
    }
  }

  const distinct = [...entries.values()];
  let where = "";
  if (distinct.length === 1) {
    const all = count === 1 || located.size !== count ? "" : count === 2 ? "both " : "all ";
    where = `, ${all}at ${entryPhrase(distinct[0])}`;
  } else if (distinct.length === 2) {
    where = `, at ${distinct.map(entryPhrase).join(" and ")}`;
  } else if (distinct.length > 2) {
    where = `, citing ${distinct.length} entries`;
    const times = distinct.map(entry => entry.at ?? 0);
    if (times.every(at => at > 0 && time(at))) {
      where += ` from ${time(Math.min(...times))} to ${time(Math.max(...times))}`;
    }
  }
  return `${soFar ? "So far, " : ""}Compass found ${count} departure${count === 1 ? "" : "s"}${where}.`;
}
