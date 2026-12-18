import { useState } from "react";
import { Text, View } from "react-native";
import type { Reading, Session } from "./types";
import { Button, useStyles } from "./ui";

export function Activity({ session }: { session: Session }) {
  const s = useStyles();
  const { c } = s;
  const { files, runningFor, startToLastActivity, activity } = session;
  const heading = { ...s.label, marginTop: 2, marginHorizontal: 2, marginBottom: -6 };
  const tile = { ...s.card, flex: 1, paddingVertical: 9, paddingHorizontal: 10, borderRadius: 10 };
  const value = { ...s.body, fontWeight: "500", marginTop: 2 } as const;
  const dot = { you: c.foreground, ok: c.statusSuccess, bad: c.statusDanger, quiet: c.foregroundMuted };
  return (
    <>
      <Text accessibilityRole="header" style={heading}>At a glance</Text>
      <View style={s.row}>
        <View style={tile}>
          <Text style={s.label}>{startToLastActivity ? "Start to last recorded activity" : "Running for"}</Text>
          <Text style={value}>{startToLastActivity ?? runningFor}</Text>
        </View>
        <View style={tile}>
          <Text style={s.label}>Files changed</Text>
          <Text style={value}>
            {files.count}
            {files.additions != null && <Text style={s.font(s.sm, c.statusSuccess)}> +{files.additions}</Text>}
            {files.deletions != null && <Text style={s.font(s.sm, c.statusDanger)}> −{files.deletions}</Text>}
          </Text>
        </View>
      </View>
      {activity && <>
        <Text accessibilityRole="header" style={heading}>What happened</Text>
        <View style={s.card}>
          {activity.note && <Text style={s.label}>{activity.note}</Text>}
          {activity.events.map(({ time, text, tone }, index) => (
            <View key={index} style={[s.row, { gap: 10, alignItems: "flex-start", paddingVertical: 6 }]}>
              <Text style={[s.label, { minWidth: 38, paddingTop: 1, fontVariant: ["tabular-nums"] }]}>{time}</Text>
              <View style={{ width: 7, height: 7, borderRadius: 4, marginTop: 6, backgroundColor: dot[tone] }} />
              <Text style={{ ...s.font(s.base - 1, tone === "quiet" ? c.foregroundMuted : c.foreground), flex: 1 }}>{text}</Text>
            </View>
          ))}
        </View>
      </>}
    </>
  );
}

function Facts({ data }: { data: Reading }) {
  const s = useStyles();
  const { board, route, workspace, sid, goal, check, reading } = data.session;
  const { port } = board;
  const rows = Number.isInteger(port) && port >= 1 && port <= 65535 ?
    [["Board", `Port ${port} · newest healthy board`], ["Board address", `http://127.0.0.1:${port}`]] :
    [["Board", "Port unavailable"]];
  rows.push(["Check model", route.model]);
  const { agentId, resumeId, numbered, checksLeft } = data.session;
  if (route.cliProvider) rows.push(["CLI provider", route.cliProvider]);
  if (numbered != null) rows.push(["Numbered entries", String(numbered)]);
  if (check.kind === "result") {
    if (!check.entriesRead && agentId && !check.estimate) rows.push(["Entries read", data.session.selected?.toString() ?? "Selection unavailable"]);
    if (check.revisionRead != null && agentId) rows.push(["Goal revision checked", String(check.revisionRead)]);
    if (check.entriesRead) rows.push(["Entries read", check.entriesRead.map(n => "#" + n).join(", ")]);
    if (check.capacity) rows.push(["Prompt size", `${check.capacity.promptKB} KB of ${check.capacity.maximumKB} KB`]);
  }
  if ("bindingWhy" in goal && goal.bindingWhy) rows.push(["Goal", goal.bindingWhy]);
  rows.push(["Agent", `${data.provider} · ${sid}`], ["Workspace", workspace]);
  if (agentId) rows.push(["Paseo agent", agentId]);
  if (resumeId) rows.push(["Provider session", resumeId]);
  if (checksLeft != null) rows.push(["Daily checks", checksLeft + " left"]);
  if (reading && Number.isSafeInteger(reading.limit) && reading.limit > 0 &&
      Number.isSafeInteger(reading.used) && reading.used >= 0) {
    rows.push(["Daily checks", `${Math.max(0, reading.limit - reading.used)} of ${reading.limit} left`]);
  }
  return (
    <View style={{ marginTop: 10, gap: 4 }}>
      {data.provider === "codex" && <Text style={s.body}>Compass gives no level for Codex sessions.</Text>}
      {rows.map(([key, value]) => (
        <View key={key} style={[s.row, { alignItems: "flex-start", gap: 14 }]}>
          <Text style={[s.label, { width: s.sm * 6.5 }]}>{key}</Text>
          <Text style={{ ...s.font(s.sm - 0.5), fontFamily: "monospace", flex: 1 }}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

export function Details({ data }: { data: Reading }) {
  const s = useStyles();
  const [technical, setTechnical] = useState(data.technicalOpen ?? false);
  const [localPrivacy, setLocalPrivacy] = useState(data.privacyOpen ?? false);
  const privacy = data.actions?.togglePrivacy ? data.privacyOpen : localPrivacy;
  const { route } = data.session;
  return (
    <>
      <View style={[s.rule, { marginTop: 0 }]}>
        <Button kind="disclosure" label="Show technical details" expanded={technical}
          icon={technical ? "ChevronDown" : "ChevronRight"} onPress={() => setTechnical(!technical)} />
        {technical && <Facts data={data} />}
      </View>
      {route.disclosure && <View style={{ gap: 6 }}>
        <Text style={s.font(s.sm, s.c.foregroundMuted, 1.5)}>A progress check sends your goal and session activity to {route.destination || "the selected AI provider"}.</Text>
        <Button kind="privacy" label="What is sent" expanded={privacy}
          icon={privacy ? "ChevronDown" : "ChevronRight"} onPress={data.actions?.togglePrivacy ?? (() => setLocalPrivacy(!privacy))} />
        {privacy && <Text style={s.notice}>{route.disclosure}</Text>}
      </View>}
    </>
  );
}
