// Authenticated calls to a Review service's API with this computer's device credential: the binding check,
// pairing and publishing. Every call goes through request() (an HTTP redirect is refused, never followed),
// reaches only the origin it names, and keeps its reply private: no reply body is printed or put in an
// error, only a validated error code. The credential is sent as headers and never put in a URL.
import type { DeviceCredential } from "./credential";
import { request } from "./relay";
import { isObject, parseStrict } from "./strict-json";
import { type Method, names, type PathOf, type PathParams, PATHS, type ReplyBody, reviewUrl, type StatusOf } from "../shared/review-paths";

/** A refused, unreadable or unreachable call. Its message never holds a credential or a reply body. */
export class ApiError extends Error {
  constructor(
    message: string,
    /** HTTP status, or null when no answer came (network, timeout, redirect). */
    readonly status: number | null = null,
    /** The reply's error code (`code`, else `error` when it is a short token), when it had one. */
    readonly code: string | null = null,
    /** Seconds from Retry-After, when given. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

export interface ApiReply<Body = unknown> {
  status: number;
  /** The reply's JSON value, checked by parseStrict; null when the body is empty or not strict JSON. */
  body: Body | null;
  retryAfter: number | null;
}

/**
 * The reply of one operation of the service's OpenAPI document, by status: at a status the document lists,
 * the body is one of the shapes it gives there, so checking `status` is what makes that status's fields
 * readable. A status the document does not list has no shape of its own here: at run time it falls where
 * the code puts any status it did not name, and every field is still checked before it is used.
 */
export type Reply<M extends Method, P extends PathOf<M>> = {
  [S in StatusOf<M, P>]: { status: S; body: ReplyBody<M, P, S> | null; retryAfter: number | null };
}[StatusOf<M, P>];

/** The statuses that say a request was taken and stored. */
type Taken = 200 | 201;

/** The body of a reply the service took: the shapes the document gives the operation at 200 and 201. */
export type TakenBody<M extends Method, P extends PathOf<M>> = ReplyBody<M, P, Taken & StatusOf<M, P>>;

/** The replies of `R` that are not a 200 or a 201: a refusal, or an answer the document does not list. */
export type Refused<R extends { status: number }> = Exclude<R, { status: Taken }>;

interface CallInit {
  credential?: DeviceCredential;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
}

/**
 * Calls one operation of the service: `method` and `path` must be in its OpenAPI document, and the reply's
 * fields are typed from it. `at` is the origin; `{ discovered }` is the full address the service's own
 * metadata gave for this operation, used as it is.
 */
export function apiCall<M extends Method, P extends PathOf<M>>(
  at: string | { discovered: string },
  method: M,
  path: P,
  init: CallInit,
  ...params: PathParams<M, P>
): Promise<Reply<M, P>> {
  const url = typeof at === "string" ? reviewUrl(at, method, path, ...params) : at.discovered;
  return send(url, { ...init, method }) as Promise<Reply<M, P>>;
}

export function credentialHeaders(credential: DeviceCredential): Record<string, string> {
  return { "X-Subspace-Device": credential.deviceId, Authorization: `Bearer ${credential.secret}` };
}

function retryAfterOf(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  if (/^\d+$/.test(raw.trim())) return Number(raw.trim());
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** Sends one request and reads its reply privately. A network failure or redirect throws ApiError(status null). */
async function send(url: string, init: CallInit & { method: Method }): Promise<ApiReply> {
  let response: Response;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), init.timeoutMs ?? 10_000);
  try {
    response = await request(url, {
      method: init.method,
      headers: {
        accept: "application/json",
        ...(init.credential ? credentialHeaders(init.credential) : {}),
        // A string body is a form (pairing); bytes carry their own Content-Type (publishing).
        ...(typeof init.body === "string" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...init.headers,
      },
      body: init.body as RequestInit["body"],
      signal: abort.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const redirect = error instanceof Error && /redirect/i.test(error.message);
    throw new ApiError(redirect ? error.message : "Spacedock Review could not be reached.");
  }
  let text = "";
  try {
    text = await response.text();
  } catch {
    throw new ApiError("The reply from Spacedock Review was cut off.", response.status);
  } finally {
    clearTimeout(timer);
  }
  let body: unknown = null;
  try {
    body = text ? parseStrict(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body, retryAfter: retryAfterOf(response) };
}

/** `typeof value === "string"` for a reply field the document types as a string; another type there fails `tsc`. */
export const isText = (value: string | null | undefined): value is string => typeof value === "string";

/** `typeof value === "boolean"` for a reply field the document types as a boolean; another type there fails `tsc`. */
export const isFlag = (value: boolean | null | undefined): value is boolean => typeof value === "boolean";

/** `typeof value === "number"` for a reply field the document types as a number; another type there fails `tsc`. */
export const isCount = (value: number | null | undefined): value is number => typeof value === "number";

/** Whether a reply value is an object (not null, not a list), for a value the document types as an object. */
export const isShape = <T extends object | null | undefined>(value: T): value is T & object => isObject(value);

/** Whether a reply field the document types as a string is one of `allowed`. */
export const oneOf = (value: string | undefined, allowed: readonly string[]): boolean =>
  typeof value === "string" && allowed.includes(value);

/**
 * What the readers below ask of one shape of a refusal: it names `code`, or it names `error`. Each member
 * declares one field only, so neither can be read from a `RefusalShape` before `names` has picked the shapes
 * that have it.
 */
export type RefusalShape = { code: string | undefined } | { error: string | undefined };

/** The shapes of `B` that name `code` or `error` with a type that is not a string. */
type Retyped<B> = B extends unknown
  ? (B extends { code: infer C } ? (C extends string | undefined ? never : B) : never) | (B extends { error: infer E } ? (E extends string | undefined ? never : B) : never)
  : never;

/**
 * A reply a refusal can be read from: one that is not a success, so check `status` first. `R` is the reply
 * as the document types it, with its shapes apart; nothing here replaces them. Every shape must name `code`
 * or `error`, and each as a string where it names it: a shape with neither, or with either retyped, fails
 * `tsc` at the call.
 */
export type RefusalReply<R extends { body: RefusalShape | null }> = R & ([Retyped<NonNullable<R["body"]>>] extends [never] ? unknown : never);

/** The reply's error code: `code`, else `error` when it is a short code-like token. Never free text. */
export function errorCode<R extends { body: RefusalShape | null }>(reply: RefusalReply<R>): string | null {
  // Every shape of the reply is a RefusalShape; `names` picks the ones that have the field before it is read.
  const body: RefusalShape | null = reply.body;
  if (!isShape(body)) return null;
  if (names(body, "code") && isText(body.code) && /^[A-Za-z0-9_.-]{1,64}$/.test(body.code)) return body.code;
  if (names(body, "error") && isText(body.error) && /^[a-z0-9_]{1,64}$/.test(body.error)) return body.error;
  return null;
}

/** The reply's `error` sentence, only when it is a short plain line from a fixed set the caller expects. */
export function errorSentence<R extends { body: RefusalShape | null }>(reply: RefusalReply<R>): string | null {
  const body: RefusalShape | null = reply.body;
  if (!isShape(body) || !names(body, "error") || !isText(body.error)) return null;
  return body.error.length <= 120 ? body.error : null;
}

/**
 * Whether this computer's credential is bound to a person's account at `origin`. Only an exact
 * `{bound: boolean}` from a 200 answers; a refusal, timeout or malformed reply throws (it is not "false").
 */
export async function readBinding(origin: string, credential: DeviceCredential): Promise<boolean> {
  const reply = await apiCall(origin, "GET", PATHS.deviceBinding, { credential });
  if (reply.status === 401 && errorCode(reply) === "device_credential_revoked") {
    throw new ApiError("This computer's device credential was revoked at Spacedock Review.", 401, "device_credential_revoked");
  }
  if (reply.status !== 200) throw new ApiError(`Spacedock Review refused the binding check (${reply.status}).`, reply.status, errorCode(reply));
  if (!isShape(reply.body) || !isFlag(reply.body.bound)) {
    throw new ApiError("Spacedock Review answered the binding check in an unexpected form.", 200);
  }
  return reply.body.bound;
}

/** Form-encodes fields for a pairing request; values stay out of every URL. */
export function form(fields: Record<string, string>): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return body.toString();
}
