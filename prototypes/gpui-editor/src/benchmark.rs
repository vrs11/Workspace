use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Context as _, Result, ensure};
use futures::{channel::oneshot, future::Either, pin_mut};
use gpui::{App, AsyncWindowContext, Entity, EntityInputHandler, Focusable, Window};
use serde::Serialize;

use crate::{Editor, read_document};

const WARM_UPS: usize = 5;
const FILE_OPENS: usize = 30;
const KEYSTROKES: usize = 60;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FrameTiming {
    first_frame_ms: f64,
    total_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenTiming {
    read_ms: f64,
    install_ms: f64,
    #[serde(flatten)]
    frame: FrameTiming,
}

pub(crate) struct FrameMeasurement {
    started: Instant,
    ready: oneshot::Sender<Result<FrameTiming>>,
}

impl FrameMeasurement {
    fn new(started: Instant) -> (Self, oneshot::Receiver<Result<FrameTiming>>) {
        let (ready, receiver) = oneshot::channel();
        (Self { started, ready }, receiver)
    }

    pub(crate) fn schedule(self, window: &Window) {
        window.on_next_frame(move |window, _| {
            if let Err(error) = require_foreground(window) {
                let _ = self.ready.send(Err(error));
                return;
            }
            let first_frame_ms = milliseconds(self.started.elapsed());
            window.on_next_frame(move |window, _| {
                let timing = require_foreground(window).map(|()| FrameTiming {
                    first_frame_ms,
                    total_ms: milliseconds(self.started.elapsed()),
                });
                let _ = self.ready.send(timing);
            });
        });
    }
}

fn milliseconds(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn require_foreground(window: &Window) -> Result<()> {
    ensure!(
        window.is_window_active(),
        "The GPUI benchmark window lost foreground focus"
    );
    Ok(())
}

fn p95(samples: impl Iterator<Item = f64>) -> f64 {
    let mut sorted: Vec<_> = samples.collect();
    sorted.sort_by(f64::total_cmp);
    sorted[(sorted.len() * 95).div_ceil(100) - 1]
}

async fn warm_up_window(cx: &mut AsyncWindowContext) -> Result<()> {
    // The window manager may finish activating the application after it opens.
    for _ in 0..50 {
        if cx.update(|window, _| window.is_window_active())? {
            return Ok(());
        }
        cx.background_executor()
            .timer(Duration::from_millis(100))
            .await;
    }
    cx.update(|window, _| require_foreground(window))?
}

async fn measure(editor: Entity<Editor>, output: &Path, cx: &mut AsyncWindowContext) -> Result<()> {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("hello.ts");
    // Same fixture as tests/desktop/wdio.conf.ts.
    let original = format!(
        "export const greeting = \"hello\";\n{}",
        "// ordinary cached text line\n".repeat(3000)
    );
    fs::write(&path, &original)?;
    warm_up_window(cx).await?;
    let (viewport, scale) =
        cx.update(|window, _| (window.viewport_size(), window.scale_factor()))?;
    let mut cached_opens = Vec::with_capacity(FILE_OPENS);
    for run in 0..WARM_UPS + FILE_OPENS {
        cx.update(|window, _| require_foreground(window))??;
        let started = Instant::now();
        let (path, text) = read_document(path.clone(), cx).await?;
        let read_ms = milliseconds(started.elapsed());
        ensure!(text == original, "Cached fixture contents changed");
        let (measurement, done) = FrameMeasurement::new(started);
        let install_ms = cx.update(|window, cx| {
            editor.update(cx, |editor, cx| {
                let started = Instant::now();
                editor.after_render = Some(measurement);
                editor.install(&path, text, window, cx);
                milliseconds(started.elapsed())
            })
        })?;
        let frame = done.await??;
        if run >= WARM_UPS {
            cached_opens.push(OpenTiming {
                read_ms,
                install_ms,
                frame,
            });
        }
        if run + 1 < WARM_UPS + FILE_OPENS {
            let (measurement, closed) = FrameMeasurement::new(Instant::now());
            cx.update(|_, cx| {
                editor.update(cx, |editor, cx| {
                    editor.document = None;
                    editor.after_render = Some(measurement);
                    cx.notify();
                });
            })?;
            closed.await??;
        }
    }
    let input = cx.update(|window, cx| {
        let input = editor.read(cx).document.as_ref().unwrap().input.clone();
        input.focus_handle(cx).focus(window);
        input
    })?;
    let mut idle_typing = Vec::with_capacity(KEYSTROKES);
    for run in 0..WARM_UPS + KEYSTROKES {
        let done = cx.update(|window, cx| -> Result<_> {
            require_foreground(window)?;
            let (measurement, done) = FrameMeasurement::new(Instant::now());
            input.update(cx, |input, cx| {
                input.replace_text_in_range(None, "a", window, cx)
            });
            measurement.schedule(window);
            Ok(done)
        })??;
        let sample = done.await??;
        if run >= WARM_UPS {
            idle_typing.push(sample);
        }
    }
    let final_text = cx.update(|_, cx| input.read(cx).value())?;
    ensure!(
        final_text.as_ref() == format!("{}{}", "a".repeat(WARM_UPS + KEYSTROKES), original),
        "Typing did not produce the expected editor contents"
    );

    let report = serde_json::json!({
        "framework": "GPUI 0.2.2 with gpui-component 0.5.1",
        "method": "Foreground GPUI in-process file opens and text input through two display callbacks. Cached opens use a fresh editor and an OS-cached read. The typing test invokes the focused editor's native text input handler with no terminal or search workload.",
        "fileBytes": original.len(),
        "window": {
            "viewportWidth": f32::from(viewport.width),
            "viewportHeight": f32::from(viewport.height),
            "devicePixelRatio": scale,
        },
        "warmUps": WARM_UPS,
        "cachedOpen": cached_opens,
        "idleTyping": idle_typing,
        "summary": {
            "cachedOpenP95Ms": p95(cached_opens.iter().map(|sample| sample.frame.total_ms)),
            "idleTypingP95Ms": p95(idle_typing.iter().map(|sample| sample.total_ms)),
        },
    });
    fs::write(output, serde_json::to_string_pretty(&report)? + "\n")
        .with_context(|| format!("Could not write {}", output.display()))?;
    println!("{}", report["summary"]);
    Ok(())
}

pub(crate) fn start(
    editor: Entity<Editor>,
    output: PathBuf,
    outcome: Arc<Mutex<Option<Result<()>>>>,
    window: &Window,
    cx: &App,
) {
    window
        .spawn(cx, async move |cx| {
            let timeout = cx.background_executor().timer(Duration::from_secs(90));
            let result = {
                let run = measure(editor, &output, cx);
                pin_mut!(run);
                match futures::future::select(run, timeout).await {
                    Either::Left((result, _)) => result,
                    Either::Right(_) => Err(anyhow::anyhow!(
                        "The GPUI window stopped producing benchmark frames"
                    )),
                }
            };
            *outcome.lock().unwrap() = Some(result);
            let _ = cx.update(|_, cx| cx.quit());
        })
        .detach();
}
