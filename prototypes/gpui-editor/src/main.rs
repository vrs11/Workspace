mod benchmark;

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::{Arc, Mutex},
};

use anyhow::{Context as _, Result, bail};
use gpui::{
    App, AppContext, Application, AsyncWindowContext, Bounds, Context, Entity, FocusHandle,
    Focusable, KeyBinding, PathPromptOptions, Render, SharedString, Window, WindowBounds,
    WindowOptions, actions, div, prelude::*, px, size,
};
use gpui_component::{
    ActiveTheme, Disableable, Root,
    button::Button,
    input::{Input, InputState},
};

actions!(editor, [OpenFile]);

struct Document {
    name: SharedString,
    input: Entity<InputState>,
}

struct Editor {
    focus: FocusHandle,
    document: Option<Document>,
    busy: bool,
    error: Option<String>,
    after_render: Option<benchmark::FrameMeasurement>,
}

async fn read_document(path: PathBuf, cx: &AsyncWindowContext) -> Result<(PathBuf, String)> {
    cx.background_executor()
        .spawn(async move {
            let text = fs::read_to_string(&path)
                .with_context(|| format!("Could not open {} as UTF-8 text", path.display()))?;
            Ok((path, text))
        })
        .await
}

fn language(path: &Path) -> &'static str {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some("ts") => "typescript",
        Some("tsx") => "tsx",
        Some("js" | "jsx" | "mjs" | "cjs") => "javascript",
        Some("rs") => "rust",
        Some("py") => "python",
        Some("json") => "json",
        _ => "plain",
    }
}

impl Editor {
    fn install(&mut self, path: &Path, text: String, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .code_editor(language(path))
                .soft_wrap(false)
                .default_value(text)
        });
        input.focus_handle(cx).focus(window);
        self.document = Some(Document {
            name: path
                .file_name()
                .unwrap_or(path.as_os_str())
                .to_string_lossy()
                .into_owned()
                .into(),
            input,
        });
        cx.notify();
    }

    fn open_path(&mut self, path: PathBuf, window: &Window, cx: &mut Context<Self>) {
        self.busy = true;
        self.error = None;
        cx.notify();
        cx.spawn_in(window, async move |editor, cx| {
            let loaded = read_document(path, cx).await;
            let _ = cx.update(|window, cx| {
                editor.update(cx, |editor, cx| {
                    editor.busy = false;
                    match loaded {
                        Ok((path, text)) => editor.install(&path, text, window, cx),
                        Err(error) => editor.error = Some(error.to_string()),
                    }
                    cx.notify();
                })
            });
        })
        .detach();
    }

    fn choose_file(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.busy = true;
        cx.notify();
        let result = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: None,
        });
        cx.spawn_in(window, async move |editor, cx| {
            let choice = result
                .await
                .context("The file picker closed unexpectedly")
                .and_then(|r| r);
            let _ = cx.update(|window, cx| {
                editor.update(cx, |editor, cx| {
                    editor.busy = false;
                    match choice {
                        Ok(Some(paths)) => {
                            if let Some(path) = paths.into_iter().next() {
                                editor.open_path(path, window, cx);
                            }
                        }
                        Ok(None) => {}
                        Err(error) => editor.error = Some(error.to_string()),
                    }
                    cx.notify();
                })
            });
        })
        .detach();
    }
}

impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(measurement) = self.after_render.take() {
            measurement.schedule(window);
        }
        let theme = cx.theme();
        let header = div()
            .flex()
            .items_center()
            .gap_3()
            .px_3()
            .py_2()
            .border_b_1()
            .border_color(theme.border)
            .bg(theme.secondary)
            .child(
                Button::new("open-file")
                    .outline()
                    .label("Open File…")
                    .disabled(self.busy)
                    .on_click(cx.listener(|editor, _, window, cx| editor.choose_file(window, cx))),
            )
            .when_some(self.document.as_ref(), |header, document| {
                header.child(document.name.clone())
            });
        let body = match &self.document {
            Some(document) => div()
                .size_full()
                .child(Input::new(&document.input).h_full().appearance(false)),
            None => div()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .text_color(theme.muted_foreground)
                .child(if self.busy {
                    "Opening file…"
                } else {
                    "Open a UTF-8 text file to edit."
                }),
        };
        div()
            .track_focus(&self.focus)
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.background)
            .text_color(theme.foreground)
            .on_action(
                cx.listener(|editor, _: &OpenFile, window, cx| editor.choose_file(window, cx)),
            )
            .child(header)
            .when_some(self.error.clone(), |view, error| {
                view.child(div().px_3().py_2().text_color(theme.danger).child(error))
            })
            .child(div().flex_1().min_h_0().overflow_hidden().child(body))
            .child(
                div()
                    .px_3()
                    .py_1()
                    .border_t_1()
                    .border_color(theme.border)
                    .text_sm()
                    .text_color(theme.muted_foreground)
                    .child("Scratch edits stay in this window."),
            )
    }
}

#[derive(Default)]
struct Options {
    file: Option<PathBuf>,
    report: Option<PathBuf>,
}

impl Options {
    fn parse() -> Result<Self> {
        let args: Vec<_> = env::args_os().skip(1).collect();
        match args.as_slice() {
            [] => Ok(Self::default()),
            [file] if file != "--benchmark" => Ok(Self {
                file: Some(file.into()),
                report: None,
            }),
            [flag, report] if flag == "--benchmark" => Ok(Self {
                file: None,
                report: Some(report.into()),
            }),
            _ => bail!("Usage: workspace-gpui-editor [file | --benchmark REPORT.json]"),
        }
    }
}

fn run(options: Options) -> Result<()> {
    // The same application is used for interactive editing and timed runs.
    let outcome = Arc::new(Mutex::new(None));
    let app_outcome = outcome.clone();
    let expects_report = options.report.is_some();
    Application::new().run(move |cx: &mut App| {
        gpui_component::init(cx);
        let open_key = if cfg!(target_os = "macos") {
            "cmd-o"
        } else {
            "ctrl-o"
        };
        cx.bind_keys([KeyBinding::new(open_key, OpenFile, None)]);
        cx.on_window_closed(|cx| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        let mut window_size = size(px(1400.), px(900.));
        if let Some(display) = cx.primary_display() {
            window_size.width = window_size.width.min(display.bounds().size.width);
        }
        let bounds = Bounds::centered(None, window_size, cx);
        let result = cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                ..WindowOptions::default()
            },
            |window, cx| {
                window.set_window_title("Workspace GPUI Editor");
                let editor = cx.new(|cx| {
                    let focus = cx.focus_handle();
                    focus.focus(window);
                    Editor {
                        focus,
                        document: None,
                        busy: false,
                        error: None,
                        after_render: None,
                    }
                });
                if let Some(path) = options.file {
                    editor.update(cx, |editor, cx| editor.open_path(path, window, cx));
                }
                if let Some(report) = options.report {
                    benchmark::start(editor.clone(), report, app_outcome.clone(), window, cx);
                }
                cx.new(|cx| Root::new(editor, window, cx))
            },
        );
        match result {
            Ok(window) => {
                cx.activate(true);
                let _ = window.update(cx, |_, window, _| window.activate_window());
            }
            Err(error) => {
                *app_outcome.lock().unwrap() = Some(Err(error));
                cx.quit();
            }
        }
    });
    let result = outcome.lock().unwrap().take();
    result.unwrap_or_else(|| {
        if expects_report {
            bail!("The benchmark window closed before the report was written");
        }
        Ok(())
    })
}

fn main() -> ExitCode {
    match Options::parse().and_then(run) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}
