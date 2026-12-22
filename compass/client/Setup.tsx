import { useState } from "react";
import { Text, View } from "react-native";
import { cardAdvice } from "./problems";
import type { Problem } from "./types";
import { BoardDirection, Button, Next, useStyles } from "./ui";

const alternatives = [
  {
    id: "not-installed", label: "Compass isn't installed",
    reason: "Compass isn't installed.",
    next: "Follow the setup guide at github.com/spacedock-dev/compass to start the board.",
  },
  {
    id: "docker", label: "Paseo runs in Docker",
    reason: "The Compass plugin can't reach the board from Docker.",
    next: "Run Paseo's daemon outside Docker on the computer running Compass.",
  },
  {
    id: "second-host", label: "Compass runs elsewhere",
    reason: "Paseo and Compass are on different computers.",
    next: "Run Compass on the computer running Paseo's daemon.",
  },
];

type Alternative = typeof alternatives[number];

// A missing folder or silent board cannot tell us where the daemon runs.
// Let the reader identify their setup without probing the host.
export function Setup({ problem }: { problem: Problem }) {
  const s = useStyles();
  const [selected, select] = useState<Alternative | undefined>(() => alternatives.find(option => option.id === problem.choice));
  const advice = selected ?? problem;
  const take = cardAdvice();
  const reason = take(advice.reason);
  const next = take(advice.next);
  return <>
    <View style={s.card}>
      <Text style={s.question}>{reason}</Text>
      {next && <Next>{next}</Next>}
      {!selected && <BoardDirection required={!!problem.destination} advice={[reason, next]} />}
      {!selected && problem.setup === "home-missing" &&
        <Text style={s.caption}>Compass home defaults to COMPASS_HOME or ~/.compass on the daemon machine.</Text>}
      {!selected && problem.setup === "no-board" &&
        <Text style={s.caption}>With the Compass skill installed, ask your agent to "open Compass".</Text>}
    </View>
    {problem.setup && <View style={{ gap: 10 }}>
      <Text style={s.small}>Compass checks your agent's work against your goal. Compass and your sessions must be on the computer running Paseo's daemon.</Text>
      <Text style={s.label}>Which setup applies?</Text>
      {alternatives.map(option => (
        <Button key={option.label} label={option.label} selected={selected === option}
          icon={selected === option ? "Check" : undefined}
          onPress={() => select(selected === option ? undefined : option)} />
      ))}
    </View>}
  </>;
}
