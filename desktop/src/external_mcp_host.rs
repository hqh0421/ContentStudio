//! Isolated external MCP synthetic host: private inherited pipes, no real app.
use std::{env,path::{Path,PathBuf},process::{Command,Stdio}};
fn valid_scope(args:&[String])->bool {
 if args.len()!=8||args[0]!="--data-root"||args[2]!="--platforms"||args[4]!="--ttl-ms"||args[6]!="--max-calls"{return false}
 let p=Path::new(&args[1]);
 #[cfg(windows)] {let b=args[1].as_bytes();if !b.first().map(|x|x.is_ascii_alphabetic()).unwrap_or(false)||b.get(1)!=Some(&b':')||!matches!(b.get(2),Some(b'\\'|b'/')){return false}}
 if !p.is_absolute()||!p.file_name().and_then(|s|s.to_str()).map(|s|s.starts_with("cs-external-mcp-preview-")).unwrap_or(false){return false}
 let values:Vec<_>=args[3].split(',').collect();let allowed=["wechat","douyin","wechat_channels","xiaohongshu","bilibili","youtube","x"];
 !values.is_empty()&&values.len()<=7&&!values.iter().enumerate().any(|(i,p)|!allowed.contains(p)||values[..i].contains(p))&&
 args[5].bytes().all(|b|b.is_ascii_digit())&&args[5].parse::<u64>().map(|n|(1..=300000).contains(&n)).unwrap_or(false)&&
 args[7].bytes().all(|b|b.is_ascii_digit())&&args[7].parse::<u64>().map(|n|(1..=8).contains(&n)).unwrap_or(false)
}
fn direct(p:&Path)->bool {
 std::fs::symlink_metadata(p).map(|m|!m.file_type().is_symlink()).unwrap_or(false)&&
 std::fs::canonicalize(p).ok().zip(std::fs::canonicalize(p.parent().unwrap_or(p)).ok()).map(|(real,parent)|real.parent()==Some(parent.as_path())&&real.file_name()==p.file_name()).unwrap_or(false)
}
pub fn run(args:&[String])->i32 {
 if !valid_scope(args){return 2}
 #[cfg(windows)] {
 use std::os::windows::process::CommandExt;
 let exe=match env::current_exe(){Ok(p)=>p,Err(_)=>return 2};
 let install=match exe.parent(){Some(p)=>p,None=>return 2};
 if !exe.file_name().and_then(|s|s.to_str()).map(|s|s.eq_ignore_ascii_case("ContentStudio.exe")).unwrap_or(false){return 2}
 let app=install.join("app");let node=install.join("runtime").join("node.exe");let entry=app.join("scripts").join("external-mcp-preview-host.mjs");
 let data=PathBuf::from(&args[1]);
 if !direct(&app)||!direct(&node)||!direct(&entry)||!direct(&exe)||!direct(&data)||!node.is_file()||!entry.is_file()||
 !std::fs::read_dir(&data).map(|mut it|it.next().is_none()).unwrap_or(false){return 2}
 // Inherited anonymous stdio pipes belong to the user-selected MCP adapter.
 // No environment ticket, path search, global settings, or native user profile.
 let mut child=match Command::new(node).arg(entry).args(args).current_dir(app).env_clear()
 .env("SystemRoot",env::var("SystemRoot").unwrap_or_else(|_|r"C:\Windows".into()))
 .env("WINDIR",env::var("WINDIR").unwrap_or_else(|_|r"C:\Windows".into()))
 .env("CS_EXTERNAL_MCP_HOST_PREVIEW","1").env("CS_EXTERNAL_MCP_NATIVE_HELPER",exe)
 .stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::null()).creation_flags(0x08000000).spawn(){Ok(p)=>p,Err(_)=>return 2};
 return child.wait().ok().and_then(|s|s.code()).unwrap_or(2)
 }
 #[cfg(not(windows))] {2}
}
#[cfg(test)] mod tests{
 use super::*;
 #[test]fn valid(){let a=[ "--data-root",if cfg!(windows){r"C:\temp\cs-external-mcp-preview-x"}else{"/tmp/cs-external-mcp-preview-x"},"--platforms","wechat,douyin","--ttl-ms","120000","--max-calls","4"].map(str::to_string);
 assert!(valid_scope(&a));let mut b=a.clone();b[3]="wechat,wechat".into();assert!(!valid_scope(&b));b=a.clone();b[5]="300001".into();assert!(!valid_scope(&b));b=a.clone();b[1]="unsafe".into();assert!(!valid_scope(&b));}
}
