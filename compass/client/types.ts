// Presentation projection of the single-session and stored-only batch replies.
// The bridge will map wire names, dates and units here when the contract settles.
export type Level = "On track" | "Slightly off course" | "Off course" | "Way off course";
type Stale = "intent" | "work" | "withdrawn";
export type BadgeBatch = {
  harness: string;
  sid: string;
  stored: boolean;
  level?: Level;
  stale?: Stale;
}[];

type Follow = {
  provider: string;
  title: string;
  state: "Working" | "Quiet" | "Waiting on you" | "Ended";
};
type Problem = { reason: string; next: string };
type Revision = { text: string; source: string; time: string };
export type Goal =
  | { kind: "none" | "refused" }
  | (Revision & { kind: "saved" | "draft"; revision: number; history: Revision[]; bindingWhy?: string });

export type Departure = {
  rule: string;
  quotes: { who: string; text: string; number: number; at: string }[];
};
export type Result = {
  kind: "result";
  why: string;
  checkedAgo?: string;
  entriesSince?: number;
  revisionRead?: number;
  entriesRead?: readonly number[];
  capacity?: { promptKB: number; maximumKB: number };
} & (
  | { answer: "absence"; word: "Can't tell" | "Goal too vague to check"; next: string | { edit: true } }
  | { answer: "stored"; level?: Level; departures: Departure[]; steer?: string }
);
export type Check =
  | { kind: "unchecked" }
  | { kind: "job"; phase: string; notice?: string }
  | { kind: "stopped"; reason: string; action: "Refresh" | "Reload goal" | "retry" }
  | { kind: "stale"; stale: Stale }
  | Result;

export type Session = {
  sid: string;
  workspace: string;
  board: { port: number; newestOfTwo?: boolean };
  goal: Goal;
  check: Check;
  route: { destination: string; model: string; disclosure: string };
  reading?: { limit: number; used: number };
  blocked?: Problem;
  liveOn?: boolean;
  runningFor: string;
  files: { count: number; additions?: number; deletions?: number };
  activity?: {
    note?: string;
    events: { time: string; tone: "you" | "ok" | "bad" | "quiet"; text: string }[];
  };
};

export type PanelData = Follow & (
  | { problem: Problem }
  | {
      session: Session;
      edit?: { text: string; conflict?: boolean };
      historyOpen?: boolean;
      technicalOpen?: boolean;
      privacyOpen?: boolean;
      correction?: "composer" | "sent" | "refused";
    }
);
export type Reading = Extract<PanelData, { session: Session }>;
