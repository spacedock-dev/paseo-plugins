// The Review service's paths and reply shapes, as its OpenAPI document gives them. The types come from
// shared/generated/review-api.d.ts (`npm run gen:api`, from openapi/review-api.json); this file is the only
// one that spells a service path. Each use names the method and the path, and both are checked against the
// generated `paths`: a path or method the document no longer has, a renamed path parameter, or a reply field
// that was renamed or retyped fails `tsc` at the call that uses it. Nothing here adds behaviour: the helpers
// only join strings, and `names` only reads the field it is asked about.
import type { paths } from "./generated/review-api";

/** The service paths the plugin uses. Spelled once, here. */
export const PATHS = {
  pairingMetadata: "/.well-known/oauth-authorization-server",
  pairIntent: "/api/pair/intent",
  pairIntentStatus: "/api/pair/intent/status",
  pairDeviceAuthorization: "/api/pair/device_authorization",
  pairToken: "/api/pair/token",
  pairCancel: "/api/pair/cancel",
  deviceBinding: "/api/device/binding",
  briefing: "/api/briefing",
  roomBriefing: "/api/room/{roomId}/briefing",
  briefingAcceptance: "/api/briefing/{b}/acceptance",
  briefings: "/api/briefings",
  briefingResults: "/api/briefing/{b}/results",
  briefingResultJson: "/api/briefing/{b}/result/{r}/result.json",
  /** A share address. Its URL is the link a person gives; the plugin never builds one. */
  room: "/r/{s}",
} as const;

/** What comes before the share id in a share address's path. */
export const SHARE_PREFIX = PATHS.room.slice(0, PATHS.room.indexOf("{"));

export type Method = "GET" | "POST";

type OperationAt<M extends Method, P extends keyof paths> = paths[P][Lowercase<M>];

/** The paths the document serves with method `M`. */
export type PathOf<M extends Method> = {
  [P in keyof paths]: OperationAt<M, P> extends { responses: unknown } ? P : never;
}[keyof paths];

type ParametersOf<M extends Method, P extends PathOf<M>> =
  OperationAt<M, P> extends { parameters: { path?: infer Params } } ? Params : never;

/** The path parameters of an operation, as the document names them; none when its path has no `{…}`. */
export type PathParams<M extends Method, P extends PathOf<M>> = [ParametersOf<M, P>] extends [Record<string, string>]
  ? [params: ParametersOf<M, P>]
  : [];

type ResponsesOf<M extends Method, P extends PathOf<M>> = OperationAt<M, P> extends { responses: infer Responses } ? Responses : never;

/** The statuses the document lists for an operation. */
export type StatusOf<M extends Method, P extends PathOf<M>> = P extends unknown ? Extract<keyof ResponsesOf<M, P>, number> : never;

/** The statuses of `StatusOf` that say the request was taken: 2xx. */
export type OkStatusOf<M extends Method, P extends PathOf<M>> =
  StatusOf<M, P> extends infer S ? (S extends number ? (`${S}` extends `2${string}` ? S : never) : never) : never;

type JsonAt<Responses, S> = S extends keyof Responses ? (Responses[S] extends { content: { "application/json": infer Body } } ? Body : never) : never;

type KeysOf<U> = U extends unknown ? keyof U : never;

/**
 * A reply as it may really arrive, one shape for each shape the document gives: its fields, each with the
 * type the document gives it or undefined. The service's word is not proof, so code still checks each value
 * at run time. The shapes stay apart: a field can be read only when every shape still in play names it, so a
 * shape that loses a field fails `tsc` at the read even when another shape of the same operation keeps it.
 * `names` picks the shapes that have a field; a reply's `status` picks the shapes of that status.
 *
 * Every key is required (`K: T | undefined`, never `K?: T`). With optional keys, a shape that lost a field
 * would still be assignable to the one that kept it, and TypeScript may then drop either from a union.
 */
export type Shape<U> = U extends readonly (infer E)[] ? Shape<E>[] : U extends object ? { [K in keyof U]-?: Shape<U[K]> | undefined } : U;

/**
 * The JSON body of an operation's replies at the statuses `S` (all the document lists, when not given), as
 * one `Shape` for each shape the document gives there.
 */
export type ReplyBody<M extends Method, P extends PathOf<M>, S extends StatusOf<M, P> = StatusOf<M, P>> = Shape<
  P extends unknown ? JsonAt<ResponsesOf<M, P & PathOf<M>>, S> : never
>;

/** The shapes of `U` that name the field `K`, with the field there. */
export type Naming<U, K extends PropertyKey> = U extends unknown ? (K extends keyof U ? U & { [F in K]-?: Exclude<U[F], undefined> } : never) : never;

/**
 * Whether a reply value has the field `key`, which at least one of its shapes must name: another key fails
 * `tsc`. When it has, the value is one of the shapes that name the field, and only their fields can be read.
 * At run time this is the field read itself: `value[key] !== undefined`. It does not check that the value is
 * an object: a value that may be anything else (`false`, a number) is checked for that before it gets here.
 */
export function names<U extends object, K extends KeysOf<U>>(value: U, key: K): value is Naming<U, K>;
export function names(value: Readonly<Partial<Record<PropertyKey, JsonValue>>>, key: PropertyKey): boolean {
  return value[key] !== undefined;
}

/** What a JSON reply can hold. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * A 2xx reply's JSON as the shapes the document gives the operation for its 2xx statuses; call it only for a
 * reply that is `ok`. `method` and `path` are checked like any other use. Parsed JSON has no type of its own;
 * here, and in `apiCall`, is where it gets the generated one.
 */
export async function replyJson<M extends Method, P extends PathOf<M>>(
  response: Response,
  _method: M,
  _path: P,
): Promise<NonNullable<ReplyBody<M, P, OkStatusOf<M, P>>>> {
  return (await response.json()) as NonNullable<ReplyBody<M, P, OkStatusOf<M, P>>>;
}

/**
 * The path of an operation with its parameters filled in. A value goes in exactly as given: the service takes a
 * Briefing id with its colon and refuses a percent-encoded one, so encoding is the caller's choice.
 */
export function reviewPath<M extends Method, P extends PathOf<M>>(_method: M, path: P, ...params: PathParams<M, P>): string {
  const values: Record<string, string> = params[0] ?? {};
  return path.replace(/\{([^}]+)\}/g, (_whole, name: string) => values[name]);
}

/** The address of an operation at `origin`. */
export function reviewUrl<M extends Method, P extends PathOf<M>>(origin: string, method: M, path: P, ...params: PathParams<M, P>): string {
  return `${origin}${reviewPath(method, path, ...params)}`;
}
