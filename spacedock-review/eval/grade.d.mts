// Types for grade.mjs, for the unit tests.
export type TimelineItem = { type?: string; name?: string; status?: string; text?: string; [key: string]: unknown };
export type EvalCase = { expect: "show" | "none" | string; prompt: string; consentReply?: string; followUps?: string[] };
export type EvalRun = { entries: unknown[]; errors?: string[]; agentStatus?: string | null };
export type Grade = { pass: boolean; problems: string[]; calls: string[]; reply: string };
export const TOOL: string;
export const TOOL_NAMES: Set<string>;
export function isToolCall(item: TimelineItem | null | undefined): boolean;
export function isShowCall(item: TimelineItem | null | undefined): boolean;
export function turns(entries: unknown[]): Array<{ prompt: string | null; items: TimelineItem[] }>;
export function handoffProblems(reply: string): string[];
export function consentProblems(reply: string): string[];
export function promptsOf(testCase: EvalCase): string[];
export function grade(testCase: EvalCase, run: EvalRun): Grade;
