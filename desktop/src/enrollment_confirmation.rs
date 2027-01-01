//! Native confirmation only. Enrollment is file-identity evidence, not an OS sandbox.
use std::path::Path;

#[derive(Debug, PartialEq, Eq)]
struct Selection<'a> { provider: &'a str, file: &'a str, sha: &'a str, size: u64 }
fn parse(args: &[String]) -> Option<Selection<'_>> {
    if args.len() != 4 { return None; }
    let p=args[0].as_str(); let f=args[1].as_str(); let h=args[2].as_str();
    let len=args[3].parse::<u64>().ok()?;
    if !matches!(p,"agy"|"codex"|"codebuddy") || !(1..=512*1024*1024).contains(&len)
        || h.len()!=64 || !h.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        || f.len()>1024 || f.chars().any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200e}'|'\u{200f}'))
        || !Path::new(f).is_absolute() { return None; }
    #[cfg(target_os="windows")]
    if f.as_bytes().get(1)!=Some(&b':') || !f.as_bytes()[0].is_ascii_alphabetic() || !matches!(f.as_bytes().get(2),Some(b'\\'|b'/')) { return None; }
    Some(Selection{provider:p,file:f,sha:h,size:len})
}

pub fn run(args: &[String]) -> i32 {
    let s=match parse(args){Some(s)=>s,None=>return 2};
    #[cfg(target_os="windows")]
    { use std::ffi::c_void;
      #[link(name="user32")]
      extern "system" {fn MessageBoxW(hwnd:*mut c_void,text:*const u16,caption:*const u16,kind:u32)->i32;}
      let label=match s.provider {"agy"=>"Antigravity (AGY)","codex"=>"OpenAI Codex",_=>"WorkBuddy Code"};
      let body=format!("是否确认记录此本地 CLI 文件的身份？\n\n提供商：{label}\n文件：{}\nSHA-256：{}\n字节数：{}\n\n仅授权记录这一文件身份，不代表允许执行任务、访问文件、使用账户或调用模型。请只确认你自行安装且信任的 CLI。",s.file,s.sha,s.size);
      let text:Vec<u16>=body.encode_utf16().chain(Some(0)).collect();
      let title:Vec<u16>="ContentStudio · 确认本地 CLI".encode_utf16().chain(Some(0)).collect();
      // YESNO, question icon, No is the default; close/failed call is denial.
      let result=unsafe{MessageBoxW(std::ptr::null_mut(),text.as_ptr(),title.as_ptr(),0x00000004|0x00000020|0x00000100|0x00010000)};
      return if result==6 {0} else {1};
    }
    #[cfg(not(target_os="windows"))]
    { let _=s; 2 }
}


#[cfg(test)]
mod tests {
    use super::*;
    fn args()->Vec<String>{vec!["agy".into(),if cfg!(windows){r"C:\CLI\agy.exe".into()}else{"/opt/agy".into()},"a".repeat(64),"100".into()]}
    #[test] fn exact_selection(){let a=args();assert_eq!(parse(&a).unwrap().sha,"a".repeat(64));}
    #[test] fn invalid_selection_denied_before_dialog(){for (i,v) in [(0,"unknown"),(1,"relative.exe"),(1,"C:\\bad\nfile.exe"),(1,"C:\\bad\u{202e}file.exe"),(2,"abc"),(3,"0"),(3,"536870913")]{let mut a=args();a[i]=v.into();assert!(parse(&a).is_none());assert_eq!(run(&a),2);}assert_eq!(run(&[]),2);}
}
