// Install-test fixture: the server entry throws while it loads.
throw new Error("fixture-throws-on-load: server entry threw on load");

export default function contribute() {
  return () => {};
}
