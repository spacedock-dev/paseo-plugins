export const SPEC: string;
export const GENERATED: string;
export function fileUrl(path: string, options?: { windows?: boolean }): string;
export function generatorArgs(spec: string, out: string, options?: { windows?: boolean }): string[];
export function slashed(path: string): string;
export function relativeTo(root: string, file: string, path?: { relative(from: string, to: string): string }): string;
export function generateSync(spec: string, out: string): void;
export function generate(spec: string, out: string): Promise<void>;
