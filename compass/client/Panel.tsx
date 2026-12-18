import { ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { CheckCard } from "./Check";
import { Setup } from "./Setup";
import { Activity, Details } from "./Details";
import type { PanelData, Reading } from "./types";
import { Appearance, BoardDirection, Button, Next, styles, useStyles, type Theme } from "./ui";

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
      {data.state && <View style={{ width: 7, height: 7, borderRadius: 4,
        backgroundColor: data.state === "Working" ? s.c.accent : s.c.foregroundMuted }} />}
      <Text style={s.font(s.sm + 0.5, s.c.foregroundMuted)}>{data.state}</Text>
    </View>
  );
}

function GoalCard({ data, edit }: { data: Reading; edit?: () => void }) {
  const s = useStyles();
  const [open, setOpen] = useState(data.historyOpen ?? false);
  const { goal, check, blocked } = data.session;
  if (!("text" in goal)) {
    const empty = goal.kind === "none";
    return (
      <View style={s.card}>
        <Text style={s.body}>{empty ? "No goal yet" : "The draft changed. Compass didn't start a check."}</Text>
        {!(empty && blocked) && <>
          {empty && data.session.step && <>
            <Next>{data.session.step.sentence}</Next>
            {data.session.step.destination && <BoardDirection required advice={[data.session.step.sentence]} />}
          </>}
          <View style={s.actions}>
            {empty ? <Button label="Edit goal" onPress={check.kind === "job" ? undefined : edit} /> :
              <Button label="Reload goal" onPress={data.actions?.refresh} />}
          </View>
        </>}
      </View>
    );
  }
  const locked = blocked || data.session.step?.control === "goal-editor" || check.kind === "job" || check.kind === "stopped" ||
    data.steerRefusal || (check.kind === "result" && check.answer === "absence" && typeof check.next === "object");
  return (
    <View style={s.card}>
      <View style={[s.row, { marginBottom: 6, gap: 12, flexWrap: "wrap" }]}>
        <Text style={[s.label, { marginRight: "auto" }]}>Goal</Text>
        {!locked && !data.session.keep && <Button label="Edit goal" kind="link" onPress={edit} />}
        {!locked && goal.history.length > 0 &&
          <Button label={`Goal history · ${goal.history.length}`} kind="link" expanded={open} onPress={() => setOpen(!open)} />}
      </View>
      <Text style={s.font(s.base + 0.5, s.c.foreground, 1.5)}>{goal.text}</Text>
      <Text style={s.caption}>{goal.source} · {goal.time}</Text>
      {goal.historyUnavailable && <Text style={s.caption}>Goal history unavailable</Text>}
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
  const { goal, check, blocked } = data.session;
  const saved = "text" in goal ? goal.text : "";
  const [local, setDraft] = useState(data.edit?.text);
  const draft = data.actions ? data.edit?.text : local;
  const edit = data.actions ? data.actions.edit : () => setDraft(saved);
  if (draft !== undefined) {
    const conflict = data.edit?.conflict;
    if (data.edit?.changed) return (
      <View style={s.card}>
        <Text style={s.question}>The session or board changed.</Text>
        <View style={s.actions}><Button label="Reload goal" onPress={data.actions?.refresh} /></View>
      </View>
    );
    const label = conflict || data.edit?.compare ? "Your edit" : "Goal";
    return (
      <View style={s.card}>
        {(conflict || data.edit?.compare) && <>
          <Text style={s.question}>{conflict ? "Someone saved a different goal." : "Current goal"}</Text>
          {!data.edit?.awaiting && <Text style={s.why}>{saved}</Text>}
          <Text style={[s.caption, { marginBottom: 12 }]}>Your edit is still here.</Text>
        </>}
        <Text style={[s.label, { marginBottom: 6 }]}>{label}</Text>
        <TextInput accessibilityLabel={label} multiline value={draft} onChangeText={data.actions?.change ?? setDraft}
          editable={check.kind !== "job" && (!data.actions || !!data.actions.save || !!conflict)}
          style={{ ...s.body, minHeight: 130, textAlignVertical: "top", backgroundColor: s.c.surface0,
            borderWidth: 1, borderColor: s.c.border, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10 }} />
        {check.kind === "job" && <Text style={s.why}>A check is running. You can edit again when it finishes.</Text>}
        {data.edit?.error && <>
          <Text style={s.why}>{data.edit.error}</Text>
          <BoardDirection advice={[data.edit.error]} />
        </>}
        {conflict ? <View style={s.actions}><Button label="Reload goal" onPress={data.actions?.refresh} /></View> :
          <View style={[s.actions, { justifyContent: "flex-end", gap: 8 }]}>
            <Button kind="ghost" label="Cancel" onPress={data.edit?.pending ? undefined : data.actions?.discard ?? (() => setDraft(undefined))} />
            <Button kind="primary" label="Save goal" onPress={data.actions?.save} />
          </View>}
      </View>
    );
  }
  return <>
    <GoalCard data={data} edit={edit} />
    {("text" in goal || check.kind === "job" || (goal.kind === "none" && blocked)) && <CheckCard data={data} edit={edit} />}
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
          <Setup key={data.problem.reason} problem={data.problem} /> :
          <SessionBody key={data.provider + ":" + data.session.sid} data={data} />}
      </ScrollView>
    </Appearance.Provider>
  );
}
