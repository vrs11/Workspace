import { createRoot } from "react-dom/client";
import App from "./app/App";
import { applyWorkspaceTheme } from "./shared/theme";
import "./shared/styles/app.css";
if (import.meta.env.VITE_DESKTOP_TEST === "true")
  await import("@wdio/tauri-plugin");
applyWorkspaceTheme("dark");
createRoot(document.getElementById("root")!).render(<App />);
