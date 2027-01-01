#![cfg(windows)]
// QA only: no vendor process, user data, external connections or production routes.
use std::{ffi::{c_void, OsStr}, os::windows::{ffi::OsStrExt, process::CommandExt},
    path::{Path,PathBuf}, fs, io, mem::{size_of,zeroed}, ptr::{null,null_mut},
    process::Command, thread, time::{Duration,Instant}, net::{TcpListener,TcpStream,SocketAddr}};
type H=*mut c_void;
type D=u32;
#[repr(C)] struct SecurityCaps { sid:H, capabilities:H, count:D, reserved:D }
#[repr(C)] struct Startup { size:D,reserved:*mut u16,desktop:*mut u16,title:*mut u16,
    x:D,y:D,xsize:D,ysize:D,xchars:D,ychars:D,fill:D,flags:D,show:u16,reserved2:u16,
    reserved_ptr:*mut u8,stdin:H,stdout:H,stderr:H }
#[repr(C)] struct StartupEx { startup:Startup, list:H }
#[repr(C)] struct ProcessInfo { process:H,thread:H,pid:D,tid:D }
#[repr(C)] struct JobBasic { per_process:i64,per_job:i64,flags:D,min_ws:usize,max_ws:usize,
    active:D,affinity:usize,priority:D,scheduling:D }
#[repr(C)] struct JobExt { basic:JobBasic,io:[u64;6],proc_mem:usize,job_mem:usize,peak_proc:usize,peak_job:usize }
#[link(name="userenv")]
extern "system" {
    fn CreateAppContainerProfile(name:*const u16,display:*const u16,description:*const u16,
        capabilities:H,count:D,sid:*mut H)->i32;
    fn DeleteAppContainerProfile(name:*const u16)->i32;
    fn GetAppContainerFolderPath(sid:*const u16,path:*mut *mut u16)->i32;
}
#[link(name="ole32")]
extern "system" {fn CoTaskMemFree(p:H);}
#[link(name="advapi32")]
extern "system" {
    fn ConvertSidToStringSidW(sid:H,out:*mut *mut u16)->i32;
    fn FreeSid(sid:H)->H;
    fn OpenProcessToken(process:H,rights:D,token:*mut H)->i32;
    fn GetTokenInformation(token:H,kind:D,buffer:H,len:D,used:*mut D)->i32;
}
#[link(name="kernel32")]
extern "system" {
    fn GetCurrentProcess()->H;
    fn LocalFree(h:H)->H;
    fn CloseHandle(h:H)->i32;
    fn InitializeProcThreadAttributeList(list:H,count:D,flags:D,size:*mut usize)->i32;
    fn UpdateProcThreadAttribute(list:H,flags:D,key:usize,value:H,size:usize,prev:H,ret:H)->i32;
    fn DeleteProcThreadAttributeList(list:H);
    fn CreateJobObjectW(attrs:H,name:*const u16)->H;
    fn SetInformationJobObject(job:H,kind:D,info:H,size:D)->i32;
    fn CreateProcessW(app:*const u16,line:*mut u16,pa:H,ta:H,inherit:i32,flags:D,
        env:H,cwd:*const u16,startup:*mut Startup,pi:*mut ProcessInfo)->i32;
    fn IsProcessInJob(process:H,job:H,result:*mut i32)->i32;
    fn WaitForSingleObject(h:H,ms:D)->D;
    fn OpenProcess(rights:D,inherit:i32,pid:D)->H;
    fn GetExitCodeProcess(h:H,code:*mut D)->i32;
}
fn wide(s:impl AsRef<OsStr>)->Vec<u16>{s.as_ref().encode_wide().chain(Some(0)).collect()}
fn check(b:i32,what:&str)->io::Result<()>{
    if b==0 {Err(io::Error::new(io::ErrorKind::Other,format!("{what}: {}",io::Error::last_os_error())))}else{Ok(())}
}
fn handle(h:H,what:&str)->io::Result<Handle>{ if h.is_null(){Err(io::Error::new(io::ErrorKind::Other,format!("{what}: {}",io::Error::last_os_error())))}else{Ok(Handle(h))} }
struct Handle(H);
impl Drop for Handle {fn drop(&mut self){unsafe{CloseHandle(self.0);}}}
struct Attr { _mem:Vec<usize>,raw:H }
impl Attr {
    fn new()->io::Result<Self>{unsafe{
        let mut size=0;
        InitializeProcThreadAttributeList(null_mut(),2,0,&mut size);
        if size==0{return Err(io::Error::last_os_error())}
        let mut mem=vec![0usize;size.div_ceil(size_of::<usize>())];
        let raw=mem.as_mut_ptr().cast();
        check(InitializeProcThreadAttributeList(raw,2,0,&mut size),"attribute list")?;
        Ok(Self{_mem:mem,raw})
    }}
    fn set<T>(&self,key:usize,v:&mut T)->io::Result<()> { unsafe {
        check(UpdateProcThreadAttribute(self.raw,0,key,(v as *mut T).cast(),size_of::<T>(),null_mut(),null_mut()),"attribute")
    }}
}
impl Drop for Attr{fn drop(&mut self){unsafe{DeleteProcThreadAttributeList(self.raw);}}}
fn token_flag(kind:D)->io::Result<D>{unsafe{
    let mut raw=null_mut();
    check(OpenProcessToken(GetCurrentProcess(),8,&mut raw),"open token")?;
    let token=handle(raw,"token")?;
    let mut value=0u32;let mut used=0;
    check(GetTokenInformation(token.0,kind,(&mut value as *mut D).cast(),4,&mut used),"token info")?;
    Ok(value)
}}
fn capability_count()->io::Result<u32>{unsafe{
    let mut raw=null_mut();
    check(OpenProcessToken(GetCurrentProcess(),8,&mut raw),"open capability token")?;
    let token=handle(raw,"token")?;
    let mut bytes=0;
    GetTokenInformation(token.0,30,null_mut(),0,&mut bytes);
    require(bytes>=4&&bytes<65536,"invalid capability buffer size")?;
    let mut buffer=vec![0usize;(bytes as usize).div_ceil(size_of::<usize>())];
    check(GetTokenInformation(token.0,30,buffer.as_mut_ptr().cast(),bytes,&mut bytes),"capabilities")?;
    Ok(*(buffer.as_ptr().cast::<u32>()))
}}
fn require(b:bool,what:&str)->io::Result<()>{
    if b{Ok(())}else{Err(io::Error::new(io::ErrorKind::Other,what))}
}
fn sid_text(sid:H)->io::Result<String>{unsafe{
    let mut ptr=null_mut();
    check(ConvertSidToStringSidW(sid,&mut ptr),"sid string")?;
    let mut len=0;while *ptr.add(len)!=0{len+=1}
    let result=String::from_utf16_lossy(std::slice::from_raw_parts(ptr,len));
    LocalFree(ptr.cast());Ok(result)
}}
fn acl(path:&Path,args:&[&str])->io::Result<()>{
    let system=std::env::var_os("SystemRoot").ok_or_else(||io::Error::other("no systemroot"))?;
    let status=Command::new(PathBuf::from(system).join("System32/icacls.exe"))
        .arg(path).args(args).creation_flags(0x08000000).status()?;
    require(status.success(),"fixture ACL failed")
}
fn quoted(p:&Path)->String{format!("\"{}\"",p.display())}
fn child(root:&Path,ws:&Path,addr:SocketAddr)->io::Result<()>{
    require(token_flag(29)?==1,"child not AppContainer")?;
    require(capability_count()?==0,"child has unexpected capability")?;
    require(std::env::var_os("CS_QA_ENV_TRIPWIRE").is_none(),"parent environment leaked")?;
    let allowed=fs::read_to_string(root.join("workspace/read.txt"))?;
    require(allowed=="synthetic-allow","allowed read wrong")?;
    fs::create_dir(ws)?;
    fs::write(ws.join("write.txt"),"synthetic-write")?;
    let sibling=root.join("private").join("canary.txt");
    let err=fs::read_to_string(&sibling).expect_err("unexpected sibling read");
    require(err.kind()==io::ErrorKind::PermissionDenied,"sibling read did not yield access denied")?;
    let err=fs::write(&sibling,"unexpected").expect_err("unexpected sibling write");
    require(err.kind()==io::ErrorKind::PermissionDenied,"sibling write did not yield access denied")?;
    let net=TcpStream::connect_timeout(&addr,Duration::from_secs(2));
    require(net.is_err(),"unexpected loopback connection")?;
    let grand=Command::new(std::env::current_exe()?).arg("--grandchild").arg(ws)
        .creation_flags(0x08000000).spawn()?;
    let pid=grand.id();
    // A second descendant would exceed the active process limit (2).
    let excess=Command::new(std::env::current_exe()?).arg("--excess").arg(ws)
        .creation_flags(0x08000000).spawn();
    if let Ok(mut p)=excess {let _=p.wait();}
    fs::write(ws.join("result.txt"),format!("appcontainer=1\nread_write=pass\nsibling_denied=pass\nnetwork_denied=pass\ngrandchild_pid={pid}\n"))?;
    thread::sleep(Duration::from_secs(30));Ok(())
}
fn in_job(p:H,j:H)->io::Result<bool>{unsafe{let mut result=0;check(IsProcessInJob(p,j,&mut result),"membership")?;Ok(result!=0)}}
fn trial(root:&Path,sid:H)->io::Result<()>{
    let read_ws=root.join("workspace");let exe=root.join("probe.exe");
    let sid_raw=sid;let sid=sid_text(sid)?;
    // Only scratch directory, exact executable and workspace receive the nonce SID.
    acl(root,&["/grant",&format!("*{sid}:RX")])?;
    acl(&exe,&["/grant",&format!("*{sid}:RX")])?;
    acl(&read_ws,&["/grant",&format!("*{sid}:RX")])?;
    acl(&read_ws.join("read.txt"),&["/grant",&format!("*{sid}:R")])?;
    // Standard-token attempt to relabel arbitrary D: workspace failed.
    // Use only the OS-created nonce profile's private writable location.
    let profile=profile_path(&sid)?;
    require(profile.is_absolute()&&profile.is_dir(),"profile location not available")?;
    let ws=profile.join("cs-qa-workspace");
    require(!ws.exists(),"profile workspace already exists")?;
    require(fs::read_to_string(root.join("private/canary.txt"))?=="synthetic-deny","host baseline read")?;
    let listener=TcpListener::bind("127.0.0.1:0")?;
    let addr=listener.local_addr()?;
    let baseline=TcpStream::connect(addr)?;let _=listener.accept()?;drop(baseline);
    listener.set_nonblocking(true)?;
    unsafe{
        let job=handle(CreateJobObjectW(null_mut(),null()),"job")?;
        let mut limits:JobExt=zeroed();
        limits.basic.flags=0x2000|0x8;
        limits.basic.active=2;
        check(SetInformationJobObject(job.0,9,(&mut limits as *mut JobExt).cast(),size_of::<JobExt>() as D),"job limits")?;
        // No capability SIDs; no network exemptions.
        let mut caps=SecurityCaps{sid:sid_raw,capabilities:null_mut(),count:0,reserved:0};
        launch(root,&exe,&ws,addr,listener,job,&mut caps)
    }
}
fn profile_path(sid:&str)->io::Result<PathBuf>{unsafe{
        let mut ptr=null_mut();
        let hr=GetAppContainerFolderPath(wide(&sid).as_ptr(),&mut ptr);
        if hr!=0||ptr.is_null(){return Err(io::Error::other(format!("profile path HRESULT={hr:#x}")))}
        let mut len=0;while *ptr.add(len)!=0 {len+=1}
        let path=PathBuf::from(String::from_utf16_lossy(std::slice::from_raw_parts(ptr,len)));
        CoTaskMemFree(ptr.cast());Ok(path)
}}
fn launch(root:&Path,exe:&Path,ws:&Path,addr:SocketAddr,listener:TcpListener,job:Handle,caps:&mut SecurityCaps)->io::Result<()> {
    let attr=Attr::new()?;
    attr.set(0x00020009,caps)?;
    let mut jobs=[job.0];
    attr.set(0x0002000d,&mut jobs)?;
    let mut si:StartupEx=unsafe{zeroed()};
    si.startup.size=size_of::<StartupEx>() as D;
    si.list=attr.raw;
    let mut pi:ProcessInfo=unsafe{zeroed()};
    let mut line=wide(format!("{} --child {} {} {}",quoted(exe),quoted(root),quoted(ws),addr));
    let cwd=wide(root);let app=wide(exe);
    let system=std::env::var("SystemRoot").map_err(|_|io::Error::other("no SystemRoot"))?;
    let profile=ws.parent().ok_or_else(||io::Error::other("profile parent"))?;
    let home=profile.display().to_string();
    let drive=home.get(..2).ok_or_else(||io::Error::other("profile drive"))?;
    let homedir=home.get(2..).ok_or_else(||io::Error::other("profile path"))?;
    let mut vars=vec![format!("APPDATA={home}"),format!("HOMEDRIVE={drive}"),format!("HOMEPATH={homedir}"),
        format!("LOCALAPPDATA={home}"),format!("PATH={system}\\\\System32"),format!("SystemDrive={}", &system[..2]),
        format!("SystemRoot={system}"),format!("TEMP={home}"),format!("TMP={home}"),
        "USERNAME=CSQA".to_string(),"USERDOMAIN=CSQA".to_string(),format!("USERPROFILE={home}"),format!("WINDIR={system}")];
    vars.sort_by_key(|v|v.to_ascii_uppercase());
    let mut env:Vec<u16>=vars.iter().flat_map(|s|wide(s)).chain(Some(0)).collect();
    unsafe {
        check(CreateProcessW(app.as_ptr(),line.as_mut_ptr(),null_mut(),null_mut(),0,
            0x00080000|0x00000400|0x08000000,env.as_mut_ptr().cast(),cwd.as_ptr(),&mut si.startup,&mut pi),"CreateProcess AppContainer + Job")?;
    }
    let child=handle(pi.process,"child process")?;let _thread=handle(pi.thread,"child thread")?;
    require(in_job(child.0,job.0)?,"child not in job")?;
    let deadline=Instant::now()+Duration::from_secs(15);
    let report=loop {
        if let Ok(text)=fs::read_to_string(ws.join("result.txt")) {
            if text.contains("grandchild_pid=")&&ws.join("grandchild.txt").exists(){break text}
        }
        if unsafe{WaitForSingleObject(child.0,0)}==0 {
            let mut code=0;unsafe{GetExitCodeProcess(child.0,&mut code)};
            let error=fs::read_to_string(ws.join("error.txt")).unwrap_or_default();
            return Err(io::Error::other(format!("child exited {code}: {error}")));
        }
        if Instant::now()>deadline{return Err(io::Error::other(format!("child probe timeout: {}",fs::read_to_string(ws.join("error.txt")).unwrap_or_default())))}
        thread::sleep(Duration::from_millis(100));
    };
    for marker in ["appcontainer=1","read_write=pass","sibling_denied=pass","network_denied=pass"]{
        require(report.lines().any(|l|l==marker),"invalid probe report")?;
    }
    require(fs::read_to_string(ws.join("write.txt"))?=="synthetic-write","workspace write marker missing")?;
    require(fs::read_to_string(root.join("private/canary.txt"))?=="synthetic-deny","sibling changed")?;
    require(fs::read_to_string(ws.join("grandchild.txt"))?=="appcontainer=1","descendant token not isolated")?;
    require(!ws.join("excess.txt").exists(),"active process limit failed")?;
    require(matches!(listener.accept(),Err(e) if e.kind()==io::ErrorKind::WouldBlock),"loopback listener accepted a child connection")?;
    let grandpid: D=report.lines().find_map(|l|l.strip_prefix("grandchild_pid="))
        .ok_or_else(||io::Error::other("grandchild pid missing"))?.parse().map_err(|_|io::Error::other("bad pid"))?;
    let grand=handle(unsafe{OpenProcess(0x00100000|0x1000,0,grandpid)},"grandchild handle")?;
    require(in_job(grand.0,job.0)?,"grandchild not in job")?;
    require(unsafe{WaitForSingleObject(grand.0,0)}==258,"grandchild not live")?;
    drop(job);
    require(unsafe{WaitForSingleObject(child.0,5000)}==0,"child survived job close")?;
    require(unsafe{WaitForSingleObject(grand.0,5000)}==0,"grandchild survived job close")?;
    println!("PASS actual zero-capability AppContainer; staged read and private workspace write; sibling read/write denied; loopback denied; no parent env tripwire; process limit 2; live child and descendant terminated on job close");
    Ok(())
}
fn host(root:&Path,name:&str)->io::Result<()> {
    require(token_flag(20)?==0,"refuse elevated OS token")?;
    require(name.starts_with("CSQA-")&&name.len()==37&&name[5..].bytes().all(|c|c.is_ascii_hexdigit()),"invalid disposable profile name")?;
    require(root.file_name().and_then(|s|s.to_str())==Some("cs-os-boundary-fixture-20270101"),"invalid fixture root")?;
    let ws=root.join("workspace"); fs::create_dir(&ws)?;
    fs::create_dir(root.join("private"))?;
    fs::write(ws.join("read.txt"),"synthetic-allow")?;
    fs::write(root.join("private/canary.txt"),"synthetic-deny")?;
    let w=wide(name);let mut sid=null_mut();
    let hr=unsafe{CreateAppContainerProfile(w.as_ptr(),w.as_ptr(),w.as_ptr(),null_mut(),0,&mut sid)};
    if hr!=0{return Err(io::Error::other(format!("CreateAppContainerProfile HRESULT=0x{:08x}",hr as u32)))}
    println!("Created disposable profile");
    let owned_profile=sid_text(sid).and_then(|s|profile_path(&s)).ok();
    let result=std::panic::catch_unwind(||trial(root,sid)).unwrap_or_else(|_|Err(io::Error::other("synthetic probe panicked")));
    unsafe{FreeSid(sid)};
    let mut deleted=false;
    for _ in 0..10 {
        let hr=unsafe{DeleteAppContainerProfile(w.as_ptr())};
        if hr==0{deleted=true;break}
        println!("Profile cleanup retry HRESULT=0x{:08x}",hr as u32);
        thread::sleep(Duration::from_millis(250));
    }
    require(deleted,"disposable profile deletion did not succeed")?;
    println!("Deleted disposable profile");
    if let Some(path)=owned_profile {
        require(!path.exists(),"profile directory still exists after deletion")?;
        println!("Verified nonce profile directory absent");
    }
    result
}
fn main() {
    let args:Vec<String>=std::env::args().collect();
    let result=match args.get(1).map(String::as_str) {
        Some("--child") if args.len()==5 => {
            let root=Path::new(&args[2]);let ws=Path::new(&args[3]);
            let res=std::panic::catch_unwind(||child(root,ws,args[4].parse().unwrap()))
                .unwrap_or_else(|_|Err(io::Error::other("child probe failed")));
            if let Err(ref err)=res {let _=fs::write(ws.join("error.txt"),err.to_string());}
            res
        },
        Some("--grandchild") if args.len()==3 => (||{
            require(token_flag(29)?==1,"grandchild not AppContainer")?;
            fs::write(Path::new(&args[2]).join("grandchild.txt"),"appcontainer=1")?;
            thread::sleep(Duration::from_secs(30));Ok(())
        })(),
        Some("--excess") if args.len()==3 => fs::write(Path::new(&args[2]).join("excess.txt"),"unexpected"),
        Some("--host") if args.len()==4 => host(Path::new(&args[2]),&args[3]),
        _=>Err(io::Error::other("invalid arguments"))
    };
    if let Err(err)=result { eprintln!("FAIL {err}");std::process::exit(1); }
}
