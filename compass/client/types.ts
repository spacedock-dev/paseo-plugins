import type { Panel } from "../shared/compass";

// Presentation projection of the single-session and stored-only batch replies.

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
  state?: "Working" | "Quiet · Helper working" | "Quiet" | "Waiting on you" | "Ended";
};
type BoardAdvice = { destination?: "board" };
export type Step = NonNullable<Panel["next_step"]> & BoardAdvice & { boardReview?: boolean };
export type Problem = BoardAdvice & { reason: string; next: string; paused?: boolean; dailyCap?: boolean; setup?: "home-missing" | "no-board"; choice?: "docker" | "second-host" | "not-installed" };
type Revision = { text: string; source: string; time: string };
export type Goal =
  | { kind: "none" | "refused"; bindingWhy?: string }
  | (Revision & { kind: "saved" | "draft"; revision: number; history: Revision[]; historyUnavailable?: boolean; bindingWhy?: string });

export type Departure = {
  rule: string;
  quotes: { who: string; text: string; number: number | string | null; at: string }[];
};
export type Result = {
  kind: "result";
  why: string;
  sourceLine?: string;
  estimate?: "Live estimate" | "Live monitor";
  soFar?: boolean;
  checkedAgo?: string;
  entriesSince?: number;
  revisionRead?: number;
  entriesRead?: readonly number[];
  capacity?: { promptKB: number; maximumKB: number };
} & (
  | { answer: "absence"; lean?: string; retryBesideEdit?: boolean; word: "Can't tell" | "Goal too vague to check" | "Too early to tell"; next?: string | { edit: true } }
  | { answer: "stored"; level?: Level; evidenceUnavailable?: boolean; retryBlocked?: boolean; departures: Departure[]; steer?: string }
);
export type Check =
  | { kind: "unchecked" }
  | { kind: "job"; phase: string; notice?: string }
  | { kind: "stopped"; reason: string; action: "Refresh" | "Reload goal" | "retry" }
  | { kind: "stale"; stale: Stale; checkedAgo?: string; reason?: string; earlierLevel?: string; departures?: Departure[]; steer?: string }
  | Result;

export type Session = {
  sid: string;
  workspace: string;
  agentId?: string;
  resumeId?: string;
  numbered?: number;
  selected?: number;
  checksLeft?: number;
  step?: Step;
  keep?: Panel["keep_goal"];
  keepError?: string;
  lines?: (BoardAdvice & { clause: string; sentence: string })[];
  board: { port: number };
  goal: Goal;
  check: Check;
  route: { cliProvider?: string; destination: string; model: string; disclosure: string };
  reading?: { limit: number; used: number };
  blocked?: Problem;
  destinationSetup?: Problem;
  unsettled?: boolean;
  runningFor: string;
  startToLastActivity?: string;
  files: { count: number | string; additions?: number; deletions?: number };
  activity?: {
    note?: string;
    events: { time: string; tone: "you" | "ok" | "bad" | "quiet"; text: string }[];
  };
};

export type PanelData = Follow & (
  | { problem: Problem }
  | {
      session: Session;
      edit?: { text: string; conflict?: boolean; changed?: boolean; compare?: boolean; pending?: boolean; awaiting?: boolean; error?: string };
      actions?: {
        put?: () => void;
        copy?: () => void;
        togglePrivacy?: () => void;
        edit?: () => void;
        change: (text: string) => void;
        discard: () => void;
        keep?: () => void;
        save?: () => void;
        check?: () => void;
        cancel?: () => void;
        refresh: () => void;
      };
      historyOpen?: boolean;
      technicalOpen?: boolean;
      privacyOpen?: boolean;
      privacyChanged?: boolean;
      checkKey?: string;
      evidenceKey?: string;
      correction?: "composer" | "sent";
      steerRefusal?: "copy" | "composer";
    }
);
export type Reading = Extract<PanelData, { session: Session }>;
