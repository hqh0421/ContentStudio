#![cfg(windows)]
// QA only. The executable is not part of ContentStudio and is never installed.
// The launcher supplies an exact signer-verified vendor copy. No commands other
// than the fixed offline metadata commands are accepted. No real home or credentials.
use std::io;
#[link(name="bcrypt")]
extern "system" {fn BCryptGenRandom(h:*mut std::ffi::c_void,bytes:*mut u8,len:u32,flags:u32)->i32;}
fn bridge_token()->io::Result<String>{
    let mut bytes=[0u8;32];
    if unsafe{BCryptGenRandom(std::ptr::null_mut(),bytes.as_mut_ptr(),32,2)}!=0{return Err(io::Error::other("nonce unavailable"))}
    Ok(bytes.iter().map(|b|format!("{b:02x}")).collect())
}
#[allow(dead_code)]
mod qa {
    include!("../src/operation_os_fixture.rs");
    use std::os::windows::io::FromRawHandle;
    #[link(name="bcrypt")]
    extern "system"{
        fn BCryptCreateHash(alg:H,hash:*mut H,obj:H,obj_len:D,secret:H,secret_len:D,flags:D)->i32;
        fn BCryptHashData(hash:H,input:*const u8,len:D,flags:D)->i32;
        fn BCryptFinishHash(hash:H,out:*mut u8,len:D,flags:D)->i32;
        fn BCryptDestroyHash(hash:H)->i32;
    }
    fn stream_sha(mut f:&fs::File,limit:u64)->io::Result<(String,u64)>{
        let mut alg=null_mut();let mut hash=null_mut();
        require(unsafe{BCryptOpenAlgorithmProvider(&mut alg,wide("SHA256").as_ptr(),wide("Microsoft Primitive Provider").as_ptr(),0)}==0,"SHA provider failed")?;
        let status=unsafe{BCryptCreateHash(alg,&mut hash,null_mut(),0,null_mut(),0,0)};
        if status!=0{unsafe{BCryptCloseAlgorithmProvider(alg,0)};return Err(io::Error::other("stream hash create failed"))}
        let result=(||{
            let mut buf=vec![0u8;1024*1024];let mut size=0u64;
            loop{let n=f.read(&mut buf)?;if n==0{break}size+=n as u64;require(size<=limit,"vendor size exceeded")?;
                require(unsafe{BCryptHashData(hash,buf.as_ptr(),n as D,0)}==0,"stream hash update failed")?;}
            let mut out=[0u8;32];require(unsafe{BCryptFinishHash(hash,out.as_mut_ptr(),32,0)}==0,"stream hash finish failed")?;
            Ok((out.iter().map(|b|format!("{b:02x}")).collect(),size))
        })();
        unsafe{BCryptDestroyHash(hash);BCryptCloseAlgorithmProvider(alg,0);}result
    }
    fn vendor_file(path:&Path,sha:&str,size:u64)->io::Result<fs::File>{
        plain_components(path)?;
        let f=fs::OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(path)?;
        let mut i:FileInfo=unsafe{zeroed()};
        unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut i),"vendor file identity")?;}
        require(i.attrs&(BAD_ATTR|0x10|0x40)==0&&i.links==1&&((u64::from(i.size_hi)<<32)|u64::from(i.size_lo))==size,"vendor file rejected")?;
        require(stream_sha(&f,512*1024*1024)?==(sha.to_owned(),size),"vendor digest mismatch")?;
        Ok(f)
    }
    fn check_token(process:H,expected_sid:&str)->io::Result<()>{
        unsafe{
            let mut raw=null_mut();check(OpenProcessToken(process,8,&mut raw),"vendor child token")?;
            let token=handle(raw,"vendor token")?;
            let(mut flag,mut used)=(0u32,0u32);
            check(GetTokenInformation(token.0,29,(&mut flag as *mut D).cast(),4,&mut used),"child AppContainer token")?;
            require(flag==1,"vendor child not AppContainer")?;
            GetTokenInformation(token.0,30,null_mut(),0,&mut used);
            require(used>=4&&used<=65536,"invalid vendor capability buffer")?;
            let mut buf=vec![0usize;(used as usize).div_ceil(size_of::<usize>())];
            let size=used;check(GetTokenInformation(token.0,30,buf.as_mut_ptr().cast(),size,&mut used),"vendor capabilities")?;
            require(*(buf.as_ptr().cast::<D>())==0,"vendor has capabilities")?;
            GetTokenInformation(token.0,31,null_mut(),0,&mut used);
            require(used>=size_of::<H>() as D&&used<=65536,"invalid vendor SID buffer")?;
            let mut buf=vec![0usize;(used as usize).div_ceil(size_of::<usize>())];
            let size=used;check(GetTokenInformation(token.0,31,buf.as_mut_ptr().cast(),size,&mut used),"vendor AppContainer SID")?;
            let sid=*(buf.as_ptr().cast::<H>());require(!sid.is_null()&&sid_text(sid)?==expected_sid,"vendor token SID changed")
        }
    }
    fn output_pipe()->io::Result<(fs::File,Handle)>{
        let mut attrs=SecurityAttrs{len:size_of::<SecurityAttrs>() as D,descriptor:null_mut(),inherit:1};
        let(mut rd,mut wr)=(null_mut(),null_mut());
        unsafe{check(CreatePipe(&mut rd,&mut wr,&mut attrs,0),"vendor stdout pipe")?;}
        let r=handle(rd,"vendor reader")?;let w=handle(wr,"vendor writer")?;
        let file=unsafe{fs::File::from_raw_handle(r.0.cast())};std::mem::forget(r);
        Ok((file,w))
    }
    fn drain(mut f:fs::File)->io::Result<(Vec<u8>,usize)>{
        let mut head=Vec::new();let mut buf=[0u8;8192];let mut total=0usize;
        loop{let n=f.read(&mut buf)?;if n==0{break}total=total.saturating_add(n);let keep=n.min(65536usize.saturating_sub(head.len()));head.extend_from_slice(&buf[..keep]);}
        Ok((head,total))
    }
    fn minimal_env(profile:&Path,codex_home:&Path)->io::Result<Vec<u16>>{
        let system=std::env::var("SystemRoot").map_err(|_|io::Error::other("missing SystemRoot"))?;
        let home=profile.display().to_string();let drive=home.get(..2).ok_or_else(||io::Error::other("profile drive"))?;
        let sysdrive=system.get(..2).ok_or_else(||io::Error::other("system drive"))?;
        let codex=codex_home;
        let mut vars=vec![format!("APPDATA={home}"),format!("CODEX_HOME={}",codex.display()),format!("HOME={home}"),format!("HOMEDRIVE={drive}"),
            format!("HOMEPATH={}",&home[2..]),format!("LOCALAPPDATA={home}"),format!("PATH={system}\\System32"),format!("SystemDrive={sysdrive}"),format!("SystemRoot={system}"),
            format!("TEMP={home}"),format!("TMP={home}"),format!("USERPROFILE={home}"),format!("WINDIR={system}"),"USERNAME=CSQA".into(),"USERDOMAIN=SYNTHETIC".into()];
        vars.sort_by_key(|v|v.to_ascii_uppercase());
        Ok(vars.iter().flat_map(|x|wide(x)).chain(Some(0)).collect())
    }
    struct Metadata { out:Vec<u8>,err:Vec<u8>,out_count:usize,err_count:usize,exit:D }
    fn metadata(exe:&Path,workspace:&Path,profile:&Path,codex_home:&Path,sid:H,sid_str:&str,flag:&str,receipt:&fs::File,child_closed:&AtomicBool)->io::Result<Metadata>{
        require(matches!(flag,"--version"|"--help"|"mcp list"),"metadata flag not allowed")?;
        let job=handle(unsafe{CreateJobObjectW(null_mut(),null())},"vendor Job")?;
        let mut limits:JobExt=unsafe{zeroed()};limits.basic.flags=0x2000|0x8;limits.basic.active=1;
        unsafe{check(SetInformationJobObject(job.0,9,(&mut limits as *mut JobExt).cast(),size_of::<JobExt>() as D),"vendor Job limits")?;}
        let mut caps=SecurityCaps{sid,capabilities:null_mut(),count:0,reserved:0};
        let attr=Attr::new()?;attr.set(0x00020009,&mut caps)?;let mut jobs=[job.0];attr.set(0x0002000d,&mut jobs)?;
        let input=empty_stdin()?;let (rd_out,wr_out)=output_pipe()?;let(rd_err,wr_err)=output_pipe()?;
        let mut handles=[input.0,wr_out.0,wr_err.0];attr.set(0x00020002,&mut handles)?;
        let mut startup:StartupEx=unsafe{zeroed()};startup.startup.size=size_of::<StartupEx>() as D;startup.list=attr.raw;
        startup.startup.flags=0x100;startup.startup.stdin=input.0;startup.startup.stdout=wr_out.0;startup.startup.stderr=wr_err.0;
        let mut pi:ProcessInfo=unsafe{zeroed()};let mut command=wide(format!("{} {flag}",quoted(exe)));
        let app=wide(exe);let cwd=wide(workspace);let mut env=minimal_env(profile,codex_home)?;
        let created=unsafe{CreateProcessW(app.as_ptr(),command.as_mut_ptr(),null_mut(),null_mut(),1,0x00080000|0x00000400|0x08000000|0x4,env.as_mut_ptr().cast(),cwd.as_ptr(),&mut startup.startup,&mut pi)};
        check(created,"vendor metadata process creation")?;child_closed.store(false,Ordering::SeqCst);
        let child=handle(pi.process,"vendor child")?;let thread=handle(pi.thread,"vendor thread")?;
        drop(attr);drop(input);drop(wr_out);drop(wr_err);
        let out_reader=std::thread::spawn(move||drain(rd_out));let err_reader=std::thread::spawn(move||drain(rd_err));
        let result=(||->io::Result<D>{
            let mut in_job=0;unsafe{check(IsProcessInJob(child.0,job.0,&mut in_job),"vendor Job membership")?;}require(in_job==1,"vendor job absent")?;
            check_token(child.0,sid_str)?;
            let(mut c,mut e,mut k,mut u)=(0u64,0u64,0u64,0u64);
            unsafe{check(GetProcessTimes(child.0,&mut c,&mut e,&mut k,&mut u),"vendor process identity")?;}require(c!=0&&pi.pid!=0,"vendor child identity rejected")?;
            receipt_append(receipt,&format!("child|{flag}|{}|{c:016x}\n",pi.pid))?;
            println!("BOUND {flag} AppContainer=1 capabilities=0 Job=1 exact SID/creation identity; stdin EOF, explicit 3 handles");
            require(unsafe{ResumeThread(thread.0)}==1,"vendor resume failed")?;
            require(unsafe{WaitForSingleObject(child.0,15000)}==WAIT_OBJECT_0,"vendor metadata deadline")?;
            let mut code=1;unsafe{check(GetExitCodeProcess(child.0,&mut code),"vendor exit")?;}Ok(code)
        })();
        // Job close also retires the child on errors/timeout, never uses PID kill.
        drop(job);require(unsafe{WaitForSingleObject(child.0,5000)}==WAIT_OBJECT_0,"vendor child close unconfirmed")?;child_closed.store(true,Ordering::SeqCst);
        let (out,out_count)=out_reader.join().map_err(|_|io::Error::other("stdout reader failed"))??;
        let (err,err_count)=err_reader.join().map_err(|_|io::Error::other("stderr reader failed"))??;
        receipt_append(receipt,&format!("child-retired|{flag}\n"))?;
        Ok(Metadata{out,err,out_count,err_count,exit:result?})
    }
    fn report(flag:&str,r:&Metadata,profile:&Path,workspace:&Path)->io::Result<()>{
        let out=String::from_utf8_lossy(&r.out);let err=String::from_utf8_lossy(&r.err);
        let err_lower=err.to_ascii_lowercase();let diagnostic=if err_lower.contains("failed to resolve codex_home"){"CODEX_HOME resolver refusal"}else if err_lower.contains("codex_home")&&(err_lower.contains("not exist")||err_lower.contains("nonexistent")||err_lower.contains("not a directory")){"private CODEX_HOME missing/invalid"}else if err_lower.contains("failed to load config")||err_lower.contains("error loading config"){"config load"}else if err_lower.contains("access")||err_lower.contains("permission"){"permission/access"}else if err.to_ascii_lowercase().contains("dll"){"dll"}else if r.err_count>0{"other stderr"}else{"none"};
        println!("METADATA {flag} exit={} stdout_bytes={} stderr_bytes={} diagnostic={diagnostic}",r.exit,r.out_count,r.err_count);for code in [2,3,5,87,1314]{if err_lower.contains(&format!("os error {code}")){println!("VENDOR_OS_ERROR {code}");}}
        if r.exit!=0{
            let redacted=err.replace(&profile.display().to_string(),"<private-profile>").replace(&workspace.display().to_string(),"<isolated-workspace>");
            for line in redacted.lines().filter(|l|l.trim_start().starts_with("Error:")||l.trim_start().starts_with("Caused by:")||l.trim_start().starts_with("error:")){
                let low=line.to_ascii_lowercase();
                if !low.contains("token")&&!low.contains("secret")&&!low.contains("credential")&&!low.contains("api key")&&!line.as_bytes().contains(&92)&&!line.contains('/')&&!line.contains('@')&&line.len()<180{println!("VENDOR_DIAGNOSTIC {line}");}
            }
        }
        require(r.exit==0&&r.out_count<=65536&&r.err_count<=65536,"vendor metadata failed/bounded output exceeded")?;
        if flag=="--version"{
            let v=out.trim();
            require(v.starts_with("codex")&&v.len()<100&&v.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b' '|b'.'|b'-'|b'+'|b'(' |b')')),"version output not recognized")?;
            println!("VERSION {v}");
        }else if flag=="--help"{
            let text=out.to_ascii_lowercase();
            require(text.contains("usage:")&&text.contains("exec")&&text.contains("mcp"),"help capability markers absent")?;
            println!("HELP verified usage/exec/mcp markers; no model or MCP call was made");
        }else{
            require(out.to_ascii_lowercase().contains("no mcp servers configured"),"private MCP inventory is not recognized as empty")?;
            println!("MCP LIST verified private empty inventory; no configured real servers or tools were called");
        }
        Ok(())
    }
    pub fn execute(workspace:&Path,sha:&str,size:u64,readonly_home:bool)->io::Result<()>{
        require(token_flag(20)?==0&&token_flag(29)?==0,"nonordinary QA host refused")?;
        require(workspace.is_absolute()&&workspace.file_name().and_then(OsStr::to_str)==Some("workspace")&&workspace.parent().and_then(Path::file_name).and_then(OsStr::to_str).is_some_and(|x|x.starts_with("cs-vendor-metadata-qa-")),"invalid vendor QA scope")?;
        require(sha.len()==64&&sha.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase())&&size>0&&size<=512*1024*1024,"invalid vendor fingerprint")?;
        let _locks=lock_directory_chain(workspace)?;
        let exe=workspace.join("codex.exe");let parent=workspace.parent().unwrap();
        require(fs::read_dir(workspace)?.count()==1,"vendor QA workspace not exclusive")?;
        let pre=vendor_file(&exe,sha,size)?;let pin=file_pin(&pre)?;drop(pre);
        let nonce=crate::bridge_token()?;let name=format!("CSQA-{}",&nonce[..32]);
        let receipt=fs::OpenOptions::new().write(true).share_mode(0).create_new(true).open(parent.join("metadata-receipt.txt"))?;
        receipt_append(&receipt,&format!("vendor-metadata|{sha}|{size}|{pin}|{name}\n"))?;
        let w=wide(&name);let mut sid=null_mut();
        let hr=unsafe{CreateAppContainerProfile(w.as_ptr(),w.as_ptr(),w.as_ptr(),null_mut(),0,&mut sid)};
        require(hr==0,"vendor profile creation failed")?;
        let ownership=sid_text(sid).and_then(|s|profile_path(&s));
        let profile=ownership.as_ref().ok();let child_closed=AtomicBool::new(true);
        let result=std::panic::catch_unwind(||->io::Result<()>{
            let profile=profile.ok_or_else(||io::Error::other("vendor profile path unavailable"))?;
            require(profile.is_absolute()&&profile.is_dir(),"vendor profile directory unavailable")?;
            let sid_str=sid_text(sid)?;
            let profile_pin={let l=lock_directory_chain(profile)?;sha256(format!("{}|{}",profile.display(),file_pin(l.last().unwrap())?).as_bytes())?};
            receipt_append(&receipt,&format!("profile|{sid_str}|{profile_pin}\n"))?;
            let home=if readonly_home{workspace.join("codex-empty-home")}else{profile.join("codex-empty-home")};fs::create_dir(&home)?;if readonly_home{acl(&home,&["/grant",&format!("*{sid_str}:RX")])?;}else{acl(&home,&["/grant",&format!("*{sid_str}:(OI)(CI)M")])?;}
            receipt_append(&receipt,&format!("codex-home-mode|{}\n",if readonly_home{"stage-readonly"}else{"private-profile"}))?;
            acl(workspace,&["/grant",&format!("*{sid_str}:RX")])?;
            acl(&exe,&["/grant",&format!("*{sid_str}:RX")])?;
            let exact=vendor_file(&exe,sha,size)?;require(file_pin(&exact)?==pin,"vendor executable object changed")?;
            for flag in ["--version","--help","mcp list"]{let r=metadata(&exe,workspace,profile,&home,sid,&sid_str,flag,&receipt,&child_closed)?;report(flag,&r,profile,workspace)?;}
            // This mode does not inspect credentials, account state, real home or model.
            require(file_pin(&exact)?==pin,"vendor executable drifted")?;
            Ok(())
        }).unwrap_or_else(|_|Err(io::Error::other("vendor QA panicked")));
        unsafe{FreeSid(sid);}
        require(child_closed.load(Ordering::SeqCst),"vendor child closure unconfirmed; retain owned profile and receipt")?;
        let mut deleted=false;for _ in 0..12{if unsafe{DeleteAppContainerProfile(w.as_ptr())}==0{deleted=true;break}std::thread::sleep(Duration::from_millis(250));}
        require(deleted,"vendor profile removal failed")?;
        require(profile.is_some_and(|p|matches!(fs::symlink_metadata(p),Err(e) if e.kind()==io::ErrorKind::NotFound)),"vendor profile absence unconfirmed")?;
        receipt_append(&receipt,"profile-retired\n")?;println!("VENDOR_QA_PROFILE_REMOVED");
        result
    }
}
fn main(){
    let a:Vec<String>=std::env::args().collect();
    let readonly_home=a.get(4).is_some_and(|x|x=="readonly-stage-home");let r=if a.len()==4||(a.len()==5&&readonly_home){a[3].parse::<u64>().map_err(|_|io::Error::other("invalid size")).and_then(|size|qa::execute(std::path::Path::new(&a[1]),&a[2],size,readonly_home))}else{Err(io::Error::other("usage: workspace sha256 size"))};
    if let Err(e)=r{eprintln!("VENDOR_METADATA_HOLD: {e}");std::process::exit(2)}
}
