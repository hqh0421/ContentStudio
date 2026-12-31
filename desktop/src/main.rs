#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use std::env;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn locate_app_dir() -> Option<PathBuf> {
    if let Ok(explicit) = env::var("CONTENTSTUDIO_APP_DIR") {
        let p = PathBuf::from(explicit);
        if p.join("server.js").is_file() {
            return Some(p);
        }
    }
    let exe = env::current_exe().ok()?;
    let mut cur = exe.parent().map(Path::to_path_buf)?;
    for _ in 0..5 {
        let cand = cur.join("app");
        if cand.join("server.js").is_file() {
            return Some(cand);
        }
        if cur.join("server.js").is_file() {
            return Some(cur);
        }
        match cur.parent() {
            Some(p) => cur = p.to_path_buf(),
            None => break,
        }
    }
    None
}

fn locate_node(install_root: &Path) -> PathBuf {
    let portable = install_root.join("runtime").join("node.exe");
    if portable.is_file() {
        return portable;
    }
    PathBuf::from("node")
}

fn locate_python(install_root: &Path) -> Option<PathBuf> {
    let portable = install_root.join("runtime").join("python").join("python.exe");
    if portable.is_file() {
        return Some(portable);
    }
    None
}

fn build_runtime_envs(install_root: &Path, data_dir: &Path, port: u16) -> Vec<(&'static str, String)> {
    let mut envs = vec![
        ("PORT", port.to_string()),
        ("DATA_DIR", data_dir.to_string_lossy().to_string()),
    ];
    if let Some(py) = locate_python(install_root) {
        envs.push(("QIANZHI_PYTHON", py.to_string_lossy().to_string()));
        envs.push(("MP_PYTHON", py.to_string_lossy().to_string()));
    }
    let mut path_parts: Vec<String> = Vec::new();
    let rt_dir = install_root.join("runtime");
    let oc_bin = rt_dir.join("opencli-bin");
    let py_dir = rt_dir.join("python");
    if oc_bin.is_dir() {
        path_parts.push(oc_bin.to_string_lossy().to_string());
    }
    if rt_dir.is_dir() {
        path_parts.push(rt_dir.to_string_lossy().to_string());
    }
    if py_dir.is_dir() {
        path_parts.push(py_dir.to_string_lossy().to_string());
    }
    if let Ok(cur_path) = env::var("PATH") {
        path_parts.push(cur_path);
    }
    if !path_parts.is_empty() {
        envs.push(("PATH", path_parts.join(";")));
    }
    envs
}

fn resolve_data_dir(install_root: &Path, app_dir: &Path) -> PathBuf {
    if let Ok(explicit) = env::var("DATA_DIR") {
        if !explicit.trim().is_empty() {
            return PathBuf::from(explicit);
        }
    }
    // Installed mode (has bundled runtime/node.exe): persist user DB/settings outside install dir
    // so future Setup.exe upgrades cleanly overwrite program files without touching user data!
    if install_root.join("runtime").join("node.exe").is_file() {
        if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
            let p = PathBuf::from(local_app_data).join("ContentStudio").join("data");
            let _ = std::fs::create_dir_all(&p);
            return p;
        }
    }
    app_dir.join("data")
}

fn is_port_open(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(250),
    )
    .is_ok()
}

fn spawn_hidden(bin: &Path, args: &[&str], cwd: &Path, envs: &[(&str, String)]) -> Option<Child> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (k, v) in envs {
        cmd.env(k, v);
    }
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn().ok()
}

fn find_app_browser() -> Option<PathBuf> {
    let candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    for c in candidates {
        let p = PathBuf::from(c);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn open_desktop_window(url: &str, data_dir: &Path) -> Option<Child> {
    if let Some(browser) = find_app_browser() {
        let profile = data_dir.join("desktop-webview");
        let _ = std::fs::create_dir_all(&profile);
        let mut cmd = Command::new(&browser);
        cmd.args([
            &format!("--app={url}"),
            "--window-size=1440,920",
            &format!("--user-data-dir={}", profile.to_string_lossy()),
            "--no-first-run",
            "--no-default-browser-check",
        ]);
        if let Ok(child) = cmd.spawn() {
            return Some(child);
        }
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    None
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("ContentStudio Desktop Launcher v{}", env!("CARGO_PKG_VERSION"));
        return;
    }

    let port: u16 = args
        .windows(2)
        .find(|w| w[0] == "--port")
        .and_then(|w| w[1].parse().ok())
        .or_else(|| env::var("PORT").ok().and_then(|v| v.parse().ok()))
        .unwrap_or(8787);

    let app_dir = match locate_app_dir() {
        Some(d) => d,
        None => {
            eprintln!("ContentStudio error: cannot locate app/server.js next to ContentStudio.exe");
            std::process::exit(1);
        }
    };

    let install_root = app_dir.parent().unwrap_or(&app_dir).to_path_buf();
    let data_dir = resolve_data_dir(&install_root, &app_dir);
    let node_bin = locate_node(&install_root);
    let shared_envs = build_runtime_envs(&install_root, &data_dir, port);
    let mut server_child: Option<Child> = None;
    let mut bridge_child: Option<Child> = None;

    // 1) Quietly start host opencli bridge if not already listening on 19826
    if !is_port_open(19826) && app_dir.join("scripts").join("mp-bridge.mjs").is_file() {
        bridge_child = spawn_hidden(&node_bin, &["scripts/mp-bridge.mjs"], &app_dir, &shared_envs);
    }

    // 2) Quietly start ContentStudio server if not already listening on target port
    let spawned_server = !is_port_open(port);
    if spawned_server {
        server_child = spawn_hidden(&node_bin, &["server.js"], &app_dir, &shared_envs);
        let deadline = Instant::now() + Duration::from_secs(12);
        while Instant::now() < deadline && !is_port_open(port) {
            thread::sleep(Duration::from_millis(150));
        }
    }

    // 3) Launch clean native desktop app window (zero browser address bar)
    let url = format!("http://127.0.0.1:{port}/#/chat");
    if let Some(mut win) = open_desktop_window(&url, &data_dir) {
        let _ = win.wait();
    }

    // 4) If we own the server process and window closed, shut down cleanly
    if spawned_server {
        if let Some(mut ch) = server_child {
            let _ = ch.kill();
        }
        if let Some(mut br) = bridge_child {
            let _ = br.kill();
        }
    }
}
