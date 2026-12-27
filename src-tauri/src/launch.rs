//! Folder requests from native launches are offers, never automatic mutations.
use std::{collections::VecDeque, path::Path, sync::Mutex};
#[derive(Default)]
pub struct LaunchRequests {
    folders: Mutex<VecDeque<String>>,
    files: Mutex<VecDeque<crate::dto::NativeFileOpen>>,
    notices: Mutex<VecDeque<String>>,
}
pub fn folder_argument(args: &[String], cwd: &Path) -> Option<String> {
    let values = args.get(1..)?;
    let (value, literal) = match values {
        [value] => (value, false),
        [separator, value] if separator == "--" => (value, true),
        _ => return None,
    };
    if value.is_empty()
        || value.len() > 8192
        || value.contains('\0')
        || (!literal && value.starts_with('-'))
    {
        return None;
    }
    let path = Path::new(value);
    if !path.is_absolute() && !cwd.is_absolute() {
        return None;
    }
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    path.to_str()
        .filter(|path| path.len() <= 8192)
        .map(str::to_owned)
}
pub fn path_arguments(args: &[String], cwd: &Path) -> Vec<std::path::PathBuf> {
    let Some(values) = args.get(1..) else {
        return Vec::new();
    };
    let (values, literal) = if values.first().is_some_and(|s| s == "--") {
        (&values[1..], true)
    } else {
        (values, false)
    };
    if values.is_empty()
        || values.len() > 100
        || !cwd.is_absolute()
        || values.iter().any(|v| {
            v.is_empty() || v.len() > 8192 || v.contains('\0') || (!literal && v.starts_with('-'))
        })
    {
        return Vec::new();
    }
    values
        .iter()
        .map(|v| {
            let p = Path::new(v);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                cwd.join(p)
            }
        })
        .collect()
}
impl LaunchRequests {
    pub fn push_file_notice(&self, message: String) {
        if let Ok(mut notices) = self.notices.lock() {
            while notices.len() >= 16 {
                notices.pop_front();
            }
            notices.push_back(message);
        }
    }
    pub fn take_file_notice(&self) -> Option<String> {
        self.notices.lock().ok()?.pop_front()
    }

    pub fn push_files(&self, request: crate::dto::NativeFileOpen) {
        if let Ok(mut queue) = self.files.lock() {
            if queue.len() >= 8 {
                queue.pop_front();
            }
            queue.push_back(request);
        }
    }
    pub fn take_files(&self) -> Option<crate::dto::NativeFileOpen> {
        self.files.lock().ok()?.pop_front()
    }

    pub fn push(&self, path: String) {
        if let Ok(mut queue) = self.folders.lock() {
            if queue.back() == Some(&path) {
                return;
            }
            if queue.len() == 8 {
                queue.pop_front();
            }
            queue.push_back(path);
        }
    }
    pub fn take(&self) -> Option<String> {
        self.folders.lock().ok()?.pop_front()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn multi_file_cli_arguments_are_literal_bounded_and_keep_batch_order() {
        let root = std::env::current_dir().unwrap();
        let args = vec![
            "app".into(),
            "one video.mp4".into(),
            "two 🌍.mp4".into(),
            "REPORT.md".into(),
        ];
        assert_eq!(
            path_arguments(&args, &root),
            vec![
                root.join("one video.mp4"),
                root.join("two 🌍.mp4"),
                root.join("REPORT.md")
            ]
        );
        assert_eq!(
            path_arguments(&["app".into(), "--".into(), "-literal.md".into()], &root),
            vec![root.join("-literal.md")]
        );
        for args in [
            vec!["app".into(), "--flag".into()],
            vec!["app".into(), "bad\0path".into()],
            vec!["app".into(), "".into()],
            vec!["file".into(); 102],
        ] {
            assert!(path_arguments(&args, &root).is_empty());
        }
        let requests = LaunchRequests::default();
        requests.push_files(crate::dto::NativeFileOpen {
            scope: "A".into(),
            offer: "one".into(),
        });
        requests.push_files(crate::dto::NativeFileOpen {
            scope: "A".into(),
            offer: "two".into(),
        });
        assert_eq!(requests.take_files().unwrap().offer, "one");
        assert_eq!(requests.take_files().unwrap().offer, "two");
        assert!(requests.take_files().is_none());
    }
    #[test]
    fn folder_launch_is_literal_bounded_and_relative_to_the_callers_directory() {
        let root = std::env::current_dir().unwrap();
        let args = |values: &[&str]| values.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            folder_argument(&args(&["app", "space 🌍"]), &root),
            Some(root.join("space 🌍").to_str().unwrap().into())
        );
        assert_eq!(
            folder_argument(&args(&["app", "--", "-folder"]), &root),
            Some(root.join("-folder").to_str().unwrap().into())
        );
        for values in [
            vec!["app"],
            vec!["app", "--flag"],
            vec!["app", "one", "two"],
            vec!["app", ""],
            vec!["app", "bad\0path"],
        ] {
            assert!(folder_argument(&args(&values), &root).is_none());
        }
        assert!(folder_argument(&vec!["app".into(), "x".repeat(8193)], &root).is_none());
    }
    #[test]
    fn launch_offers_are_consumed_once_and_never_replayed() {
        let requests = LaunchRequests::default();
        requests.push("one".into());
        requests.push("one".into());
        assert_eq!(requests.take().as_deref(), Some("one"));
        assert!(requests.take().is_none());
        for n in 0..100 {
            requests.push(n.to_string());
        }
        assert_eq!(requests.take().as_deref(), Some("92"));
        for _ in 0..7 {
            assert!(requests.take().is_some());
        }
        assert!(requests.take().is_none());
    }
}
