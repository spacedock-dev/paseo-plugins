import type { PlatformPath } from "node:path";

export function partsBelow(root: string, file: string, path?: PlatformPath): string[] | null;
export function isServerModule(root: string, file: string, path?: PlatformPath): boolean;
export function serverImports(root: string): string[];
