//! Explicit native approval of a host-selected, short-lived read-only scope.
use std::io::{self,Read};
fn parse(s:&str)->Option<(Vec<&str>,u64,u64,&str)>{
 let v:Vec<_>=s.split('\n').collect();
 if v.len()!=4{return None}
 let platforms:Vec<_>=v[0].split(',').collect();
 let allowed=["wechat","douyin","wechat_channels","xiaohongshu","bilibili","youtube","x"];
 if platforms.is_empty()||platforms.len()>7||platforms.iter().enumerate().any(|(i,p)|!allowed.contains(p)||platforms[..i].contains(p)){return None}
 let ttl=v[1].parse::<u64>().ok()?;let calls=v[2].parse::<u64>().ok()?;
 if !(1..=300000).contains(&ttl)||!(1..=8).contains(&calls)||v[3].len()!=32||!v[3].bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)){return None}
 Some((platforms,ttl,calls,v[3]))
}
pub fn run(args:&[String])->i32{
 if !args.is_empty(){return 2}
 let mut buf=Vec::new();
 if io::stdin().take(1025).read_to_end(&mut buf).is_err()||buf.len()>1024{return 2}
 let input=match std::str::from_utf8(&buf){Ok(s)=>s,Err(_)=>return 2};
 let (platforms,ttl,calls,challenge)=match parse(input){Some(x)=>x,None=>return 2};
 #[cfg(windows)] {
 use std::ffi::c_void;
 #[link(name="user32")] extern "system" {fn MessageBoxW(hwnd:*mut c_void,text:*const u16,caption:*const u16,kind:u32)->i32;}
 let body=format!("是否允许外部 MCP 客户端读取以下缓存汇总？\n\n客户端身份未经验证；仅在你亲自启动配对时同意。外部客户端可能将获准的数据提交给其模型。\n平台：{}\n工具：ops_read_summary（只读汇总）\n有效期：{} 毫秒；最多 {} 次读取\n确认编号：{}\n\n不包含文章标题、正文、账号凭据、刷新、发布或文件访问。此次同意不授予外部客户端任何 Windows 权限。",platforms.join(", "),ttl,calls,challenge);
 let text:Vec<u16>=body.encode_utf16().chain(Some(0)).collect();
 let title:Vec<u16>="ContentStudio · 外部 MCP 读取授权".encode_utf16().chain(Some(0)).collect();
 let result=unsafe{MessageBoxW(std::ptr::null_mut(),text.as_ptr(),title.as_ptr(),0x4|0x20|0x100|0x10000)};
 if result==6{0}else{1}
 }
 #[cfg(not(windows))] {let _=(platforms,ttl,calls,challenge);2}
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn strict_scope(){let valid=format!("wechat,douyin\n120000\n4\n{}","a".repeat(32));assert!(parse(&valid).is_some());
 for s in [valid.replace("douyin","wechat"),valid.replace("douyin","unknown"),valid.replace("120000","300001"),valid.replace("\n4\n","\n9\n"),valid.replace("wechat","wechat\u{202e}"),format!("{valid}\nextra")]{assert!(parse(&s).is_none());}
 assert_eq!(run(&["extra".into()]),2);}
}
