import { createPreviewRenderer } from "./previewRenderer";
import type { PreviewRequest } from "./previewProtocol";
const render = createPreviewRenderer();
self.onmessage = (event: MessageEvent<PreviewRequest>) => {
  const { version } = event.data;
  try {
    self.postMessage(render(event.data));
  } catch (error) {
    self.postMessage({
      version,
      error:
        error instanceof Error
          ? error.message
          : "Could not render this document.",
    });
  }
};
