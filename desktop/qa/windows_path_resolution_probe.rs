#![cfg(windows)]
// Independent diagnostic only. No vendor process, account, model, credentials,
// real workspace or registry change. All path tests concern two disposable dirs.
use std::io;
#[link(name="bcrypt")]
extern "system" {fn BCryptGenRandom(h:*mut std::ffi::c_void,bytes:*mut u8,len:u32,flags:u32)->i32;}
fn bridge_token()->io::Result<String>{
    let mut bytes=[0u8;32];if unsafe{BCryptGenRandom(std::ptr::null_mut(),bytes.as_mut_ptr(),32,2)}!=0{return Err(io::Error::other("nonce unavailable"))}
    Ok(bytes.iter().map(|b|format!("{b:02x}")).collect())
}
#[allow(dead_code)]
mod qa{
    include!("../src/operation_os_fixture.rs");
    #[link(name="kernel32")]
    extern "system"{fn GetFinalPathNameByHandleW(file:H,out:*mut u16,len:D,flags:D)->D;}
    fn error_code<T>(r:io::Result<T>)->String{match r{Ok(_)=>"ok".into(),Err(e)=>format!("os{}",e.raw_os_error().unwrap_or(-1))}}
    fn final_path(f:&fs::File,flags:D)->io::Result<()>{
        let mut buf=vec![0u16;32768];let n=unsafe{GetFinalPathNameByHandleW(f.as_raw_handle().cast(),buf.as_mut_ptr(),buf.len() as D,flags)};
        if n==0{return Err(io::Error::last_os_error())}
        require((n as usize)<buf.len(),"normalized path buffer exceeded")
    }
    fn test_dir(label:&str,dir:&Path,write:bool)->io::Result<()>{
        require(dir.is_absolute()&&fs::metadata(dir)?.is_dir(),"synthetic directory unavailable")?;
        let marker=dir.join("marker.txt");
        if write{create_new(&marker,b"synthetic-private-only")?;require(fs::read(&marker)?==b"synthetic-private-only","private marker mismatch")?;}
        else{require(fs::read(&marker)?==b"synthetic-readonly-only","stage marker mismatch")?;
            require(fs::OpenOptions::new().write(true).open(&marker).is_err(),"readonly fixture became writable")?;}
        let f=fs::OpenOptions::new().access_mode(0).share_mode(7).custom_flags(0x02200000).open(dir)?;
        // Output only status codes; do not disclose even synthetic absolute paths.
        println!("RESOLVER {label} metadata=ok io=ok handle=ok nt={} dos={} rust_canonicalize={} lexical_absolute={}",
            error_code(final_path(&f,2)),error_code(final_path(&f,0)),error_code(fs::canonicalize(dir)),error_code(std::path::absolute(dir)));
        Ok(())
    }
    pub fn child(private:&Path,readonly:&Path)->io::Result<()>{
        require(token_flag(29)?==1&&capability_count()?==0,"resolver child isolation absent")?;
        require(std::env::var_os("CS_QA_ENV_TRIPWIRE").is_none(),"host env leaked")?;
        require(private.file_name().and_then(OsStr::to_str)==Some("resolver-home")&&readonly.file_name().and_then(OsStr::to_str)==Some("readonly-home"),"invalid synthetic resolver paths")?;
        test_dir("private",private,true)?;test_dir("readonly",readonly,false)
    }
    fn launch_child(exe:&Path,workspace:&Path,profile:&Path,private:&Path,readonly:&Path,sid:H,receipt:&fs::File,closed:&AtomicBool)->io::Result<()>{
        let job=handle(unsafe{CreateJobObjectW(null_mut(),null())},"resolver Job")?;
        let mut limits:JobExt=unsafe{zeroed()};limits.basic.flags=0x2000|0x8;limits.basic.active=1;
        unsafe{check(SetInformationJobObject(job.0,9,(&mut limits as *mut JobExt).cast(),size_of::<JobExt>() as D),"resolver Job limits")?;}
        let mut caps=SecurityCaps{sid,capabilities:null_mut(),count:0,reserved:0};
        let attr=Attr::new()?;attr.set(0x00020009,&mut caps)?;let mut jobs=[job.0];attr.set(0x0002000d,&mut jobs)?;
        let input=empty_stdin()?;let out=duplicate_std((-11i32) as D)?;let err=duplicate_std((-12i32) as D)?;
        let mut handles=[input.0,out.0,err.0];attr.set(0x00020002,&mut handles)?;
        let mut si:StartupEx=unsafe{zeroed()};si.startup.size=size_of::<StartupEx>() as D;si.list=attr.raw;
        si.startup.flags=0x100;si.startup.stdin=input.0;si.startup.stdout=out.0;si.startup.stderr=err.0;
        let mut pi:ProcessInfo=unsafe{zeroed()};let mut line=wide(format!("{} --resolver-child {} {}",quoted(exe),quoted(private),quoted(readonly)));
        let cwd=wide(workspace);let app=wide(exe);let mut env=child_environment(profile)?;
        unsafe{check(CreateProcessW(app.as_ptr(),line.as_mut_ptr(),null_mut(),null_mut(),1,0x00080000|0x00000400|0x08000000|0x4,env.as_mut_ptr().cast(),cwd.as_ptr(),&mut si.startup,&mut pi),"resolver child create")?;}
        closed.store(false,Ordering::SeqCst);
        let child=handle(pi.process,"resolver process")?;let th=handle(pi.thread,"resolver thread")?;
        drop(attr);drop(input);drop(out);drop(err);
        let r=(||{
            let mut in_job=0;unsafe{check(IsProcessInJob(child.0,job.0,&mut in_job),"resolver Job membership")?;}require(in_job==1,"resolver not in Job")?;
            let(mut c,mut e,mut k,mut u)=(0u64,0u64,0u64,0u64);unsafe{check(GetProcessTimes(child.0,&mut c,&mut e,&mut k,&mut u),"resolver child identity")?;}
            require(c!=0&&pi.pid!=0,"resolver identity invalid")?;receipt_append(receipt,&format!("child|{}|{c:016x}\n",pi.pid))?;
            require(unsafe{ResumeThread(th.0)}==1,"resolver resume failed")?;
            require(unsafe{WaitForSingleObject(child.0,12000)}==WAIT_OBJECT_0,"resolver child deadline")?;
            let mut code=1;unsafe{check(GetExitCodeProcess(child.0,&mut code),"resolver exit")?;}require(code==0,"resolver child failed")
        })();
        drop(job);require(unsafe{WaitForSingleObject(child.0,5000)}==WAIT_OBJECT_0,"resolver child close unconfirmed")?;
        closed.store(true,Ordering::SeqCst);receipt_append(receipt,"child-retired\n")?;r
    }
    pub fn resolver_host(workspace:&Path)->io::Result<()>{
        require(token_flag(20)?==0&&token_flag(29)?==0,"nonordinary resolver host refused")?;
        require(workspace.is_absolute()&&workspace.file_name().and_then(OsStr::to_str)==Some("workspace")&&workspace.parent().and_then(Path::file_name).and_then(OsStr::to_str).is_some_and(|n|n.starts_with("cs-path-resolution-qa-")),"resolver scope refused")?;
        let _locks=lock_directory_chain(workspace)?;
        let exe=workspace.join("resolver-child.exe");let own=std::env::current_exe()?;
        let exe_bytes=exact_file(&exe,64*1024*1024)?;require(exe_bytes==exact_file(&own,64*1024*1024)?,"resolver child copy changed")?;
        require(fs::read_dir(workspace)?.count()==1,"resolver workspace unexpected objects")?;
        let readonly=workspace.join("readonly-home");fs::create_dir(&readonly)?;create_new(&readonly.join("marker.txt"),b"synthetic-readonly-only")?;
        require(fs::canonicalize(&readonly).is_ok(),"ordinary host canonicalization failed")?;
        println!("HOST ordinary-token synthetic stage canonicalize=ok");
        let name=format!("CSQA-{}",&crate::bridge_token()?[..32]);let w=wide(&name);
        let receipt=fs::OpenOptions::new().write(true).share_mode(0).create_new(true).open(workspace.parent().unwrap().join("resolver-receipt.txt"))?;
        receipt_append(&receipt,&format!("resolver|{}|{name}\n",sha256(&exe_bytes)?))?;
        let mut sid=null_mut();let hr=unsafe{CreateAppContainerProfile(w.as_ptr(),w.as_ptr(),w.as_ptr(),null_mut(),0,&mut sid)};require(hr==0,"resolver private profile creation failed")?;
        let owned=sid_text(sid).and_then(|s|profile_path(&s));let profile=owned.as_ref().ok();let closed=AtomicBool::new(true);
        let result=std::panic::catch_unwind(||->io::Result<()>{
            let profile=profile.ok_or_else(||io::Error::other("resolver profile location unavailable"))?;
            let s=sid_text(sid)?;let profile_pin={let l=lock_directory_chain(profile)?;sha256(format!("{}|{}",profile.display(),file_pin(l.last().unwrap())?).as_bytes())?};
            receipt_append(&receipt,&format!("profile|{s}|{profile_pin}\n"))?;
            let private=profile.join("resolver-home");fs::create_dir(&private)?;
            acl(&private,&["/grant",&format!("*{s}:(OI)(CI)M")])?;
            acl(workspace,&["/grant",&format!("*{s}:RX")])?;acl(&exe,&["/grant",&format!("*{s}:RX")])?;
            acl(&readonly,&["/grant",&format!("*{s}:RX")])?;acl(&readonly.join("marker.txt"),&["/grant",&format!("*{s}:R")])?;
            require(fs::canonicalize(&private).is_ok(),"ordinary host private canonicalize failed")?;
            launch_child(&exe,workspace,profile,&private,&readonly,sid,&receipt,&closed)
        }).unwrap_or_else(|_|Err(io::Error::other("resolver probe panicked")));
        unsafe{FreeSid(sid);}
        require(closed.load(Ordering::SeqCst),"resolver child closure unknown; retain profile and receipt")?;
        let mut deleted=false;for _ in 0..12{if unsafe{DeleteAppContainerProfile(w.as_ptr())}==0{deleted=true;break}std::thread::sleep(Duration::from_millis(250));}
        require(deleted&&profile.is_some_and(|p|matches!(fs::symlink_metadata(p),Err(e) if e.kind()==io::ErrorKind::NotFound)),"resolver profile retirement unconfirmed")?;
        receipt_append(&receipt,"profile-retired\n")?;println!("RESOLVER_PROFILE_REMOVED");result
    }
}
fn main(){
    let a:Vec<String>=std::env::args().collect();
    let r=if a.len()==2{qa::resolver_host(std::path::Path::new(&a[1]))}else if a.len()==4&&a[1]=="--resolver-child"{qa::child(std::path::Path::new(&a[2]),std::path::Path::new(&a[3]))}else{Err(io::Error::other("resolver arguments refused"))};
    if let Err(e)=r{eprintln!("RESOLVER_HOLD: {e}");std::process::exit(2)}
}
