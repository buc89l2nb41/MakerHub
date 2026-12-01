// MakerHub 데스크톱 셸 (Tauri).
// 하는 일은 셋뿐입니다: 허브 서버(Node)를 뒤에서 켜기, 그 주소로 창 열기, 창을 닫으면 허브 끄기.
// 허브는 표준 입력이 닫히면 도구를 정리하고 스스로 끝나므로, 이 앱이 갑자기 죽어도 허브와 도구가 남지 않습니다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct Hub(Mutex<Option<Child>>);

/// Windows가 주는 `\\?\D:\...` 꼴 경로를 보통 경로로 바꿉니다. Node는 이 꼴의 경로로 스크립트를 실행하지 못합니다.
fn plain_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p
}

/// 허브 파일(server/, web/, presets/ …)이 있는 곳.
/// 개발 중에는 레포 폴더, 설치본에서는 설치 폴더(리소스).
fn hub_root(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        plain_path(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))
    } else {
        plain_path(app.path().resource_dir().expect("리소스 폴더를 찾지 못했습니다"))
    }
}

/// 설정·기록·화면 캐시를 둘 곳. 설치본은 설치 폴더 안 userdata/ (D에 설치하면 C에 쌓이지 않음).
/// 설치 파일이 넣는 파일(server/, config/tools.example.json …)과 섞이지 않게 따로 둡니다.
/// 개발 중에는 None → 허브가 레포의 data/, config/를 그대로 씁니다.
fn data_root() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        return None;
    }
    std::env::current_exe().ok().and_then(|p| p.parent().map(|d| plain_path(d.join("userdata"))))
}

fn log_file(root: &Path, data: Option<&Path>) -> Option<File> {
    let dir = data.map(|d| d.join("data")).unwrap_or_else(|| root.join("data"));
    fs::create_dir_all(&dir).ok()?;
    OpenOptions::new().create(true).append(true).open(dir.join("hub.log")).ok()
}

/// node로 허브를 켜고, "MAKERHUB_READY <주소>" 줄이 나올 때까지 기다립니다.
fn start_hub(root: &Path, data: Option<&Path>) -> Result<(Child, String), String> {
    let script = root.join("server").join("index.mjs");
    if !script.exists() {
        return Err(format!("허브 파일이 없습니다: {}", script.display()));
    }
    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .current_dir(root)
        .env("MAKERHUB_PORT", "0")
        .env("MAKERHUB_PARENT_PIPE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    if let Some(d) = data {
        cmd.env("MAKERHUB_DATA_DIR", d.join("data")).env("MAKERHUB_CONFIG_DIR", d.join("config"));
    }
    match log_file(root, data) {
        Some(f) => {
            cmd.stderr(Stdio::from(f));
        }
        None => {
            cmd.stderr(Stdio::null());
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Node를 실행하지 못했습니다 ({e}). Node 20 이상을 설치하고 PATH에 넣어 주세요."))?;

    // 표준 출력은 끝까지 읽어 줘야 허브가 막히지 않습니다. 준비 줄만 골라 알리고 나머지는 기록 파일에 씁니다.
    let stdout = child.stdout.take().ok_or("허브 출력을 읽지 못했습니다")?;
    let (tx, rx) = mpsc::channel::<String>();
    let mut log = log_file(root, data);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(url) = line.strip_prefix("MAKERHUB_READY ") {
                let _ = tx.send(url.trim().to_string());
            }
            if let Some(f) = log.as_mut() {
                let _ = writeln!(f, "{line}");
            }
        }
    });

    match rx.recv_timeout(Duration::from_secs(30)) {
        Ok(url) => Ok((child, url)),
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            let _ = child.wait();
            Err("허브가 준비되기 전에 끝났습니다. data\\hub.log를 확인해 주세요.".into())
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            let _ = child.kill();
            Err("허브가 30초 안에 준비되지 않았습니다. data\\hub.log를 확인해 주세요.".into())
        }
    }
}

/// 표준 입력을 닫아 허브가 스스로 정리하고 끝나게 합니다. 10초가 지나면 강제로 끕니다.
fn stop_hub(app: &AppHandle) {
    let Some(state) = app.try_state::<Hub>() else { return };
    let Some(mut child) = state.0.lock().ok().and_then(|mut g| g.take()) else { return };
    drop(child.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
}

fn js_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            '<' => out.push_str("\\u003c"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let root = hub_root(&handle);
            let data = data_root();
            app.manage(Hub(Mutex::new(None)));

            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("MakerHub")
                .inner_size(1400.0, 900.0)
                .min_inner_size(900.0, 600.0);
            if let Some(d) = &data {
                // 화면 캐시(WebView2)도 설치 폴더 안에 둡니다.
                builder = builder.data_directory(d.join("webview"));
            }
            let window = builder.build()?;

            // Windows 탐색기에서 끌어다 놓은 파일·폴더: 실제 경로를 화면(web/agent.js의 makerhubDrop)에 넘깁니다.
            // 브라우저 화면만으로는 폴더 경로를 알 수 없어서 데스크톱 앱에서만 이렇게 합니다.
            let drop_target = window.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                    let list: Vec<String> = paths.iter().map(|p| js_string(&p.to_string_lossy())).collect();
                    let _ = drop_target.eval(&format!("window.makerhubDrop && window.makerhubDrop([{}])", list.join(",")));
                }
            });

            std::thread::spawn(move || match start_hub(&root, data.as_deref()) {
                Ok((child, url)) => {
                    if let Ok(mut g) = handle.state::<Hub>().0.lock() {
                        *g = Some(child);
                    }
                    match url.parse() {
                        Ok(u) => {
                            let _ = window.navigate(u);
                        }
                        Err(_) => {
                            let _ = window.eval(&format!("window.showError({})", js_string(&format!("허브 주소가 이상합니다: {url}"))));
                        }
                    }
                }
                Err(msg) => {
                    let _ = window.eval(&format!("window.showError({})", js_string(&msg)));
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("MakerHub를 시작하지 못했습니다")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_hub(app);
            }
        });
}
