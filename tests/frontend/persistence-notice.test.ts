import { afterEach, expect, it } from "vitest";
import {
  persistenceWarning,
  flushWorkspacePersistence,
} from "../../src/features/workspace/persistence";
import { useApp } from "../../src/shared/state/store";
afterEach(async () => {
  useApp.setState({ notice: "" });
  await flushWorkspacePersistence("notice-fixture");
});
it("keeps file-opening failures visible when an informational layout warning arrives", () => {
  useApp.setState({ notice: "Could not open missing.mp4: file not found" });
  persistenceWarning(
    "notice-fixture",
    "Restricted project: layout is saved privately.",
  );
  expect(useApp.getState().notice).toContain("missing.mp4");
  persistenceWarning("notice-fixture", null);
  expect(useApp.getState().notice).toContain("missing.mp4");
});
it("still shows and clears its own layout warning when no operation error is active", () => {
  useApp.setState({ notice: "" });
  persistenceWarning("notice-fixture", "Private layout");
  expect(useApp.getState().notice).toBe("Private layout");
  persistenceWarning("notice-fixture", null);
  expect(useApp.getState().notice).toBe("");
});
