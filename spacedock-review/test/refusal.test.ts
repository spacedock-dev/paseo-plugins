// A refusal is read from the shape that names the field: `code` from a shape with `code`, `error` from a shape
// with `error`. Each case is one shape the service's document gives a refusal, or a body that is none of them.
import { describe, expect, it } from "vitest";
import { errorCode, errorSentence, type RefusalShape } from "../server/review-api";

const reply = (body: RefusalShape | null) => ({ body });
/** A body as it may really arrive, whatever the document says: the readers check every value. */
const arrived = (value: unknown) => ({ body: value as RefusalShape | null });

describe("errorCode", () => {
  it("reads code from a shape that names only code (a stale revise)", () => {
    expect(errorCode(reply({ code: "STALE_BASE" }))).toBe("STALE_BASE");
  });

  it("reads a code-like error from a shape that names only error", () => {
    expect(errorCode(reply({ error: "invalid_grant" }))).toBe("invalid_grant");
  });

  it("prefers code in a shape that names both", () => {
    expect(errorCode(reply({ code: "device_secret_in_content", error: "the document holds a credential" }))).toBe("device_secret_in_content");
  });

  it("falls back to a code-like error when code is not a code", () => {
    expect(errorCode(reply({ code: "not a code", error: "slow_down" }))).toBe("slow_down");
  });

  it("gives no code for a sentence, an absent field, or a field that is there with no value", () => {
    expect(errorCode(reply({ error: "room is revoked" }))).toBeNull();
    expect(errorCode(reply({ code: undefined }))).toBeNull();
    expect(errorCode(reply({ error: undefined }))).toBeNull();
    expect(errorCode(reply(null))).toBeNull();
  });

  it.each([["false", false], ["a number", 7], ["a string", "STALE_BASE"], ["a list", ["STALE_BASE"]], ["an empty object", {}], ["a code that is a number", { code: 409 }], ["an error that is an object", { error: { code: "x" } }], ["a null code", { code: null }]])(
    "gives no code for a body that is %s",
    (_name, body) => {
      expect(errorCode(arrived(body))).toBeNull();
      expect(errorSentence(arrived(body))).toBeNull();
    },
  );
});

describe("errorSentence", () => {
  it("reads error from a shape that names it", () => {
    expect(errorSentence(reply({ error: "room is revoked" }))).toBe("room is revoked");
    expect(errorSentence(reply({ code: "ROOM_EXPIRED", error: "room is expired" }))).toBe("room is expired");
  });

  it("gives nothing for a shape that names only code, or a sentence that is too long", () => {
    expect(errorSentence(reply({ code: "STALE_BASE" }))).toBeNull();
    expect(errorSentence(reply({ error: "x".repeat(121) }))).toBeNull();
    expect(errorSentence(reply({ error: "x".repeat(120) }))).toBe("x".repeat(120));
    expect(errorSentence(reply(null))).toBeNull();
  });
});
