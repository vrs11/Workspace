import { create } from "zustand";
import { call } from "../../shared/ipc/client";
import { useApp } from "../../shared/state/store";

type Option = "regex" | "ignored";
// Pending choices survive picker unmounts and stay visible while serialized
// native writes/broadcasts finish. Only the two booleans are persisted natively.
const usePending = create<Partial<Record<Option, boolean>>>(() => ({}));
const latest: Record<Option, number> = { regex: 0, ignored: 0 };
let saving: Promise<unknown> = Promise.resolve();

export function useQuickOpenPreferences() {
  const regex = useApp((state) => state.settings?.quickOpenRegex ?? false);
  const ignored = useApp((state) => state.settings?.quickOpenIgnored ?? false);
  const pending = usePending();
  return {
    regex: pending.regex ?? regex,
    ignored: pending.ignored ?? ignored,
  };
}

export function setQuickOpenPreference(option: Option, value: boolean) {
  const ticket = ++latest[option];
  usePending.setState({ [option]: value });
  const operation = saving
    .catch(() => {})
    .then(async () => {
      try {
        const result = await call(
          {
            type: "quickOpenOptions",
            regex: option === "regex" ? value : null,
            ignored: option === "ignored" ? value : null,
          },
          "bootstrap",
        );
        useApp.getState().set({ settings: result.settings });
      } finally {
        if (latest[option] === ticket)
          usePending.setState({ [option]: undefined });
      }
    });
  saving = operation;
  return operation;
}
