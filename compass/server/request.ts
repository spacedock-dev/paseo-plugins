export async function request(url: string, init?: RequestInit): Promise<Response> {
  const target = new URL(url);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") {
    throw new Error("Compass only accepts HTTP requests to 127.0.0.1.");
  }

  // eslint-disable-next-line no-restricted-globals -- The only network call in the plugin.
  const response = await fetch(target.href, { ...init, redirect: "manual" });
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("Compass refused an HTTP redirect.");
  }
  return response;
}
