// Parses a Review API reply the way the service's guides require before any field is used: at most 64 KiB,
// one JSON value, and no object with a duplicate or escaped member name (last-key-wins parsing would let a
// second copy of a field slip past a check of the first). Ordinary escaped string values are data.

export const MAX_REPLY_BYTES = 65_536;

export class StrictJsonError extends Error {}

/** True when no object in `text` repeats a member name or spells one with an escape. */
function membersAreClean(text: string): boolean {
  // Each open object gets a set of its member names; arrays push null.
  const stack: Array<Set<string> | null> = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "{") {
      stack.push(new Set());
      continue;
    }
    if (c === "[") {
      stack.push(null);
      continue;
    }
    if (c === "}" || c === "]") {
      stack.pop();
      continue;
    }
    if (c !== '"') continue;
    let value = "";
    let escaped = false;
    i += 1;
    while (i < text.length) {
      const d = text[i];
      if (d === "\\") {
        escaped = true;
        i += 2;
        continue;
      }
      if (d === '"') break;
      value += d;
      i += 1;
    }
    let j = i + 1;
    while (j < text.length && /[ \t\r\n]/.test(text[j])) j += 1;
    if (text[j] === ":") {
      const members = stack.at(-1);
      if (escaped || !members) return false;
      if (members.has(value)) return false;
      members.add(value);
    }
  }
  return true;
}

/** The reply's one JSON value, or StrictJsonError. Never puts the text in the error. */
export function parseStrict(text: string): unknown {
  if (Buffer.byteLength(text, "utf8") > MAX_REPLY_BYTES) throw new StrictJsonError("The reply is too large.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new StrictJsonError("The reply is not JSON.");
  }
  if (!membersAreClean(text)) throw new StrictJsonError("The reply repeats or escapes a field name.");
  return value;
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
