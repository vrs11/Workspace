// Native-test-only timing of public editor calls; no production profiling hooks.
export type OpenTiming = { name: string; atMs: number; durationMs: number };
export async function installOpenTiming(path: string) {
  const { monaco } = await import(path);
  const probe = { started: 0, events: [] as OpenTiming[] };
  (window as unknown as { __openTiming: typeof probe }).__openTiming = probe;
  const wrap = (
    target: Record<string, (...args: unknown[]) => unknown>,
    name: string,
  ) => {
    const original = target[name];
    target[name] = function (...args: unknown[]) {
      const started = performance.now();
      try {
        const result = original.apply(this, args);
        if (name === "create")
          for (const method of [
            "setModel",
            "updateOptions",
            "restoreViewState",
            "focus",
            "layout",
            "render",
          ])
            wrap(result as typeof target, method);
        return result;
      } finally {
        probe.events.push({
          name,
          atMs: started - probe.started,
          durationMs: performance.now() - started,
        });
      }
    };
  };
  for (const name of ["createModel", "create", "setTheme"])
    wrap(monaco.editor, name);
}
