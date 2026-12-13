import { ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { CheckCard } from "./Check";
import { Activity, Details } from "./Details";
import type { PanelData, Reading } from "./types";
import { Appearance, Button, Next, styles, useStyles, type Theme } from "./ui";

function Follow({ data }: { data: PanelData }) {
  const s = useStyles();
  return (
    <View style={s.row}>
      <View style={{ backgroundColor: s.c.foreground, borderRadius: 4, padding: 2 }}>
        <ProviderIcon provider={data.provider} color={s.c.surface0} size={10} />
      </View>
      <Text style={{ ...s.font(s.sm + 0.5, s.c.foregroundMuted), flex: 1 }}>
        This session · <Text style={{ color: s.c.foreground, fontWeight: "500" }}>{data.title}</Text>
      </Text>
      <View style={{ width: 7, height: 7, borderRadius: 4,
        backgroundColor: data.state === "Working" ? s.c.accent : s.c.foregroundMuted }} />
      <Text style={s.font(s.sm + 0.5, s.c.foregroundMuted)}>{data.state}</Text>
    </View>
  );
}

function GoalCard({ data, edit }: { data: Reading; edit: () => void }) {
  const s = useStyles();
  const [open, setOpen] = useState(data.historyOpen ?? false);
  const { goal, check, blocked } = data.session;
  if (!("text" in goal)) {
    const empty = goal.kind === "none";
    return (
      <View style={s.card}>
        <Text style={s.body}>{empty ? "No goal yet" : "The draft changed. Compass didn't start a check."}</Text>
        <View style={s.actions}>
          {empty ? <Button label="Edit goal" onPress={edit} /> : <Button label="Reload goal" />}
        </View>
      </View>
    );
  }
  const locked = blocked || check.kind === "job" || check.kind === "stopped" ||
    data.correction === "refused" || (check.kind === "result" && check.answer === "absence");
  return (
    <View style={s.card}>
      <View style={[s.row, { marginBottom: 6, gap: 12, flexWrap: "wrap" }]}>
        <Text style={[s.label, { marginRight: "auto" }]}>Goal</Text>
        {!locked && <Button label="Edit goal" kind="link" onPress={edit} />}
        {!locked && goal.history.length > 0 &&
          <Button label={`Goal history · ${goal.history.length}`} kind="link" expanded={open} onPress={() => setOpen(!open)} />}
      </View>
      <Text style={s.font(s.base + 0.5, s.c.foreground, 1.5)}>{goal.text}</Text>
      <Text style={s.caption}>{goal.source} · {goal.time}</Text>
      {goal.bindingWhy && <Next heading={false}>Another session with the same short ID would share this goal. Check that the goal belongs to this session.</Next>}
      {open && goal.history.map((revision, index) => (
        <View key={index} style={s.rule}>
          <Text style={s.font(s.base - 1)}>{revision.text}</Text>
          <Text style={s.caption}>{revision.source} · {revision.time}</Text>
        </View>
      ))}
    </View>
  );
}

function SessionBody({ data }: { data: Reading }) {
  const s = useStyles();
  const { goal, liveOn } = data.session;
  const saved = "text" in goal ? goal.text : "";
  const [draft, setDraft] = useState(data.edit?.text);
  const edit = () => setDraft(saved);
  if (draft !== undefined) {
    const conflict = data.edit?.conflict;
    const label = conflict ? "Your edit" : "Goal";
    return (
      <View style={s.card}>
        {conflict && <>
          <Text style={s.question}>Someone saved a different goal.</Text>
          <Text style={s.why}>{saved}</Text>
          <Text style={[s.caption, { marginBottom: 12 }]}>Your edit is still here.</Text>
        </>}
        <Text style={[s.label, { marginBottom: 6 }]}>{label}</Text>
        <TextInput accessibilityLabel={label} multiline value={draft} onChangeText={setDraft}
          style={{ ...s.body, minHeight: 130, textAlignVertical: "top", backgroundColor: s.c.surface0,
            borderWidth: 1, borderColor: s.c.border, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10 }} />
        {conflict ? <View style={s.actions}><Button label="Reload goal" /></View> :
          <View style={[s.actions, { justifyContent: "flex-end", gap: 8 }]}>
            <Button kind="ghost" label="Cancel" onPress={() => setDraft(undefined)} />
            <Button kind="primary" label="Save goal" />
          </View>}
      </View>
    );
  }
  return <>
    <GoalCard data={data} edit={edit} />
    {liveOn && <Text style={s.label}>Live monitor is on. Compass checks progress while you view this session.</Text>}
    {"text" in goal && <CheckCard data={data} edit={edit} />}
    <Activity session={data.session} />
    <Details data={data} />
  </>;
}

export function Panel({ theme, compact, data }: { theme: Theme; compact: boolean; data: PanelData }) {
  const s = styles(theme);
  return (
    <Appearance.Provider value={s}>
      <ScrollView testID="compass-panel" style={{ flex: 1, backgroundColor: s.c.surface0 }}
        contentContainerStyle={{ paddingLeft: compact ? 16 : 17, paddingRight: 16, paddingTop: compact ? 14 : 22, paddingBottom: 28, gap: 14 }}>
        <Follow data={data} />
        {"problem" in data ?
          <View style={s.card}>
            <Text style={s.question}>{data.problem.reason}</Text>
            <Next>{data.problem.next}</Next>
          </View> :
          <SessionBody key={data.provider + ":" + data.session.sid} data={data} />}
      </ScrollView>
    </Appearance.Provider>
  );
}
