# Workspace GPUI editor prototype

This standalone Rust app opens UTF-8 files in a GPUI editor with line numbers, syntax highlighting for common languages, and scratch edits held in memory. Its manifest and lockfile are independent of Workspace's production build.

Build and launch from the repository root on macOS with Xcode selected.

```sh
source scripts/env.sh
cargo build --locked --release --manifest-path prototypes/gpui-editor/Cargo.toml
prototypes/gpui-editor/target/release/workspace-gpui-editor README.md
```

Omit the file argument to start with the native **Open File** chooser available in the window. The prototype compiles its Metal shaders at launch.

## Performance comparison

Run each benchmark sequentially on the same active desktop after the builds finish. Leave each benchmark window in the foreground until it exits.

```sh
source scripts/env.sh
mkdir -p artifacts/performance/gpui
pnpm desktop:build:perf
```

```sh
AW_PERF_COMPARE_IDLE_TYPING=1 \
AW_PERF_REPORT=artifacts/performance/gpui/tauri-open-and-idle.json \
  pnpm test:desktop:open
```

```sh
prototypes/gpui-editor/target/release/workspace-gpui-editor \
  --benchmark artifacts/performance/gpui/gpui-open-and-idle.json
```

```sh
AW_PERF_REPORT=artifacts/performance/gpui/tauri-under-load.json \
  pnpm test:desktop:typing
```

Both editor runs open the same 87,033-byte TypeScript fixture 30 times after five warm-ups. They measure 60 idle single-character insertions after five warm-ups and verify the resulting buffer. Each uses two frame callbacks in the foreground as a proxy for paint. The callbacks are supplied by WebKit in Workspace and by GPUI's native window in the prototype. The comparison covers input after the event reaches the app and omits physical keyboard and screen presentation latency.

Workspace opens the fixture through its real explorer and Rust backend. The prototype opens a scratch buffer from an OS-cached filesystem read. Terminal and search load are measured separately in the full Workspace build. The Tauri run writes its samples even if its existing latency budget is exceeded.
