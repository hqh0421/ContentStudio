//! One-operation preview. No CLI launch, credentials, tools, or elevated privileges.
use std::io::{self,Read};
use std::path::Path;
fn plain(s:&str,max:usize)->bool {
    !s.is_empty() && s.len()<=max && !s.chars().any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200e}'|'\u{200f}'))
}
fn id(s:&str)->bool { plain(s,128) && s.bytes().all(|b| b.is_ascii_alphanumeric()||b==b'_'||b==b'-') }
fn digest(s:&str)->bool {s.len()==64 && s.bytes().all(|b| b.is_ascii_digit()||(b'a'..=b'f').contains(&b))}
fn local(s:&str)->bool {
    if !plain(s,4096)||!Path::new(s).is_absolute(){return false}
    #[cfg(windows)] {return s.as_bytes().get(1)==Some(&b':')&&s.as_bytes()[0].is_ascii_alphabetic()&&matches!(s.as_bytes().get(2),Some(b'\\'|b'/'));}
    #[cfg(not(windows))] {true}
}
fn parse(input:&str)->Option<Vec<&str>> {
    let v:Vec<_>=input.splitn(13,'\n').collect();
    if v.len()!=13||!matches!(v[0],"agy"|"codex"|"codebuddy")||!local(v[1])||!digest(v[2])||
        !(1..=536870912).contains(&v[3].parse::<u64>().ok()?)||!local(v[4])||!id(v[5])||
        v[6].parse::<u64>().ok()?==0||!id(v[7])||!id(v[8])||!plain(v[9],128)||!plain(v[10],128)||!digest(v[11])||
        v[12].chars().count()>500||v[12].lines().count()>8||!plain(&v[12].replace('\n'," "),2000)||v[12].trim().is_empty(){return None}
    Some(v)
}
pub fn run(args:&[String])->i32 {
    if !args.is_empty(){return 2}
    let mut bytes=Vec::new();
    if io::stdin().take(16385).read_to_end(&mut bytes).is_err()||bytes.len()>16384{return 2}
    let input=match std::str::from_utf8(&bytes){Ok(s)=>s,Err(_)=>return 2};
    let v=match parse(input){Some(v)=>v,None=>return 2};
    #[cfg(windows)] {
        use std::ffi::c_void;
        #[link(name="user32")]
        extern "system" {fn MessageBoxW(hwnd:*mut c_void,text:*const u16,caption:*const u16,kind:u32)->i32;}
        let body=format!("是否批准本次单次操作预览？\n本预览不会运行真实 CLI 或模型。\n\n提供方：{}\n文件：{}\n文件 SHA-256：{}\n字节数：{}\n工作目录：{}\n账户：{} / 对话 {}\n会话标识：{}\n任务：{}\n模型：{} / 推理档位：{}\n输入 SHA-256：{}\n\n完整输入：\n{}",v[0],v[1],v[2],v[3],v[4],v[5],v[6],v[7],v[8],v[9],v[10],v[11],v[12]);
        let text:Vec<u16>=body.encode_utf16().chain(Some(0)).collect();
        let title:Vec<u16>="ContentStudio · 单次操作预览".encode_utf16().chain(Some(0)).collect();
        let r=unsafe{MessageBoxW(std::ptr::null_mut(),text.as_ptr(),title.as_ptr(),0x00000004|0x00000020|0x00000100|0x00010000)};
        return if r==6 {0}else{1}
    }
    #[cfg(not(windows))] {let _=v;2}
}
#[cfg(test)] mod tests {
    use super::*;
    fn fixture()->String {
        let p=if cfg!(windows){r"C:\CLI\agy.exe"}else{"/opt/agy"};
        let w=if cfg!(windows){r"C:\workspace"}else{"/tmp/workspace"};
        [ "agy",p,&"a".repeat(64),"100",w,"main","1","generation","job","Auto","Auto",&"b".repeat(64),"sample\ninput" ].join("\n")
    }
    #[test] fn valid(){assert_eq!(parse(&fixture()).unwrap()[12],"sample\ninput");}
    #[test] fn reject(){assert!(parse("").is_none());assert!(parse(&fixture().replace("sample","\u{202e}sample")).is_none());assert!(parse(&fixture().replace("agy\n","other\n")).is_none());assert!(parse(&fixture().replace("\n100\n","\n0\n")).is_none());assert_eq!(run(&["unexpected".into()]),2);}
}
