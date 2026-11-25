import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DocumentPreview from "../../src/features/editor/DocumentPreview";
import { useApp } from "../../src/shared/state/store";
import { createPreviewRenderer } from "../../src/features/editor/previewRenderer";
const fake = vi.hoisted(() => ({
  workers: [] as {
    onmessage: ((event: { data: object }) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  }[],
  model: {
    getValueLength: vi.fn(),
    getValue: vi.fn(),
    getVersionId: vi.fn(),
    onDidChangeContent: vi.fn(),
  },
  models: new Map(),
  call: vi.fn(),
  rpc: vi.fn(),
  change: () => {},
  dispose: vi.fn(),
  load: vi.fn(),
}));
vi.mock("../../src/features/editor/preview.worker?worker", () => ({
  default: class {
    onmessage = null;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      fake.workers.push(this);
    }
  },
}));
vi.mock("../../src/features/editor/models", () => ({
  models: fake.models,
  loadDocument: fake.load,
}));
vi.mock("../../src/shared/ipc/client", () => ({
  call: fake.call,
  rpc: fake.rpc,
  errorText: (error: Error) => error.message,
}));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: () => "workspace-media://localhost/",
}));
beforeEach(() => {
  vi.clearAllMocks();
  fake.workers.length = 0;
  fake.models.set("e", { model: fake.model });
  fake.model.getValueLength.mockReturnValue(10);
  fake.model.getValue.mockReturnValue("# unsaved");
  fake.model.getVersionId.mockReturnValue(1);
  fake.model.onDidChangeContent.mockImplementation((fn: () => void) => {
    fake.change = fn;
    return { dispose: fake.dispose };
  });
  fake.rpc.mockResolvedValue({ type: "ok" });
  useApp.setState({
    project: { id: "p", name: "fixture", root: "/fixture", trusted: false },
  });
});
afterEach(() => {
  cleanup();
  fake.models.clear();
  useApp.setState({ project: null });
});
function respond(version: number, html: string) {
  act(() => fake.workers.at(-1)!.onmessage?.({ data: { version, html } }));
}
it("round-trips applied versions for incremental updates and resynchronizes after stale worker output", async () => {
  const engine = createPreviewRenderer();
  const view = render(<DocumentPreview entry="e" format="markdown" />);
  const reply = () => engine(fake.workers[0].postMessage.mock.lastCall![0]);
  act(() => fake.workers[0].onmessage?.({ data: reply() }));
  const root = view.container.querySelector(
    ".document-preview-content",
  )!.shadowRoot!;
  const heading = root.querySelector("h1");
  act(() => {
    fake.model.getVersionId.mockReturnValue(2);
    fake.model.getValue.mockReturnValue("# unsaved\n\nSecond");
    fake.change();
  });
  await waitFor(() =>
    expect(fake.workers[0].postMessage).toHaveBeenCalledTimes(2),
  );
  expect(fake.workers[0].postMessage.mock.lastCall![0].baseVersion).toBe(1);
  const stale = reply();
  act(() => {
    fake.model.getVersionId.mockReturnValue(3);
    fake.model.getValue.mockReturnValue("# unsaved\n\nCurrent");
    fake.change();
    fake.workers[0].onmessage?.({ data: stale });
  });
  expect(root.textContent).not.toContain("Second");
  await waitFor(() =>
    expect(fake.workers[0].postMessage).toHaveBeenCalledTimes(3),
  );
  expect(fake.workers[0].postMessage.mock.lastCall![0].baseVersion).toBe(1);
  const fresh = reply();
  expect(fresh.patch?.baseVersion).toBeNull();
  act(() => fake.workers[0].onmessage?.({ data: fresh }));
  expect(root.textContent).toContain("Current");
  expect(root.querySelector("h1")).not.toBe(heading); // complete resynchronization
  const currentHeading = root.querySelector("h1");
  act(() => {
    fake.model.getVersionId.mockReturnValue(4);
    fake.model.getValue.mockReturnValue("# unsaved\n\nLatest");
    fake.change();
  });
  await waitFor(() =>
    expect(fake.workers[0].postMessage).toHaveBeenCalledTimes(4),
  );
  act(() => fake.workers[0].onmessage?.({ data: reply() }));
  expect(root.querySelector("h1")).toBe(currentHeading);
  expect(root.textContent).toContain("Latest");
});
it("renders current unsaved text through a lazy worker and rejects obsolete versions", async () => {
  const view = render(<DocumentPreview entry="e" format="markdown" />);
  expect(fake.workers[0].postMessage).toHaveBeenCalledWith({
    version: 1,
    baseVersion: null,
    text: "# unsaved",
    format: "markdown",
  });
  const host = view.container.querySelector(".document-preview-content")!;
  respond(1, "<h1>Unsaved</h1>");
  expect(host.shadowRoot?.textContent).toContain("Unsaved");
  act(() => {
    fake.model.getVersionId.mockReturnValue(2);
    fake.change();
  });
  respond(1, "<h1>STALE</h1>");
  expect(host.shadowRoot?.textContent).not.toContain("STALE");
  await waitFor(() =>
    expect(fake.workers[0].postMessage).toHaveBeenCalledTimes(2),
  );
  respond(2, "<h1>Current</h1>");
  expect(host.shadowRoot?.textContent).toContain("Current");
  expect(fake.rpc).not.toHaveBeenCalled();
  view.unmount();
  expect(fake.workers[0].terminate).toHaveBeenCalledOnce();
  expect(fake.dispose).toHaveBeenCalledOnce();
});
it("resolves local images with native leases, never loads remote resources and releases late replies", async () => {
  let resolve: (value: object) => void = () => {};
  fake.call.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<DocumentPreview entry="e" format="markdown" />);
  respond(
    1,
    '<img src="https://example.invalid/private"><img src="images/local.png">',
  );
  expect(fake.call).toHaveBeenCalledWith(
    {
      type: "previewImage",
      scope: "p",
      document: "e",
      href: "images/local.png",
    },
    "media",
  );
  const host = view.container.querySelector(".document-preview-content")!;
  expect(host.shadowRoot?.querySelector("[src]")).toBeNull();
  expect(host.shadowRoot?.textContent).toContain(
    "Remote images are not loaded",
  );
  view.unmount();
  await act(async () => resolve({ media: { token: "late-image" } }));
  expect(fake.rpc).toHaveBeenCalledWith({
    type: "closeMedia",
    scope: "p",
    token: "late-image",
  });
});
it("routes explicit links through scoped native resolution and retains parse errors without saving", async () => {
  fake.call.mockResolvedValue({ entries: [{ id: "linked" }] });
  const view = render(<DocumentPreview entry="e" format="html" />);
  respond(1, '<a href="sibling.md">Open sibling</a>');
  await act(async () =>
    view.container
      .querySelector(".document-preview-content")!
      .shadowRoot!.querySelector("a")!
      .click(),
  );
  expect(fake.call).toHaveBeenCalledWith(
    { type: "previewLink", scope: "p", document: "e", href: "sibling.md" },
    "entries",
  );
  expect(fake.load).toHaveBeenCalledWith("linked");
  act(() =>
    fake.workers[0].onmessage?.({
      data: { version: 1, error: "Unclosed quoted field" },
    }),
  );
  expect(screen.getByRole("status")).toHaveTextContent("Unclosed quoted field");
  expect(fake.rpc).not.toHaveBeenCalled();
});

it("keeps resolved local images and their leases across edits and releases removed sources", async () => {
  fake.call.mockResolvedValue({ media: { token: "image" } });
  const view = render(<DocumentPreview entry="e" format="markdown" />);
  respond(1, '<p>Before</p><img src="photo.png">');
  const root = view.container.querySelector(
    ".document-preview-content",
  )!.shadowRoot!;
  await waitFor(() =>
    expect(root.querySelector("img")?.getAttribute("src")).toContain("/image"),
  );
  const image = root.querySelector("img");
  act(() => {
    fake.model.getVersionId.mockReturnValue(2);
    fake.change();
  });
  await waitFor(() =>
    expect(fake.workers[0].postMessage).toHaveBeenCalledTimes(2),
  );
  respond(2, '<p>After</p><img src="photo.png">');
  await act(async () => {});
  expect(root.querySelector("img")).toBe(image);
  expect(fake.call).toHaveBeenCalledOnce();
  expect(fake.rpc).not.toHaveBeenCalled();
  act(() => {
    fake.model.getVersionId.mockReturnValue(3);
    fake.change();
  });
  await waitFor(() =>
    expect(fake.workers[0].postMessage).toHaveBeenCalledTimes(3),
  );
  respond(3, "<p>Image removed</p>");
  expect(fake.rpc).toHaveBeenCalledWith({
    type: "closeMedia",
    scope: "p",
    token: "image",
  });
});

it("refreshes cached images after a workspace disk refresh", async () => {
  fake.call
    .mockResolvedValueOnce({ media: { token: "before" } })
    .mockResolvedValueOnce({ media: { token: "after" } });
  const view = render(<DocumentPreview entry="e" format="markdown" />);
  respond(1, '<img src="photo.png">');
  const root = view.container.querySelector(
    ".document-preview-content",
  )!.shadowRoot!;
  await waitFor(() =>
    expect(root.querySelector("img")?.getAttribute("src")).toContain("/before"),
  );
  act(() => window.dispatchEvent(new Event("workspace-refresh")));
  await waitFor(() =>
    expect(root.querySelector("img")?.getAttribute("src")).toContain("/after"),
  );
  expect(fake.call).toHaveBeenCalledTimes(2);
  expect(fake.rpc).toHaveBeenCalledWith({
    type: "closeMedia",
    scope: "p",
    token: "before",
  });
});

it("releases an obsolete image reply without evicting the replacement request", async () => {
  let oldReply!: (value: object) => void, newReply!: (value: object) => void;
  fake.call
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          oldReply = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          newReply = resolve;
        }),
    );
  const view = render(<DocumentPreview entry="e" format="markdown" />);
  respond(1, '<img src="photo.png">');
  act(() => window.dispatchEvent(new Event("workspace-refresh")));
  await act(async () => oldReply({ media: { token: "obsolete" } }));
  expect(fake.rpc).toHaveBeenCalledWith({
    type: "closeMedia",
    scope: "p",
    token: "obsolete",
  });
  await act(async () => newReply({ media: { token: "current" } }));
  const image = view.container
    .querySelector(".document-preview-content")!
    .shadowRoot!.querySelector("img");
  expect(image?.getAttribute("src")).toContain("/current");
  expect(fake.call).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(fake.rpc).toHaveBeenCalledWith({
    type: "closeMedia",
    scope: "p",
    token: "current",
  });
});
