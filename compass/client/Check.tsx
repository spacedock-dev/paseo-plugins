import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Text, View } from "react-native";
import type { Check, Departure, Level, Reading, Result } from "./types";
import { cardAdvice, reviewAdvice } from "./problems";
import { BoardDirection, Button, Next, useStyles } from "./ui";

const levels = {
  "On track": [1, "statusSuccess"],
  "Slightly off course": [2, "statusWarning"],
  "Off course": [3, "statusDanger"],
  "Way off course": [4, "statusDanger"],
} as const;
function Headline({ title, level, soFar }: { title: string; level?: Level; soFar?: boolean }) {
  const s = useStyles();
  const color = level ? s.c[levels[level][1]] :
    title === "Out of date" ? s.c.statusWarning : title === "Can't tell" || title === "Goal too vague to check" || title === "Too early to tell"
      ? s.c.foregroundMuted : s.c.foreground;
  return (
    <View style={[s.row, { marginTop: 10, flexWrap: "wrap", gap: 10 }]}>
      <Text style={[s.word, { color }]}>{soFar ? "So far: " + title : title}</Text>
      {level && (
        <View testID="meter" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          style={[s.row, { gap: 3, marginLeft: "auto" }]}>
          {[1, 2, 3, 4].map(i => (
            <View key={i} style={{ width: 22, height: 5, borderRadius: 3,
              backgroundColor: i <= levels[level][0] ? color : s.c.surface2 }} />
          ))}
        </View>
      )}
    </View>
  );
}

function CheckButton({ again = true, data, edit }: { again?: boolean; data: Reading; edit?: () => void }) {
  const s = useStyles();
  if (data.session.unsettled || data.session.destinationSetup) return null;
  return <>
    {data.session.goal.kind === "draft" && <Text style={s.why}>Checking saves this draft as your goal.</Text>}
    {data.privacyChanged && <Text style={s.why}>Check settings changed. Review What is sent before pressing Check progress again.</Text>}
    <View style={s.actions}>
      {edit && <Button label="Edit goal" onPress={edit} />}
      {again ? <Button key={data.checkKey} label="Check progress again" icon="RotateCw" onPress={data.actions?.check} /> : <Button key={data.checkKey} label="Check progress" kind="primary" onPress={data.actions?.check} />}
      <View style={[s.row, { gap: 5 }]}>
        <Icon name="Sun" color={s.c.foregroundMuted} size={12} />
        <Text style={s.label}>Uses AI</Text>
      </View>
    </View>
  </>;
}

function Evidence({ departures, showTitle }: { departures: Departure[]; showTitle: boolean }) {
  const s = useStyles();
  return (
    <View style={[s.rule, { paddingTop: 12, gap: 8 }]}>
      {showTitle && <Text style={{ ...s.font(s.base - 1), fontWeight: "600" }}>Departs from your goal · {departures.length}</Text>}
      {departures.map(({ rule, quotes }, index) => (
        <View key={index} style={{ gap: 8 }}>
          <Text style={s.label}>"{rule}"</Text>
          {quotes.map((q, i) => (
            <View key={i} style={{ borderLeftWidth: 2, borderColor: s.c.border, paddingHorizontal: 10, paddingVertical: 6 }}>
              <Text style={[s.label, { marginBottom: 2 }]}>{q.who}</Text>
              <Text style={s.small}>{q.text}</Text>
              <Text style={{ ...s.font(s.sm - 0.5, s.c.foregroundMuted), marginTop: 4 }}>{q.number == null ? "Entry number unavailable" : "#" + q.number} · {q.at}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function Steer({ data: { correction, steerRefusal, actions }, suggestion }: { data: Reading; suggestion?: string }) {
  const s = useStyles();
  if (steerRefusal) return (
    <Next heading={false}>
      <Text style={s.small}>{steerRefusal === "copy" ?
        "Compass could not record the copy. Your clipboard and composer are unchanged." :
        "Compass could not put the message in the composer. Your clipboard and composer are unchanged."}</Text>
      <View style={s.actions}><Button label="Refresh" onPress={actions?.refresh} /></View>
    </Next>
  );
  if (correction) return (
    <View style={[s.inset, s.row, { alignItems: "flex-start", paddingTop: 22, borderColor: s.c.statusSuccess }]}>
      <Icon name="Check" color={s.c.statusSuccess} size={16} />
      <Text style={{ ...s.font(s.sm + 0.5, s.c.statusSuccess), flex: 1 }}>
        {correction === "sent" ? "Sent. Give the agent a turn, then check progress again." :
          "In the composer below. Edit it if you like, then send. Nothing is sent until you do."}
      </Text>
      {correction === "composer" && !!suggestion && <Button label="Copy" icon="Copy" kind="ghost" onPress={actions?.copy} />}
    </View>
  );
  if (!suggestion) return null;
  return (
    <View style={s.inset}>
      <Text style={[s.label, { marginBottom: 6 }]}>Steer back</Text>
      <Text style={s.font(s.base - 0.5, s.c.foreground, 1.55)}>{suggestion}</Text>
      <View style={s.actions}>
        <Button label="Put in composer" icon="ArrowDown" onPress={actions?.put} />
        <Button label="Copy" icon="Copy" kind="ghost" onPress={actions?.copy} />
      </View>
      <Text style={s.caption}>You edit and send it. Compass never sends a message to the agent.</Text>
    </View>
  );
}

type Props = { data: Reading; edit?: () => void };

function checkTime(checkedAgo?: string) {
  return checkedAgo ? `Checked ${checkedAgo}` : "Check time unavailable";
}

function Answer({ data, edit, result }: Props & { result: Result }) {
  const s = useStyles();
  const { blocked } = data.session;
  const codex = data.provider === "codex";
  const level = result.answer === "stored" && !codex ? result.level : undefined;
  const canCheck = result.answer === "stored" ? !result.retryBlocked : data.session.step?.control === "check-progress";
  const title = result.answer === "absence" ? result.word :
    level ?? (result.departures.length ? `Departs from your goal · ${result.departures.length}` :
      result.evidenceUnavailable ? "Departure evidence unavailable" : "No departure found in what Compass read");
  const since = result.entriesSince === 1 ? " · 1 new entry since" :
    result.entriesSince ? ` · ${result.entriesSince} new entries since` : "";
  return (
    <>
      {blocked && <>
        {blocked.reason && <Text style={s.why}>{blocked.reason}</Text>}
        {!!blocked.next && <Next>{blocked.next}</Next>}
        {!result.estimate && <Text style={s.caption}>Last saved check</Text>}
      </>}
      {result.sourceLine ? <Text style={s.small}>{result.sourceLine}</Text> :
        result.estimate && <Text style={s.label}>{result.estimate}</Text>}
      {title && <Headline title={title} level={level} soFar={result.soFar} />}
      {result.answer === "absence" && result.lean && <Text style={s.why}>{result.lean}</Text>}
      {!!result.why && <Text style={s.why}>{result.why}</Text>}
      {result.answer === "absence" ? (
        result.next && <Next>{typeof result.next !== "string" ? <View style={s.actions}><Button label="Edit goal" onPress={edit} /></View> : result.next}</Next>
      ) : result.departures.length > 0 && <>
        <Evidence departures={result.departures} showTitle={!!level} />
        {!blocked && <Steer data={data} suggestion={result.steer} />}
      </>}
      <Steps data={data} edit={edit} />
      {!result.estimate && <Text style={[s.caption, { marginTop: 10 }]}>
        {checkTime(result.checkedAgo)}{since}
      </Text>}
      {!blocked && !data.steerRefusal && canCheck && <CheckButton data={data} again={!result.estimate} />}
    </>
  );
}

function failure(check: Check) {
  return check.kind === "stopped" || check.kind === "stale" ? check.reason : undefined;
}

function Steps({ data, edit }: Props) {
  const s = useStyles();
  const { step, lines, blocked, check, keep, keepError, goal, unsettled, destinationSetup } = data.session;
  if (blocked) return null;
  // Older boards can suggest a first check without naming a control.
  const suggestsCheck = step?.control === "check-progress" || step?.kind === "check-progress" ||
    (!step?.kind && step?.sentence.startsWith("Check progress"));
  const shown = destinationSetup || (unsettled && suggestsCheck) || (keep && step?.boardReview) ? undefined : step;
  const reason = failure(check);
  const take = cardAdvice(reason);
  // Keep a prerequisite with its follow-up when the refusal repeats it.
  const instruction = shown && take(shown.sentence);
  const refusal = keepError && take(keepError);
  const offer = keep ? take(keep.sentence) : undefined;
  const visibleLines = unsettled || destinationSetup ? [] : (lines ?? []).map(line => ({ ...line, sentence: take(line.sentence) }));
  const fallback = !keep && (unsettled || keepError) && !shown?.boardReview ? reviewAdvice(shown, keepError) : undefined;
  const review = fallback && take(fallback);
  const retry = !destinationSetup && !keep && check.kind === "result" && check.answer === "absence" && check.retryBesideEdit;
  return <>
    {destinationSetup && <>
      <Text style={s.why}>{destinationSetup.reason}</Text>
      <Next>{destinationSetup.next}</Next>
    </>}
    {(unsettled || instruction || keep || refusal || review || step?.control === "goal-editor") && <Next>
      {unsettled && <Text style={s.small}>Settle your message first.
        {!keepError && review && " " + review}
      </Text>}
      {instruction && <Text style={s.small}>{instruction}</Text>}
      {keepError && (refusal || review) && <Text style={s.why}>{[refusal, review].filter(Boolean).join(" ")}</Text>}
      {keep && <>
        {offer && <Text style={s.small}>{offer}</Text>}
        {keep.messages.map(message => <View key={message.fact_id} style={s.rule}>
          <Text style={s.label}>You said</Text>
          <Text style={s.body}>{message.text}</Text>
        </View>)}
      </>}
      {(keep || step?.control === "goal-editor") && (retry ? <CheckButton data={data} edit={edit} /> :
        <View style={s.actions}>
          <Button label="Edit goal" onPress={edit} />
          {/* A mounted Pressable releases to its newest handler. A different
              review must never inherit a gesture already in progress. */}
          {keep && goal.kind === "saved" && <Button key={JSON.stringify([goal.text, keep])}
            label="Keep goal" onPress={data.actions?.keep} />}
        </View>)}
    </Next>}
    {visibleLines.map((line, index) => <View key={index} style={s.rule}>
      <Text style={s.label}>{line.clause}</Text>
      {line.sentence && <Text style={s.small}>{line.sentence}</Text>}
    </View>)}
    <BoardDirection required={!!(destinationSetup?.destination || shown?.destination || review || keepError || visibleLines.some(line => line.destination))}
      advice={[reason, instruction, refusal, offer, review, ...visibleLines.map(line => line.sentence)]} />
  </>;
}

function Body({ data, edit }: Props) {
  const s = useStyles();
  const { check, blocked } = data.session;
  const reason = failure(check);
  const steps = <Steps data={data} edit={edit} />;
  const guidance = blocked && <>
    {blocked.reason && <Text style={s.why}>{blocked.reason}</Text>}
    {!!blocked.next && <Next>{blocked.next}</Next>}
  </>;
  if (blocked && check.kind !== "job" && check.kind !== "result" && check.kind !== "stale") return <>
    {guidance}
    {reason && <Text style={s.why}>{reason}</Text>}
  </>;
  switch (check.kind) {
    case "job":
      return <>
        <View style={[s.row, { marginTop: 12, gap: 10 }]}>
          <ActivityIndicator size="small" color={s.c.foreground} />
          <Text style={[s.body, { flex: 1 }]}>{check.phase}</Text>
        </View>
        <View style={s.actions}><Button label="Cancel" onPress={data.actions?.cancel} /></View>
        {check.notice && <Text style={s.notice}>{check.notice}</Text>}
      </>;
    case "stopped":
      return <>
        <Text style={s.why}>{reason}</Text>
        {steps}
        {check.action === "retry" ?
          (!data.session.step || data.session.step.control === "check-progress") && <CheckButton data={data} /> :
          <View style={s.actions}><Button label={check.action} onPress={data.actions?.refresh} /></View>}
      </>;
    case "unchecked":
      return <>
        <Text style={s.why}>Not checked yet.</Text>
        {steps}
        {(!data.session.step?.kind || data.session.step.kind === "check-progress") && <CheckButton data={data} again={false} />}
      </>;
    case "stale":
      return <>
        {!blocked?.paused && guidance}
        <Text style={s.caption}>Last saved check</Text>
        <Headline title="Out of date" />
        {check.earlierLevel && <Text style={s.why}>{check.earlierLevel}</Text>}
        <Text style={s.why}>{check.stale === "withdrawn" ?
          "This check was withdrawn." : "This check describes earlier work or an earlier goal."}</Text>
        {reason && <Text style={s.why}>{reason}</Text>}
        {!check.earlierLevel && <Text style={s.caption}>{checkTime(check.checkedAgo)}</Text>}
        {!!check.departures?.length && <>
          <Text style={s.caption}>From the earlier check</Text>
          <Evidence departures={check.departures} showTitle />
          {!blocked && <Steer data={data} suggestion={check.steer} />}
        </>}
        {blocked?.paused && guidance}
        {!blocked && steps}
        {!blocked && !data.steerRefusal && <CheckButton data={data} />}
      </>;
    case "result":
      return <Answer data={data} edit={edit} result={check} />;
  }
}

export function CheckCard(props: Props) {
  const s = useStyles();
  const { blocked, keepError, step, check } = props.data.session;
  // Keep the labeled next step when a prior failure repeats the policy advice.
  const policy = check.kind !== "job" ? blocked : undefined;
  // After a failed Keep, the daily wait replaces the board review's retry sentence.
  const wait = policy?.dailyCap && keepError ? policy.next : undefined;
  const take = cardAdvice(policy?.next, wait && "Then check progress again.");
  const guidance = policy && { ...policy, reason: take(policy.reason), next: wait ? "" : policy.next };
  const visible = guidance && (check.kind === "stopped" || check.kind === "stale")
    ? { ...check, reason: take(check.reason ?? "") } : check;
  const data = guidance ? { ...props.data, session: { ...props.data.session, blocked: guidance, check: visible } } : props.data;
  const refusal = blocked && keepError && take(keepError);
  const fallback = blocked && keepError ? reviewAdvice(step, keepError) : undefined;
  const review = fallback && take(fallback);
  const message = (refusal || review) && <Text style={s.why}>{[refusal, review].filter(Boolean).join(" ")}</Text>;
  return (
    <View style={s.card}>
      <Text accessibilityRole="header" style={s.question}>Is it on track?</Text>
      <Body {...props} data={data} />
      {message && (wait ? message : <Next>{message}</Next>)}
      {blocked && <BoardDirection required={!!(keepError || guidance?.destination)}
        advice={[failure(visible), guidance?.reason, guidance?.next, refusal, review]} />}
      {wait && <Next>{wait}</Next>}
    </View>
  );
}
