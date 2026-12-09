// The Review service's paths and reply shapes, as its OpenAPI document gives them. The types come from
// shared/generated/review-api.d.ts (`npm run gen:api`, from openapi/review-api.json); this file is the only
// one that spells a service path. Each use names the method and the path, and both are checked against the
// generated `paths`: a path or method the document no longer has, a renamed path parameter, or a reply field
// that was renamed or retyped fails `tsc` at the call that uses it. Nothing here adds behaviour: the helpers
// only join strings.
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

type JsonBodyOf<Operation> = Operation extends { responses: infer Responses }
  ? Responses[keyof Responses] extends infer Response
    ? Response extends { content: { "application/json": infer Body } }
      ? Body
      : never
    : never
  : never;

type KeysOf<U> = U extends unknown ? keyof U : never;
type ValueOf<U, K extends PropertyKey> = U extends unknown ? (K extends keyof U ? U[K] : never) : never;
type ArraysOf<U> = Extract<U, readonly unknown[]>;
type ObjectsOf<U> = Exclude<Extract<U, object>, readonly unknown[]>;

/**
 * A reply as it may really arrive: every field the document names for any of the shapes in `U`, each optional,
 * with the type the document gives it. The service's word is not proof, so code still checks each value at run
 * time; the type only makes a field the document does not have, or has with another type, a compile error.
 */
export type Loose<U> =
  | Exclude<U, object>
  | (ArraysOf<U> extends infer A ? (A extends readonly (infer E)[] ? Loose<E>[] : never) : never)
  | ([ObjectsOf<U>] extends [never] ? never : { [K in KeysOf<ObjectsOf<U>>]?: Loose<ValueOf<ObjectsOf<U>, K>> });

/** The JSON body of an operation's replies, any status, as a `Loose` shape. Several paths give the fields of all. */
export type ReplyBody<M extends Method, P extends PathOf<M>> = Loose<P extends unknown ? JsonBodyOf<paths[P & keyof paths][Lowercase<M>]> : never>;

/**
 * A reply's JSON as the shape the document gives the operation. `method` and `path` are checked like any other
 * use. Parsed JSON has no type of its own; here, and in `apiCall`, is where it gets the generated one.
 */
export async function replyJson<M extends Method, P extends PathOf<M>>(response: Response, _method: M, _path: P): Promise<NonNullable<ReplyBody<M, P>>> {
  return (await response.json()) as NonNullable<ReplyBody<M, P>>;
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
