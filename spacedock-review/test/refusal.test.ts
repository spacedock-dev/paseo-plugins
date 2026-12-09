// A refusal is read from the shape that names the field: `code` from a shape with `code`, `error` from a shape
// with `error`. Each case is one shape the service's document gives a refusal, or a body that is none of them.
import { describe, expect, it } from "vitest";
import { errorCode, errorSentence, isShape, type RefusalShape, type Reply } from "../server/review-api";
import { names, PATHS } from "../shared/review-paths";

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

// The readers take the reply as the service's document types it, with its shapes apart. These cases are
// checked by `tsc` (npm run typecheck): a line under `@ts-expect-error` must fail to compile, and fails the
// typecheck when it does not.
describe("the types of a refusal", () => {
  type Revise = Reply<"POST", typeof PATHS.roomBriefing>;
  type Stale = Extract<Revise, { status: 409 }>;
  const stale: Stale = {
    status: 409,
    body: { code: "STALE_BASE", baseBriefingId: "briefing:a", latest: { roomId: "room_a", briefingId: "briefing:b", version: 2, shareUrl: "https://review.example/x" } },
    retryAfter: null,
  };
  const plain: Stale = { status: 409, body: { error: "room is busy" }, retryAfter: null };

  it("reads no field of the generated 409 union before a guard has picked the shape", () => {
    const body = stale.body;
    if (!isShape(body)) throw new Error("no body");
    // @ts-expect-error `code` is named by one shape of the 409 reply only.
    expect(body.code).toBe("STALE_BASE");
    // @ts-expect-error `error` is named by the other shape only.
    expect(body.error).toBeUndefined();
    // @ts-expect-error `latest` is named by one shape only.
    expect(body.latest).toBeDefined();
  });

  it("names(body, 'code') picks the generated stale-base shape: its literal code, and latest", () => {
    const body = stale.body;
    if (!isShape(body) || !names(body, "code")) throw new Error("no code");
    const code: "STALE_BASE" = body.code;
    const version: number | undefined = body.latest?.version;
    expect([code, version]).toEqual(["STALE_BASE", 2]);
    // @ts-expect-error the shape that names `code` does not name `error`.
    expect(body.error).toBeUndefined();
  });

  it("names(body, 'error') picks the other shape", () => {
    const body = plain.body;
    if (!isShape(body) || !names(body, "error")) throw new Error("no error");
    const sentence: string = body.error;
    expect(sentence).toBe("room is busy");
    // @ts-expect-error the shape that names `error` does not name `code`.
    expect(body.code).toBeUndefined();
  });

  it("the readers take the generated reply, and read each shape by the field it names", () => {
    expect(errorCode(stale)).toBe("STALE_BASE");
    expect(errorSentence(stale)).toBeNull();
    expect(errorCode(plain)).toBeNull();
    expect(errorSentence(plain)).toBe("room is busy");
  });

  it("inside the readers, neither field can be read before a guard", () => {
    const read = (shape: RefusalShape) => {
      // @ts-expect-error a RefusalShape names `code` or `error`; which one is not known yet.
      expect(shape.code).toBe("STALE_BASE");
      // @ts-expect-error likewise.
      expect(shape.error).toBeUndefined();
      expect(names(shape, "code") ? shape.code : undefined).toBe("STALE_BASE");
    };
    read({ code: "STALE_BASE" });
  });

  it("a reply that is not a refusal, or has a field retyped, is refused by the readers", () => {
    const taken: Extract<Revise, { status: 200 }> = { status: 200, body: null, retryAfter: null };
    // @ts-expect-error the 200 shape names neither `code` nor `error`.
    expect(errorCode(taken)).toBeNull();
    // @ts-expect-error likewise for the whole reply, before `status` is checked.
    expect(errorSentence(taken as Revise)).toBeNull();
    const retyped = { body: { code: 409, error: "room is busy" } };
    // @ts-expect-error `code` is a number in a shape that also names `error`.
    expect(errorCode(retyped)).toBeNull();
    // @ts-expect-error likewise.
    expect(errorSentence(retyped)).toBe("room is busy");
  });
});
