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
#[cfg(target_os = "windows")]
const DETACHED_PROCESS: u32 = 0x0000_0008;
#[cfg(target_os = "windows")]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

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

#[cfg(target_os = "windows")]
fn bridge_token() -> std::io::Result<String> {
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(algorithm: *mut std::ffi::c_void, buffer: *mut u8, len: u32, flags: u32) -> i32;
    }
    let mut bytes = [0u8; 32];
    let status = unsafe { BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), bytes.len() as u32, 2) };
    if status != 0 {
        return Err(std::io::Error::new(std::io::ErrorKind::Other, "secure random generation failed"));
    }
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
#[cfg(not(target_os = "windows"))]
fn bridge_token() -> std::io::Result<String> {
    use std::io::Read;
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
fn build_runtime_envs(install_root: &Path, data_dir: &Path, port: u16) -> Vec<(&'static str, String)> {
    let mut envs = vec![
        ("PORT", port.to_string()),
        ("CS_DESKTOP_LOCAL_ONLY", "1".to_string()),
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
    cmd.env_remove("MP_BRIDGE_TOKEN");
    for (k, v) in envs {
        cmd.env(k, v);
    }
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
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


// Dedicated synthetic preview entry. It never reaches normal server or bridge
// startup, never uses PATH/CONTENTSTUDIO_APP_DIR, and clears ambient credentials.
fn run_cli_operation_preview(args: &[String]) -> i32 {
    let mut port:Option<u16>=None;
    let mut background=false;
    let mut selected_import=false;
    let mut i=0;
    while i<args.len() {
        match args[i].as_str() {
            "--port" if port.is_none() => {
                i+=1; port=args.get(i).and_then(|v|v.parse().ok());
                if port.is_none(){return 2;}
            },
            "--background" if !background => background=true,
            "--selected-import" if !selected_import => selected_import=true,
            _=>return 2,
        }
        i+=1;
    }
    let port=match port {Some(v) if v>=1024&&v!=8787&&!is_port_open(v)=>v,_=>return 2};
    #[cfg(not(windows))] {let _=(port,background,selected_import);return 2;}
    #[cfg(windows)] {
        let exe=match env::current_exe(){Ok(p)=>p,Err(_)=>return 2};
        let root=match exe.parent(){Some(p)=>p,None=>return 2};
        if exe.file_name().and_then(|x|x.to_str()).map(|x|!x.eq_ignore_ascii_case("ContentStudio.exe")).unwrap_or(true){return 2;}
        let app=root.join("app");let node=root.join("runtime").join("node.exe");
        let entry=app.join("scripts").join("cli-operation-preview-server.mjs");
        if !entry.is_file()||!node.is_file(){return 2;}
        let direct=|p:&Path| -> bool {
            std::fs::symlink_metadata(p).map(|m|!m.file_type().is_symlink()).unwrap_or(false)
             && std::fs::canonicalize(p).ok().zip(std::fs::canonicalize(p.parent().unwrap_or(p)).ok())
                .map(|(real,parent)|real.parent()==Some(parent.as_path())&&real.file_name()==p.file_name()).unwrap_or(false)
        };
        if !direct(&app)||!direct(&node)||!direct(&entry)||!direct(&exe){return 2;}
        let data=match env::var("DATA_DIR").ok().map(PathBuf::from) {
            Some(p) if p.is_absolute()&&p.file_name().and_then(|x|x.to_str()).map(|x|x.starts_with("cs-operation-preview-")).unwrap_or(false)
                && p.file_name().and_then(|x|x.to_str()).map(|x|x.starts_with("cs-operation-preview-import-")==selected_import).unwrap_or(false)
                && direct(&p)&&std::fs::read_dir(&p).map(|mut x|x.next().is_none()).unwrap_or(false)=>p,
            _=>return 2,
        };
        let mut cmd=Command::new(&node);
        cmd.arg(&entry).current_dir(&app).env_clear()
            .env("SystemRoot",env::var("SystemRoot").unwrap_or_else(|_|r"C:\Windows".into()))
            .env("WINDIR",env::var("WINDIR").unwrap_or_else(|_|r"C:\Windows".into()))
            .env("DATA_DIR",&data).env("PORT",port.to_string())
            .env("CS_DESKTOP_LOCAL_ONLY","1").env("CS_CLI_OPERATION_PREVIEW","1")
            .env("CS_CLI_OPERATION_HELPER",&exe).env("CS_CLI_OPERATION_SELECTED_IMPORT",if selected_import{"1"}else{"0"})
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW|DETACHED_PROCESS|CREATE_NEW_PROCESS_GROUP);
        let mut child=match cmd.spawn(){Ok(p)=>p,Err(_)=>return 2};
        let deadline=Instant::now()+Duration::from_secs(12);
        while Instant::now()<deadline&&!is_port_open(port){
            if child.try_wait().ok().flatten().is_some(){return 2;}
            thread::sleep(Duration::from_millis(100));
        }
        if !is_port_open(port){let _=child.kill();let _=child.wait();return 2;}
        if !background {
            if find_app_browser().is_none(){let _=child.kill();let _=child.wait();return 2;}
            let url=format!("http://127.0.0.1:{port}/cli-operation-preview.html");
            if open_desktop_window(&url,&data).is_none(){let _=child.kill();let _=child.wait();return 2;}
        }
        0
    }
}

mod enrollment_confirmation;
mod external_mcp_confirmation;
mod external_mcp_host;
mod operation_confirmation;
#[cfg(windows)]
mod operation_os_fixture;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.get(1).map(String::as_str)==Some("--confirm-external-mcp-preview"){std::process::exit(external_mcp_confirmation::run(&args[2..]));}
    if args.get(1).map(String::as_str)==Some("--external-mcp-host-preview"){std::process::exit(external_mcp_host::run(&args[2..]));}
    // Fixed synthetic OS helper modes, before any workbench runtime resolution.
    if matches!(args.get(1).map(String::as_str),Some("--run-cli-os-operation-fixture")|Some("--cli-os-operation-fixture-child")){
        #[cfg(windows)] {std::process::exit(operation_os_fixture::run(&args[2..],args[1]=="--cli-os-operation-fixture-child"));}
        #[cfg(not(windows))] {std::process::exit(2);}
    }
    if args.get(1).map(String::as_str)==Some("--inspect-cli-os-output-fixture"){
        #[cfg(windows)] {std::process::exit(operation_os_fixture::inspect_output(&args[2..]));}
        #[cfg(not(windows))] {std::process::exit(2);}
    }
    if args.get(1).map(String::as_str)==Some("--recover-cli-os-quarantine-fixture"){
        #[cfg(windows)] {std::process::exit(operation_os_fixture::recover(&args[2..]));}
        #[cfg(not(windows))] {std::process::exit(2);}
    }
    if args.get(1).map(String::as_str)==Some("--cleanup-cli-os-quarantine-fixture"){
        #[cfg(windows)] {std::process::exit(operation_os_fixture::cleanup(&args[2..]));}
        #[cfg(not(windows))] {std::process::exit(2);}
    }
    if matches!(args.get(1).map(String::as_str),Some("--confirm-cli-os-export-preview")|Some("--export-cli-os-operation-fixture")){
        #[cfg(windows)] {std::process::exit(operation_os_fixture::exchange(&args[2..],args[1]=="--confirm-cli-os-export-preview"));}
        #[cfg(not(windows))] {std::process::exit(2);}
    }
    if matches!(args.get(1).map(String::as_str),Some("--inspect-cli-os-import-fixture")|Some("--confirm-cli-os-import-preview")|Some("--run-cli-os-import-fixture")){
        #[cfg(windows)] {std::process::exit(operation_os_fixture::import_selection(&args[2..],&args[1]));}
        #[cfg(not(windows))] {std::process::exit(2);}
    }
    if args.get(1).map(String::as_str) == Some("--cli-operation-preview") {
        std::process::exit(run_cli_operation_preview(&args[2..]));
    }
    // Dedicated mode never starts the workbench, bridge, CLI, or a browser.
    if args.get(1).map(String::as_str) == Some("--confirm-cli-operation-preview") {
        std::process::exit(operation_confirmation::run(&args[2..]));
    }
    if args.get(1).map(String::as_str) == Some("--confirm-cli-enrollment") {
        std::process::exit(enrollment_confirmation::run(&args[2..]));
    }
    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("ContentStudio Desktop Launcher v{}", env!("CARGO_PKG_VERSION"));
        return;
    }

    let enrollment_preview = args.iter().any(|a| a == "--cli-enrollment-preview");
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

    let background_only = args.iter().any(|a| a == "--background");
    let install_root = app_dir.parent().unwrap_or(&app_dir).to_path_buf();
    if enrollment_preview {
        // Preview is deliberately isolated from the installed workbench. No bridge,
        // account or native task will be started; an existing listener is not reused.
        let explicit_port = args.windows(2).find(|w| w[0] == "--port").and_then(|w| w[1].parse::<u16>().ok());
        let valid_data = env::var("DATA_DIR").ok().map(PathBuf::from).filter(|p| {
            p.is_absolute() && p.file_name().and_then(|x| x.to_str()).map(|x| x.starts_with("cs-enrollment-preview-")).unwrap_or(false)
              && std::fs::symlink_metadata(p).map(|m| m.is_dir() && !m.file_type().is_symlink()).unwrap_or(false)
              && std::fs::canonicalize(p).ok().zip(std::fs::canonicalize(p.parent().unwrap_or(p)).ok()).map(|(real, parent)| real.parent() == Some(parent.as_path()) && real.file_name() == p.file_name()).unwrap_or(false)
              && std::fs::read_dir(p).map(|mut x| x.next().is_none()).unwrap_or(false)
        });
        if explicit_port != Some(port) || port == 0 || port == 8787 || is_port_open(port) || valid_data.is_none() {
            std::process::exit(2);
        }
    }
    let data_dir = resolve_data_dir(&install_root, &app_dir);
    let node_bin = locate_node(&install_root);
    let mut shared_envs = build_runtime_envs(&install_root, &data_dir, port);
    // Never inherit a preview flag/helper from an ambient launcher environment.
    shared_envs.push(("CS_CLI_ENROLLMENT_PREVIEW", if enrollment_preview { "1" } else { "0" }.to_string()));
    let helper = if enrollment_preview { env::current_exe().ok().and_then(|p| p.into_os_string().into_string().ok()).unwrap_or_default() } else { String::new() };
    shared_envs.push(("CS_CLI_ENROLLMENT_HELPER", helper));
    let bridge_port = env::var("MP_BRIDGE_PORT").ok().and_then(|v| v.parse::<u16>().ok()).filter(|p| *p != 0).unwrap_or(19826);
    shared_envs.push(("MP_BRIDGE_PORT", bridge_port.to_string()));
    shared_envs.push(("MP_BRIDGE_URL", format!("http://127.0.0.1:{bridge_port}")));
    // Only pair a new server with a newly spawned bridge. Never contact or stop
    // an unrelated process occupying the bridge port, nor restart a live daemon.
    if !is_port_open(port) {
        if !enrollment_preview && bridge_port != port && !is_port_open(bridge_port) && app_dir.join("scripts").join("mp-bridge.mjs").is_file() {
            let daemon_entry = install_root.join("runtime").join("opencli").join("dist").join("src").join("daemon.js");
            if !is_port_open(19825) && daemon_entry.is_file() {
                let daemon_path = daemon_entry.to_string_lossy().to_string();
                let _ = spawn_hidden(&node_bin, &[&daemon_path], &install_root, &shared_envs);
            }
            if let Ok(token) = bridge_token() {
                shared_envs.push(("MP_BRIDGE_TOKEN", token));
                if spawn_hidden(&node_bin, &["scripts/mp-bridge.mjs"], &app_dir, &shared_envs).is_none() {
                    shared_envs.pop();
                }
            }
        }
        let _ = spawn_hidden(&node_bin, &["server.js"], &app_dir, &shared_envs);
        let deadline = Instant::now() + Duration::from_secs(12);
        while Instant::now() < deadline && !is_port_open(port) {
            thread::sleep(Duration::from_millis(150));
        }
    }
    // 3) Launch clean native desktop app window unless --background was requested.
    // Note: Chromium/Edge single-instance handoff may exit the launcher PID immediately while the
    // window remains open, so we intentionally keep server.js & mp-bridge.mjs alive in background
    // for instant re-opening and uninterrupted local API / browser-bridge availability.
    if !background_only {
        let location=if enrollment_preview { "/cli-enrollment-preview.html" } else { "/#/chat" };
        let url = format!("http://127.0.0.1:{port}{location}");
        let _ = open_desktop_window(&url, &data_dir);
    }
}
