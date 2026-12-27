import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openNativeFileOffer } from "../../src/features/workspace/nativeFileOpen";
import { call } from "../../src/shared/ipc/client";
import { loadDocument } from "../../src/features/editor/models";
import { useApp } from "../../src/shared/state/store";
vi.mock("../../src/shared/ipc/client", () => ({ call: vi.fn() }));
vi.mock("../../src/features/editor/models", () => ({ loadDocument: vi.fn() }));
const project = { id: "A", name: "A", root: "/A", trusted: false };
const request = { scope: "A", offer: "native-offer" };
const entry = (id: string) => ({ id, name: id, path: id, kind: "file" });
beforeEach(() => {
  vi.resetAllMocks();
  useApp.setState({ project, tabs: [], docs: {}, active: null, notice: "" });
});
afterEach(() => useApp.setState({ project: null, notice: "" }));
it("opens all files in OS batch order and leaves project/window ownership intact", async () => {
  vi.mocked(call).mockResolvedValue({
    type: "fileDrop",
    entries: [entry("one.mp4"), entry("two.mp4"), entry("report.md")],
    errors: [],
  });
  const restore = vi.fn();
  await openNativeFileOffer(request, restore);
  expect(call).toHaveBeenCalledWith(
    { type: "openDroppedFiles", scope: "A", offer: "native-offer" },
    "fileDrop",
  );
  expect(vi.mocked(loadDocument).mock.calls.map(([id]) => id)).toEqual([
    "one.mp4",
    "two.mp4",
    "report.md",
  ]);
  expect(restore).not.toHaveBeenCalled();
  expect(useApp.getState().project).toEqual(project);
});
it("resumes the native-created project in an empty welcome window before loading its files", async () => {
  useApp.setState({ project: null });
  vi.mocked(call)
    .mockResolvedValueOnce({
      type: "bootstrap",
      project,
      settings: {} as never,
      startup_issue: null,
    })
    .mockResolvedValueOnce({
      type: "fileDrop",
      entries: [entry("report.md")],
      errors: [],
    });
  const restore = vi.fn(async () => {
    useApp.setState({ project });
  });
  await openNativeFileOffer(request, restore);
  expect(restore).toHaveBeenCalledWith("/A");
  expect(loadDocument).toHaveBeenCalledWith("report.md");
});
it("rejects a stale offer instead of opening it in a different project", async () => {
  useApp.setState({ project: { ...project, id: "B" } });
  await expect(openNativeFileOffer(request, vi.fn())).rejects.toThrow(
    "another workspace",
  );
  expect(call).not.toHaveBeenCalled();
  expect(loadDocument).not.toHaveBeenCalled();
});
it("continues opening valid files after one failure and names the failed file", async () => {
  vi.mocked(call).mockResolvedValue({
    type: "fileDrop",
    entries: [entry("one.mp4"), entry("two.mp4"), entry("report.md")],
    errors: ["missing.mp4: File no longer exists"],
  });
  vi.mocked(loadDocument)
    .mockRejectedValueOnce(new Error("Unsupported video"))
    .mockResolvedValue(undefined);
  await openNativeFileOffer(request, vi.fn());
  expect(loadDocument).toHaveBeenCalledTimes(3);
  expect(useApp.getState().notice).toContain("one.mp4");
  expect(useApp.getState().notice).toContain("missing.mp4");
});
it("stops a batch when the user changes projects during an asynchronous open", async () => {
  vi.mocked(call).mockResolvedValue({
    type: "fileDrop",
    entries: [entry("one.mp4"), entry("report.md")],
    errors: [],
  });
  vi.mocked(loadDocument).mockImplementation(async () => {
    useApp.setState({ project: { ...project, id: "B" } });
  });
  await openNativeFileOffer(request, vi.fn());
  expect(loadDocument).toHaveBeenCalledTimes(1);
});
