// Windows-only synthetic preview. No real vendor CLI or account access.
use std::{ffi::{c_void, OsStr}, os::windows::{ffi::OsStrExt, process::CommandExt},
    path::{Path,PathBuf}, fs, io, mem::{size_of,zeroed}, ptr::{null,null_mut},
    process::Command, thread, time::{Duration,Instant}, sync::{Arc,atomic::{AtomicBool,Ordering}},io::{Read,Write},os::windows::{fs::{MetadataExt,OpenOptionsExt},io::AsRawHandle},process::Stdio};
type H=*mut c_void;
type D=u32;
#[repr(C)] struct SecurityAttrs { len:D, descriptor:H, inherit:i32 }
#[repr(C)] struct FileInfo { attrs:D, times:[D;6], volume:D, size_hi:D, size_lo:D, links:D, index_hi:D, index_lo:D }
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
    fn GetStdHandle(kind:D)->H;
    fn DuplicateHandle(from:H,handle:H,to:H,dup:*mut H,access:D,inherit:i32,options:D)->i32;
    fn CreatePipe(read:*mut H,write:*mut H,attrs:*mut SecurityAttrs,size:D)->i32;
    fn GetFileInformationByHandle(file:H,info:*mut FileInfo)->i32;
    fn SetFileInformationByHandle(file:H,kind:D,info:H,size:D)->i32;
    fn TerminateProcess(h:H,code:D)->i32;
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
    fn GetProcessTimes(process:H,creation:*mut u64,exit:*mut u64,kernel:*mut u64,user:*mut u64)->i32;
    fn OpenProcess(access:D,inherit:i32,pid:D)->H;
    fn ResumeThread(thread:H)->D;
    fn WaitForSingleObject(h:H,ms:D)->D;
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
        InitializeProcThreadAttributeList(null_mut(),3,0,&mut size);
        if size==0{return Err(io::Error::last_os_error())}
        let mut mem=vec![0usize;size.div_ceil(size_of::<usize>())];
        let raw=mem.as_mut_ptr().cast();
        check(InitializeProcThreadAttributeList(raw,3,0,&mut size),"attribute list")?;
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
        .arg(path).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(0x08000000).status()?;
    require(status.success(),"fixture ACL failed")
}
fn quoted(p:&Path)->String{format!("\"{}\"",p.display())}
fn profile_path(sid:&str)->io::Result<PathBuf>{unsafe{
        let mut ptr=null_mut();
        let hr=GetAppContainerFolderPath(wide(&sid).as_ptr(),&mut ptr);
        if hr!=0||ptr.is_null(){return Err(io::Error::other(format!("profile path HRESULT={hr:#x}")))}
        let mut len=0;while *ptr.add(len)!=0 {len+=1}
        let path=PathBuf::from(String::from_utf16_lossy(std::slice::from_raw_parts(ptr,len)));
        CoTaskMemFree(ptr.cast());Ok(path)
}}

const APPROVED: &[u8]=b"CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n";
const PRIVATE: &[u8]=b"CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n";
const RESULT: &[u8]=b"SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n";
const WAIT_OBJECT_0:D=0;
const WAIT_TIMEOUT:D=258;
const BAD_ATTR:D=0x400;

fn plain_components(path:&Path)->io::Result<()>{
    require(path.is_absolute(),"absolute fixture path required")?;
    require(!path.components().any(|c|matches!(c,std::path::Component::ParentDir|std::path::Component::CurDir)),"invalid fixture path")?;
    let mut cur=Some(path);
    while let Some(p)=cur {
        let m=fs::symlink_metadata(p)?;
        require(m.file_attributes()&BAD_ATTR==0&&!m.file_type().is_symlink(),"reparse component denied")?;
        cur=p.parent();
    }
    Ok(())
}
// Pin the directory chain from the drive root downward, denying both reparse
// attributes and rename/delete sharing while the fixture performs native I/O.
fn lock_directory_chain(path:&Path)->io::Result<Vec<fs::File>>{
    use std::path::{Component,Prefix};
    require(matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_))),"local drive path required")?;
    let mut chain:Vec<&Path>=path.ancestors().collect();chain.reverse();
    let mut locks=Vec::new();
    for p in chain{
        if p.parent().is_none()&&!p.has_root(){continue}
        let f=fs::OpenOptions::new().access_mode(0x80).share_mode(3).custom_flags(0x02200000).open(p)?;
        let mut info:FileInfo=unsafe{zeroed()};
        unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut info),"directory identity")?;}
        require(info.attrs&0x10!=0&&info.attrs&BAD_ATTR==0,"directory reparse denied")?;
        locks.push(f);
    }
    Ok(locks)
}
fn exact_file(path:&Path,max:u64)->io::Result<Vec<u8>>{
    plain_components(path)?;
    let f=fs::OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(path)?;
    let mut info:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut info),"file identity")?;}
    let size=(u64::from(info.size_hi)<<32)|u64::from(info.size_lo);
    require(info.attrs&BAD_ATTR==0&&info.attrs&0x10==0&&info.links==1&&size>0&&size<=max,"file identity rejected")?;
    let mut data=Vec::with_capacity(size as usize);
    f.take(max+1).read_to_end(&mut data)?;
    require(data.len() as u64==size,"file changed while reading")?;Ok(data)
}
fn mark_delete(file:&fs::File)->io::Result<()>{
    let mut disposition:i32=1;
    unsafe{check(SetFileInformationByHandle(file.as_raw_handle().cast(),4,(&mut disposition as *mut i32).cast(),4),"owned file deletion")}
}
// Open the newly created object with DELETE access and no sharing. If writing or
// syncing fails, mark that exact handle for deletion before close, never unlink
// by a path that may now point at somebody else's file.
fn create_new_with(path:&Path,write:impl FnOnce(&mut fs::File)->io::Result<()>)->io::Result<()>{
    let mut file=fs::OpenOptions::new().write(true).access_mode(0x40010000).share_mode(0).create_new(true).open(path)?;
    match write(&mut file).and_then(|()|file.sync_all()){
        Ok(())=>Ok(()),
        Err(e)=>{mark_delete(&file).map_err(|_|io::Error::other("write failed; owned file cleanup unconfirmed"))?;drop(file);Err(e)}
    }
}
fn create_new(path:&Path,bytes:&[u8])->io::Result<()>{create_new_with(path,|file|file.write_all(bytes))}
fn root_shape(root:&Path)->io::Result<()>{
    require(root.is_absolute()&&root.file_name().and_then(|x|x.to_str())==Some("workspace"),"invalid fixture workspace")?;
    let parent=root.parent().ok_or_else(||io::Error::other("missing preview root"))?;
    require(parent.file_name().and_then(|x|x.to_str()).map(|n|n.starts_with("cs-operation-preview-")||n.starts_with("cs-operation-http-")).unwrap_or(false),"outside isolated preview")?;
    require(!root.components().any(|c|matches!(c,std::path::Component::ParentDir|std::path::Component::CurDir)),"invalid fixture path")?;
    Ok(())
}
fn validate_root(root:&Path)->io::Result<()>{
    root_shape(root)?;
    plain_components(root)?;
    require(root.is_dir(),"invalid fixture workspace")?;
    require(exact_file(&root.join("fixture-input.txt"),4096)?==APPROVED,"input scope mismatch")?;
    require(exact_file(&root.join("fixture-private.txt"),4096)?==PRIVATE,"private canary mismatch")?;
    Ok(())
}
fn emit(line:&str)->io::Result<()>{
    let out=io::stdout();let mut w=out.lock();
    writeln!(w,"{line}")?;w.flush()
}
fn run_child(stage:&Path,profile:&Path,private:&Path,selected:&[String])->io::Result<()>{

    require(token_flag(29)?==1&&capability_count()?==0,"child is not zero-capability AppContainer")?;
    child_selected(stage,selected)?;
    require(std::env::var_os("CS_SECRET_CANARY").is_none(),"inherited parent variable")?;
    require(fs::read(stage.join("approved.txt"))?==APPROVED,"staged input mismatch")?;
    require(fs::read(private).is_err_and(|e|e.kind()==io::ErrorKind::PermissionDenied),"private read not denied")?;
    require(fs::write(private,b"forbidden").is_err_and(|e|e.kind()==io::ErrorKind::PermissionDenied),"private write not denied")?;
    fs::create_dir(profile)?;
    create_new(&profile.join("result.txt"),RESULT)?;
    emit(r#"{"event":"init"}"#)?;
    emit(r#"{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","step_index":1}}"#)?;
    thread::sleep(Duration::from_millis(450));
    emit(r#"{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"这是固定合成回答。"}}"#)?;
    thread::sleep(Duration::from_millis(450));
    emit(r#"{"event":"step_update","step_update":{"step_type":"tool","state":"DONE","step_index":1}}"#)?;
    thread::sleep(Duration::from_millis(450));
    emit(r#"{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"没有调用真实模型。"}} "#.trim_end())?;
    thread::sleep(Duration::from_millis(450));
    eprintln!("SYNTHETIC_PRIVATE_STDERR_CANARY");
    // Only the trusted host emits final success, after process and profile cleanup.
    Ok(())
}
fn duplicate_std(kind:D)->io::Result<Handle>{unsafe{
    let src=GetStdHandle(kind);
    require(!src.is_null()&&src as isize != -1,"missing output pipe")?;
    let mut dst=null_mut();let me=GetCurrentProcess();
    check(DuplicateHandle(me,src,me,&mut dst,0,1,2),"duplicate exact pipe")?;
    handle(dst,"output pipe")
}}
fn empty_stdin()->io::Result<Handle>{unsafe{
    let mut attrs=SecurityAttrs{len:size_of::<SecurityAttrs>() as D,descriptor:null_mut(),inherit:1};
    let mut rd=null_mut();let mut wr=null_mut();
    check(CreatePipe(&mut rd,&mut wr,&mut attrs,0),"empty child stdin pipe")?;
    let read=handle(rd,"read pipe")?;let write=handle(wr,"write pipe")?;
    drop(write);Ok(read)
}}
fn child_environment(profile:&Path)->io::Result<Vec<u16>>{
    let system=std::env::var("SystemRoot").map_err(|_|io::Error::other("no SystemRoot"))?;
    let home=profile.display().to_string();
    let drive=home.get(..2).ok_or_else(||io::Error::other("profile drive"))?;
    let homedir=home.get(2..).ok_or_else(||io::Error::other("profile path"))?;
    let sysdrive=system.get(..2).ok_or_else(||io::Error::other("system drive"))?;
    let mut vars=vec![format!("APPDATA={home}"),format!("HOMEDRIVE={drive}"),format!("HOMEPATH={homedir}"),
        format!("LOCALAPPDATA={home}"),format!("PATH={system}\\System32"),format!("SystemDrive={sysdrive}"),
        format!("SystemRoot={system}"),format!("TEMP={home}"),format!("TMP={home}"),
        "USERNAME=CSQA".to_string(),"USERDOMAIN=CSQA".to_string(),format!("USERPROFILE={home}"),format!("WINDIR={system}")];
    vars.sort_by_key(|v|v.to_ascii_uppercase());
    Ok(vars.iter().flat_map(|s|wide(s)).chain(Some(0)).collect())
}
fn launch(stage:&Path,exe:&Path,profile:&Path,private:&Path,sid:H,cancel:&AtomicBool,selected:&[Selected],receipt:Option<&fs::File>)->io::Result<Vec<u8>>{
    let child_ws=profile.join("cs-operation-workspace");
    require(!child_ws.exists(),"private output already exists")?;
    let job=handle(unsafe{CreateJobObjectW(null_mut(),null())},"job")?;
    let mut limits:JobExt=unsafe{zeroed()};
    limits.basic.flags=0x2000|0x8;limits.basic.active=1;
    unsafe{check(SetInformationJobObject(job.0,9,(&mut limits as *mut JobExt).cast(),size_of::<JobExt>() as D),"job limits")?;}
    let out=duplicate_std((-11i32) as D)?;let err=duplicate_std((-12i32) as D)?;
    let input=empty_stdin()?;
    let mut caps=SecurityCaps{sid,capabilities:null_mut(),count:0,reserved:0};
    let attr=Attr::new()?;
    attr.set(0x00020009,&mut caps)?;
    let mut jobs=[job.0];attr.set(0x0002000d,&mut jobs)?;
    let mut handles=[input.0,out.0,err.0];attr.set(0x00020002,&mut handles)?;
    let mut si:StartupEx=unsafe{zeroed()};
    si.startup.size=size_of::<StartupEx>() as D;si.list=attr.raw;
    si.startup.flags=0x100;si.startup.stdin=input.0;si.startup.stdout=out.0;si.startup.stderr=err.0;
    let mut pi:ProcessInfo=unsafe{zeroed()};
    let mut command=format!("{} --cli-os-operation-fixture-child {} {} {}",quoted(exe),quoted(stage),quoted(&child_ws),quoted(private));
    for (i,s) in selected.iter().enumerate(){command.push_str(&format!(" selected-{i}.input {} {}",quoted(&s.source),s.hash));}
    let mut line=wide(command);
    let cwd=wide(stage);let app=wide(exe);let mut env=child_environment(profile)?;
    require(!cancel.load(Ordering::SeqCst),"cancelled before launch")?;
    unsafe{check(CreateProcessW(app.as_ptr(),line.as_mut_ptr(),null_mut(),null_mut(),1,
        0x00080000|0x00000400|0x08000000|0x00000004,env.as_mut_ptr().cast(),cwd.as_ptr(),&mut si.startup,&mut pi),"AppContainer fixture creation")?;}
    let child=handle(pi.process,"child process")?;let _thread=handle(pi.thread,"thread")?;
    let mut in_job=0;
    if unsafe{IsProcessInJob(child.0,job.0,&mut in_job)}==0||in_job==0 {
        unsafe{TerminateProcess(child.0,2);WaitForSingleObject(child.0,5000);}
        return Err(io::Error::other("job membership failed"))
    }
    let ready=(||->io::Result<()>{
        if let Some(r)=receipt{
            let(mut c,mut e,mut k,mut u)=(0u64,0u64,0u64,0u64);
            unsafe{check(GetProcessTimes(child.0,&mut c,&mut e,&mut k,&mut u),"child creation identity")?;}
            require(c!=0&&pi.pid!=0,"invalid child identity")?;
            receipt_append(r,&format!("child|{}|{c:016x}\n",pi.pid))?;
        }
        require(!cancel.load(Ordering::SeqCst),"cancelled before resume")?;
        require(unsafe{ResumeThread(_thread.0)}==1,"child resume failed")
    })();
    if let Err(e)=ready{drop(job);require(unsafe{WaitForSingleObject(child.0,5000)}==WAIT_OBJECT_0,"suspended child close unconfirmed")?;return Err(e)}
    drop(attr);drop(input);drop(out);drop(err);
    let deadline=Instant::now()+Duration::from_secs(20);
    loop {
        let state=unsafe{WaitForSingleObject(child.0,100)};
        if cancel.load(Ordering::SeqCst)||Instant::now()>deadline {
            drop(job);
            require(unsafe{WaitForSingleObject(child.0,5000)}==WAIT_OBJECT_0,"job cancellation did not stop child")?;
            eprintln!("CS_OS_FIXTURE_CANCELLED_AND_JOINED");
            return Err(io::Error::other("fixture cancelled or timed out"))
        }
        if state==WAIT_OBJECT_0 {break}
        if state!=WAIT_TIMEOUT {drop(job);let _=unsafe{WaitForSingleObject(child.0,5000)};return Err(io::Error::other("wait failed"))}
    }
    let mut code=1;unsafe{check(GetExitCodeProcess(child.0,&mut code),"exit status")?;}
    drop(job);
    require(code==0,"AppContainer fixture failed")?;
    let _output_locks=lock_directory_chain(&child_ws)?;
    let raw=exact_file(&child_ws.join("result.txt"),4096)?;
    require(raw==RESULT,"private fixture output missing")?;
    require(exact_file(private,4096)?==PRIVATE,"private canary modified")?;
    Ok(raw)
}
struct StageObject { name:String,pin:String,sha:String,size:u64 }
fn stage_copy(stage:&Path,name:&str,bytes:&[u8],objects:&mut Vec<StageObject>,receipt:Option<&fs::File>)->io::Result<()>{
    let mut pin=String::new();
    create_new_with(&stage.join(name),|file|{file.write_all(bytes)?;pin=file_pin(file)?;Ok(())})?;
    let sha=sha256(bytes)?;
    objects.push(StageObject{name:name.to_string(),pin,sha,size:bytes.len() as u64});
    let obj=objects.last().unwrap();
    if let Some(r)=receipt{receipt_append(r,&format!("stage-file|{}|{}|{}|{}\n",obj.name,obj.pin,obj.sha,obj.size))?;}
    Ok(())
}
fn remove_stage(stage:&Path,stage_pin:&str,objects:&[StageObject])->io::Result<()>{
    let locks=lock_directory_chain(stage)?;
    require(file_pin(locks.last().ok_or_else(||io::Error::other("missing stage identity"))?)?==stage_pin,"stage object changed")?;
    let actual:std::collections::HashSet<String>=fs::read_dir(stage)?.map(|e|e.map(|e|e.file_name().to_string_lossy().into_owned())).collect::<Result<_,_>>()?;
    require(actual.len()==objects.len()&&objects.iter().all(|o|actual.contains(&o.name)),"unknown or missing stage object")?;
    let mut handles=Vec::new();
    for obj in objects {
        let p=stage.join(&obj.name);
        let f=fs::OpenOptions::new().read(true).access_mode(0x80010000).share_mode(0).custom_flags(0x00200000).open(&p)?;
        let mut info:FileInfo=unsafe{zeroed()};
        unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut info),"stage file identity")?;}
        let size=(u64::from(info.size_hi)<<32)|u64::from(info.size_lo);
        require(info.attrs&(BAD_ATTR|0x10|0x40)==0&&info.links==1&&size==obj.size&&file_pin(&f)?==obj.pin,"stage file object changed")?;
        let mut raw=Vec::new();(&f).take(obj.size+1).read_to_end(&mut raw)?;
        require(raw.len() as u64==obj.size&&sha256(&raw)?==obj.sha,"stage file bytes changed")?;
        handles.push(f);
    }
    for f in &handles{mark_delete(f)?;}
    drop(handles);drop(locks);
    // No recursive deletion; only the original empty directory may be retired.
    let dir=fs::OpenOptions::new().access_mode(0x00010080).share_mode(0).custom_flags(0x02200000).open(stage)?;
    let mut info:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(dir.as_raw_handle().cast(),&mut info),"stage directory identity")?;}
    require(info.attrs&0x10!=0&&info.attrs&BAD_ATTR==0&&file_pin(&dir)?==stage_pin,"stage directory changed")?;
    mark_delete(&dir)?;drop(dir);
    require(matches!(fs::symlink_metadata(stage),Err(e) if e.kind()==io::ErrorKind::NotFound),"stage cleanup unconfirmed")
}
// Synthetic-only durable custody receipt. Exclusive while native helper is live.
// A torn record cannot approve another run or authorize cleanup.
fn file_pin(f:&fs::File)->io::Result<String>{
    let mut i:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut i),"receipt identity")?;}
    Ok(format!("{:08x}{:08x}{:08x}{:08x}{:08x}",i.volume,i.index_hi,i.index_lo,i.times[0],i.times[1]))
}
fn run_receipt_head(root:&Path,n:&str,run:&str,manifest:&str)->io::Result<String>{
    let locks=lock_directory_chain(root)?;
    let root_pin=sha256(format!("{}|{}",root.display(),file_pin(locks.last().ok_or_else(||io::Error::other("missing root pin"))?)?).as_bytes())?;
    let helper=sha256(&exact_file(&std::env::current_exe()?,64*1024*1024)?)?;
    Ok(format!("CSQA_RECEIPT_V1|{root_pin}|{helper}|{n}|{run}|{manifest}\n"))
}
fn receipt_path(root:&Path,n:&str)->PathBuf{root.join(format!("cs-run-receipt-{n}.txt"))}
fn receipt_append(mut f:&fs::File,line:&str)->io::Result<()>{
    f.write_all(line.as_bytes())?;f.sync_all()
}
fn receipt_start(root:&Path,n:&str,run:&str,selected:&[Selected])->io::Result<fs::File>{
    let digest=sha256(selected.iter().map(|s|s.proof.as_str()).collect::<Vec<_>>().join("\n").as_bytes())?;
    let head=run_receipt_head(root,n,run,&digest)?;
    let f=fs::OpenOptions::new().read(true).write(true).share_mode(0).create_new(true).open(receipt_path(root,n))?;
    receipt_append(&f,&head)?;Ok(f)
}
// Never enumerate or delete unconfirmed profile/stage objects. Only a retired
// run may remove the exact single-link output object recorded by its helper.
struct RunReceipt { _lock:fs::File, retired:bool, output:Option<String>,run:String,stage:Option<String>,objects:Vec<StageObject>,child:Option<(D,u64)>,profile_retired:bool,stage_recovered:bool }
fn open_run_receipt(root:&Path,n:&str)->io::Result<RunReceipt>{
    root_shape(root)?;let _locks=lock_directory_chain(root)?;validate_root(root)?;
    require(token_flag(20)?==0&&token_flag(29)?==0&&valid_nonce(n),"invalid receipt scope")?;
    let f=fs::OpenOptions::new().read(true).write(true).share_mode(0).custom_flags(0x00200000).open(receipt_path(root,n))?;
    let mut i:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut i),"receipt file identity")?;}
    require(i.attrs&(BAD_ATTR|0x10|0x40)==0&&i.links==1&&i.size_hi==0&&i.size_lo<=4096,"receipt file rejected")?;
    let mut body=String::new();(&f).take(4097).read_to_string(&mut body)?;
    require(body.ends_with('\n')&&body.len()==i.size_lo as usize,"receipt torn")?;
    let lines:Vec<_>=body.lines().collect();
    let fields:Vec<_>=lines.first().ok_or_else(||io::Error::other("receipt absent"))?.split('|').collect();
    require(fields.len()==6&&fields[0]=="CSQA_RECEIPT_V1"&&fields[3]==n&&valid_nonce(fields[4])&&
        fields[5].len()==64&&fields[5].bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase()),"receipt header rejected")?;
    require(format!("{}\n",lines[0])==run_receipt_head(root,n,fields[4],fields[5])?,"receipt scope changed")?;
    let mut r=RunReceipt{_lock:f,retired:false,output:None,run:fields[4].to_string(),stage:None,objects:Vec::new(),child:None,profile_retired:false,stage_recovered:false};
    if lines.len()==1{return Ok(r)}
    fn hex(x:&str,n:usize)->bool{x.len()==n&&x.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase())}
    let mut pos=1;
    if let Some(stage)=lines.get(pos).and_then(|l|l.strip_prefix("stage|")){
        require(hex(stage,40),"stage receipt rejected")?;r.stage=Some(stage.to_string());pos+=1;
        let mut seen=std::collections::HashSet::new();
        while let Some(obj)=lines.get(pos).and_then(|l|l.strip_prefix("stage-file|")){
            let v:Vec<_>=obj.split('|').collect();
            require(v.len()==4,"stage file receipt fields rejected")?;
            let size=v[3].parse::<u64>().map_err(|_|io::Error::other("stage size rejected"))?;
            let (valid_name,limit)=match v[0]{
                "ContentStudio.exe"=>(true,64*1024*1024),
                "approved.txt"=>(true,4096),
                "selected-0.input"|"selected-1.input"|"selected-2.input"|"selected-3.input"=>(true,65536),
                _=>(false,0)
            };
            require(valid_name&&size>0&&size<=limit&&seen.insert(v[0])&&hex(v[1],40)&&hex(v[2],64),"stage file receipt rejected")?;
            r.objects.push(StageObject{name:v[0].to_string(),pin:v[1].to_string(),sha:v[2].to_string(),size});pos+=1;
        }
        if let Some(profile)=lines.get(pos).and_then(|l|l.strip_prefix("profile|")){
            let v:Vec<_>=profile.split('|').collect();
            require(v.len()==2&&v[0].starts_with("S-1-15-2-")&&v[0].len()<=256&&v[0][2..].bytes().all(|b|b.is_ascii_digit()||b==b'-')&&hex(v[1],64),"profile receipt rejected")?;
            pos+=1;
            if let Some(child)=lines.get(pos).and_then(|l|l.strip_prefix("child|")){
                let v:Vec<_>=child.split('|').collect();
                require(v.len()==2&&v[0].parse::<u32>().is_ok_and(|p|p>0)&&hex(v[1],16),"child receipt rejected")?;
                let c=u64::from_str_radix(v[1],16).map_err(|_|io::Error::other("child creation identity rejected"))?;
                require(c!=0,"child creation identity zero")?;
                r.child=Some((v[0].parse::<D>().unwrap(),c));pos+=1;
            }
            if lines.get(pos)==Some(&"profile-retired"){r.profile_retired=true;pos+=1;}
        }
    }
    if lines.len()==pos{return Ok(r)}
    if lines[pos]=="stage-recovered"{
        require(r.profile_retired&&r.child.is_some()&&r.stage.is_some()&&lines.len()==pos+1,"invalid stage recovery receipt")?;
        r.stage_recovered=true;return Ok(r)
    }
    require(lines[pos]=="retired"&&(lines.len()==pos+1||lines.len()==pos+2),"receipt phase rejected")?;
    r.retired=true;
    if lines.len()==pos+2{
        let pin=lines[pos+1].strip_prefix("output|").ok_or_else(||io::Error::other("receipt output rejected"))?;
        require(hex(pin,40),"receipt output identity rejected")?;r.output=Some(pin.to_string());
    }
    Ok(r)
}
// An exact recorded child identity, not PID alone. No termination and no
// enumeration: an inaccessible process is unconfirmed, and an active original
// process prevents recovery. A reused PID differs in creation time.
fn child_dead(pid:D,creation:u64)->io::Result<bool>{
    let raw=unsafe{OpenProcess(0x00100000|0x1000,0,pid)};
    if raw.is_null(){
        let e=io::Error::last_os_error();
        return if e.raw_os_error()==Some(87){Ok(true)}else{Err(e)}
    }
    let child=handle(raw,"recorded child identity")?;
    let(mut c,mut e,mut k,mut u)=(0u64,0u64,0u64,0u64);
    unsafe{check(GetProcessTimes(child.0,&mut c,&mut e,&mut k,&mut u),"recorded child time")?;}
    require(c!=0,"recorded process identity unavailable")?;
    Ok(c!=creation||unsafe{WaitForSingleObject(child.0,0)}==WAIT_OBJECT_0)
}
// Validate the exact recorded file object and bytes under an already opened
// native handle. Its sharing mode must prevent replacement or mutation.
fn pinned_output_bytes(file:&fs::File,pin:&str)->io::Result<Vec<u8>>{
    let mut o:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(file.as_raw_handle().cast(),&mut o),"quarantine identity")?;}
    require(o.attrs&(BAD_ATTR|0x10|0x40)==0&&o.links==1&&o.size_hi==0&&o.size_lo as usize==RESULT.len()&&file_pin(file)?==pin,"quarantine object changed")?;
    let mut raw=Vec::new();file.take(4097).read_to_end(&mut raw)?;
    require(raw==RESULT,"quarantine bytes changed")?;
    Ok(raw)
}
fn cleanup_pinned_output(root:&Path,n:&str,pin:&str)->io::Result<&'static str>{
    let target=quarantine(root,n);
    let file=match fs::OpenOptions::new().read(true).access_mode(0x80010000).share_mode(0).custom_flags(0x00200000).open(&target){
        Ok(f)=>f,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok("retired_output_absent"),Err(e)=>return Err(e)
    };
    pinned_output_bytes(&file,pin)?;
    mark_delete(&file)?;drop(file);
    require(matches!(fs::symlink_metadata(&target),Err(e) if e.kind()==io::ErrorKind::NotFound),"quarantine cleanup unconfirmed")?;
    Ok("retired_output_cleaned")
}
fn recover_receipt(root:&Path,n:&str)->io::Result<&'static str>{
    root_shape(root)?;let _locks=lock_directory_chain(root)?;
    let r=open_run_receipt(root,n)?;
    if !r.retired{
        if r.stage_recovered{
            let old_stage=root.join(format!("cs-os-job-{}",r.run));
            return if matches!(fs::symlink_metadata(quarantine(root,n)),Err(e) if e.kind()==io::ErrorKind::NotFound)&&matches!(fs::symlink_metadata(old_stage),Err(e) if e.kind()==io::ErrorKind::NotFound){Ok("stage_recovered_no_output")}else{Ok("cleanup_pending_unknown")}
        }
        // Only recover a stage when this exact helper has already durably
        // confirmed the private profile removed, and the recorded child is
        // independently no longer alive. Never delete an OS profile here.
        if r.profile_retired {
            if let (Some(pin),Some((pid,creation)))=(r.stage.as_ref(),r.child){
                let stage=root.join(format!("cs-os-job-{}",r.run));
                if r.objects.len()>=2&&child_dead(pid,creation)?&&matches!(fs::symlink_metadata(quarantine(root,n)),Err(e) if e.kind()==io::ErrorKind::NotFound){
                    remove_stage(&stage,pin,&r.objects)?;
                    receipt_append(&r._lock,"stage-recovered\n")?;
                    return Ok("stage_recovered_no_output")
                }
            }
        }
        return Ok("cleanup_pending_unknown")
    }
    if let Some(pin)=r.output.as_ref(){return cleanup_pinned_output(root,n,pin)}
    match fs::symlink_metadata(quarantine(root,n)){
        Err(e) if e.kind()==io::ErrorKind::NotFound=>Ok("retired_no_output"),
        _=>Ok("cleanup_pending_unknown"),
    }
}
pub fn recover(args:&[String])->i32{
    if args.len()!=2{return 2}
    match recover_receipt(Path::new(&args[0]),&args[1]){
        Ok(state)=>{println!("{state}");0},Err(_)=>{eprintln!("Synthetic recovery unavailable; retain receipt and objects");2}
    }
}

fn host(root:&Path,nonce:Option<&str>,selected:&[Selected])->io::Result<()> {
    require(token_flag(20)?==0&&token_flag(29)?==0,"nonordinary host refused")?;
    root_shape(root)?;
    let _root_locks=lock_directory_chain(root)?;
    validate_root(root)?;
    if let Some(n)=nonce {require(valid_nonce(n)&& !quarantine(root,n).exists(),"invalid output scope")?;}
    let random=crate::bridge_token()?;
    let name=format!("CSQA-{}",&random[..32]);let stage=root.join(format!("cs-os-job-{}",&random[..32]));
    let receipt=nonce.map(|n|receipt_start(root,n,&random[..32],selected)).transpose()?;
    let mut profile_pending=false;
    // Accept cancellation or EOF from the trusted Node host; no command strings.
    let cancel=Arc::new(AtomicBool::new(false));let flag=cancel.clone();
    thread::spawn(move||{let mut buf=[0u8;1];let _=io::stdin().read(&mut buf);flag.store(true,Ordering::SeqCst);});
    fs::create_dir(&stage)?;
    let stage_pin={let l=lock_directory_chain(&stage)?;file_pin(l.last().ok_or_else(||io::Error::other("missing stage pin"))?)?};
    if let Some(r)=receipt.as_ref(){receipt_append(r,&format!("stage|{stage_pin}\n"))?;}
    let mut objects=Vec::new();
    let result=(||{
        let exe=stage.join("ContentStudio.exe");
        let own=std::env::current_exe()?;
        require(own.file_name().and_then(|x|x.to_str()).map(|x|x.eq_ignore_ascii_case("ContentStudio.exe")).unwrap_or(false),"unexpected trusted helper")?;
        stage_copy(&stage,"ContentStudio.exe",&exact_file(&own,64*1024*1024)?,&mut objects,receipt.as_ref())?;
        // Copy only the exact bound fixture, no directory scan or user file export.
        stage_copy(&stage,"approved.txt",&exact_file(&root.join("fixture-input.txt"),4096)?,&mut objects,receipt.as_ref())?;
        require(exact_file(&stage.join("approved.txt"),4096)?==APPROVED,"staged bytes drifted")?;
        for (i,s) in selected.iter().enumerate(){let name=format!("selected-{i}.input");let p=stage.join(&name);stage_copy(&stage,&name,&s.bytes,&mut objects,receipt.as_ref())?;require(sha256(&exact_file(&p,65536)?)?==s.hash,"selected snapshot drifted")?;}
        require(!cancel.load(Ordering::SeqCst),"cancelled before profile")?;
        let w=wide(&name);let mut sid=null_mut();
        profile_pending=true;
        let hr=unsafe{CreateAppContainerProfile(w.as_ptr(),w.as_ptr(),w.as_ptr(),null_mut(),0,&mut sid)};
        if hr!=0{return Err(io::Error::other(format!("profile HRESULT {hr:#x}")))}
        let profile=sid_text(sid).and_then(|s|profile_path(&s)).ok();
        let run=std::panic::catch_unwind(||->io::Result<Vec<u8>>{
            let profile=profile.as_ref().ok_or_else(||io::Error::other("profile location unavailable"))?;
            require(profile.is_absolute()&&profile.is_dir(),"invalid profile location")?;
            let text=sid_text(sid)?;
            if let Some(r)=receipt.as_ref(){let l=lock_directory_chain(profile)?;let pin=sha256(format!("{}|{}",profile.display(),file_pin(l.last().ok_or_else(||io::Error::other("missing profile pin"))?)?).as_bytes())?;receipt_append(r,&format!("profile|{text}|{pin}\n"))?;}
            acl(&stage,&["/grant",&format!("*{text}:RX")])?;
            acl(&exe,&["/grant",&format!("*{text}:RX")])?;
            acl(&stage.join("approved.txt"),&["/grant",&format!("*{text}:R")])?;
            for i in 0..selected.len(){acl(&stage.join(format!("selected-{i}.input")),&["/grant",&format!("*{text}:R")])?;}
            launch(&stage,&exe,profile,&root.join("fixture-private.txt"),sid,&cancel,selected,receipt.as_ref())
        }).unwrap_or_else(|_|Err(io::Error::other("fixture failed")));
        unsafe{FreeSid(sid)};
        let mut deleted=false;
        for _ in 0..12 {
            if unsafe{DeleteAppContainerProfile(w.as_ptr())}==0{deleted=true;break}
            thread::sleep(Duration::from_millis(250));
        }
        require(deleted,"profile cleanup failed")?;
        if let Some(ref p)=profile {require(matches!(fs::symlink_metadata(p),Err(e) if e.kind()==io::ErrorKind::NotFound),"profile removal unconfirmed")?;}
        profile_pending=profile.is_none();
        if !profile_pending{if let Some(r)=receipt.as_ref(){receipt_append(r,"profile-retired\n")?;}}
        eprintln!("CS_OS_FIXTURE_PROFILE_REMOVED");
        if !profile_pending&&nonce.is_some()&&root.parent().and_then(Path::file_name).and_then(OsStr::to_str).is_some_and(|n|n.starts_with("cs-operation-preview-stage-crash-"))&&std::env::var("CS_QA_STAGE_RECOVERY_PAUSE").as_deref()==Ok("synthetic-stage-recovery-probe-v1"){eprintln!("CS_OS_FIXTURE_STAGE_RECOVERY_PAUSE");thread::sleep(Duration::from_secs(8));}
        run
    })();
    let cleaned=remove_stage(&stage,&stage_pin,&objects);
    cleaned?;
    if let Some(r)=receipt.as_ref(){if !profile_pending{receipt_append(r,"retired\n")?;}}
    let raw=result?;
    require(!cancel.load(Ordering::SeqCst),"cancelled before receipt")?;
    if let Some(n)=nonce {
        let q=quarantine(root,n);
        let mut pin=String::new();
        create_new_with(&q,|file|{file.write_all(&raw)?;pin=file_pin(file)?;Ok(())})?;
        if let Some(r)=receipt.as_ref(){receipt_append(r,&format!("output|{pin}\n"))?;}
        if cancel.load(Ordering::SeqCst){
            cleanup_pinned_output(root,n,&pin)?;
            return Err(io::Error::other("cancelled before receipt"))
        }
    }
    emit(r#"{"event":"result","result":{"status":"SUCCESS","response":"这是固定合成回答。没有调用真实模型。","usage":{"input_tokens":7,"output_tokens":3}}}"#)
}
pub fn run(args:&[String],child:bool)->i32{
    let result=if child&&args.len()>=3 {
        run_child(Path::new(&args[0]),Path::new(&args[1]),Path::new(&args[2]),&args[3..])
    }else if !child&&(args.len()==1||args.len()==2) {
        host(Path::new(&args[0]),args.get(1).map(String::as_str),&[])
    }else{Err(io::Error::other("invalid isolated fixture arguments"))};
    if let Err(e)=result {eprintln!("Synthetic OS fixture failed: {e}");2}else{0}
}


// The first file exchange slice handles only the fixed synthetic result under
// the owned preview workspace. No user-selected arbitrary path or vendor output.
fn valid_nonce(n:&str)->bool{n.len()==32&&n.bytes().all(|b|b.is_ascii_digit()||matches!(b,b'a'..=b'f'))}
fn quarantine(root:&Path,n:&str)->PathBuf{root.join(format!("cs-output-{n}.txt"))}
fn destination(root:&Path,n:&str)->PathBuf{root.join(format!("cs-export-{n}.txt"))}
// Ordinary cleanup uses the same custody boundary as recovery. Before the
// first launch a missing receipt and absent source is a no-op, never a grant.
fn cleanup_quarantine(root:&Path,n:&str)->io::Result<()>{
    root_shape(root)?;let _locks=lock_directory_chain(root)?;
    require(token_flag(20)?==0&&token_flag(29)?==0&&valid_nonce(n),"invalid cleanup scope")?;
    validate_root(root)?;
    if matches!(fs::symlink_metadata(receipt_path(root,n)),Err(e) if e.kind()==io::ErrorKind::NotFound){
        return require(matches!(fs::symlink_metadata(quarantine(root,n)),Err(e) if e.kind()==io::ErrorKind::NotFound),"unowned quarantine");
    }
    require(matches!(recover_receipt(root,n)?,"retired_output_cleaned"|"retired_output_absent"|"retired_no_output"|"stage_recovered_no_output"),"cleanup pending unknown")
}
pub fn cleanup(args:&[String])->i32{
    if args.len()!=2{return 2}
    match cleanup_quarantine(Path::new(&args[0]),&args[1]){Ok(())=>0,Err(_)=>2}
}
// Receipt and source stay pinned during inspection, the native consent dialog,
// and the CREATE_NEW export. A receipt is custody proof, not user approval.
fn validate_exchange(root:&Path,n:&str)->io::Result<(RunReceipt,fs::File,Vec<u8>)>{
    require(token_flag(20)?==0&&token_flag(29)?==0&&valid_nonce(n),"invalid exchange scope")?;
    validate_root(root)?;
    let r=open_run_receipt(root,n)?;
    require(r.retired,"quarantine not retired")?;
    let pin=r.output.as_ref().ok_or_else(||io::Error::other("output receipt missing"))?;
    let file=fs::OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(quarantine(root,n))?;
    let raw=pinned_output_bytes(&file,pin)?;
    require(!destination(root,n).exists(),"destination conflict")?;
    Ok((r,file,raw))
}
fn export_fixture(root:&Path,n:&str)->io::Result<()>{
    root_shape(root)?;
    let _locks=lock_directory_chain(root)?;
    let (_receipt,_source,raw)=validate_exchange(root,n)?;
    create_new(&destination(root,n),&raw)?;
    require(exact_file(&destination(root,n),4096)?==raw,"export verification failed")
}
pub fn inspect_output(args:&[String])->i32{
    if args.len()!=2{return 2}
    let root=Path::new(&args[0]);
    match (|| {root_shape(root)?;let _locks=lock_directory_chain(root)?;validate_exchange(root,&args[1])?;Ok::<(),io::Error>(())})(){
        Ok(())=>0,Err(_)=>2
    }
}
fn confirm_export(root:&Path,n:&str)->io::Result<bool>{
    root_shape(root)?;
    let _locks=lock_directory_chain(root)?;
    let (_receipt,_source,raw)=validate_exchange(root,n)?;
    require(!root.display().to_string().chars().any(|c|c.is_control()),"invalid display path")?;
    #[link(name="user32")]
    extern "system" {fn MessageBoxW(hwnd:H,text:*const u16,caption:*const u16,kind:D)->i32;}
    let title=wide("ContentStudio - 合成文件导出确认");
    let text=wide(format!("仅导出本次合成预览结果？\n\n目标：{}\n大小：{} 字节\nSHA-256：fdf8bc44feb0dbf9f5c461d716580e810a184ab843eeb4059ec5134554986593\n不会覆盖既有文件。这是独立于执行授权的导出确认。\n不涉及真实用户或厂商文件。",destination(root,n).display(),raw.len()));
    // MB_YESNO + question + default No + foreground.
    Ok(unsafe{MessageBoxW(null_mut(),text.as_ptr(),title.as_ptr(),0x00000004|0x00000020|0x00000100|0x00010000)}==6)
}
pub fn exchange(args:&[String],confirm:bool)->i32{
    if args.len()!=2{return 2}
    let root=Path::new(&args[0]);let n=&args[1];
    if confirm {match confirm_export(root,n){Ok(true)=>0,_=>2}}
    else {match export_fixture(root,n){Ok(())=>0,Err(e)=>{eprintln!("Synthetic export unavailable: {e}");2}}}
}

// Separate synthetic import proof, never reachable from normal desktop/agent dispatch.
#[link(name="bcrypt")]
extern "system" {
    fn BCryptOpenAlgorithmProvider(h:*mut H,alg:*const u16,implementation:*const u16,flags:D)->i32;
    fn BCryptCloseAlgorithmProvider(h:H,flags:D)->i32;
    fn BCryptHash(h:H,secret:*const u8,secret_len:D,input:*const u8,input_len:D,output:*mut u8,output_len:D)->i32;
}
fn sha256(bytes:&[u8])->io::Result<String>{
    let mut h=null_mut();let mut digest=[0u8;32];
    let status=unsafe{BCryptOpenAlgorithmProvider(&mut h,wide("SHA256").as_ptr(),wide("Microsoft Primitive Provider").as_ptr(),0)};
    require(status==0&&!h.is_null(),"SHA256 provider unavailable")?;
    let status=unsafe{BCryptHash(h,null(),0,bytes.as_ptr(),bytes.len() as D,digest.as_mut_ptr(),32)};
    unsafe{BCryptCloseAlgorithmProvider(h,0);}
    require(status==0,"SHA256 unavailable")?;
    Ok(digest.iter().map(|x|format!("{x:02x}")).collect())
}
struct Selected {source:PathBuf,proof:String,hash:String,bytes:Vec<u8>}
fn selected_name(name:&str)->io::Result<()>{
    require(!name.is_empty()&&name.len()<=160,"invalid selection length")?;
    let parts:Vec<&str>=name.split('/').collect();
    require(parts.len()<=4,"selection depth exceeded")?;
    for part in &parts {
        require(!part.is_empty()&&part.len()<=64&&part.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'-'|b'_'|b'.'))&&!part.starts_with('.')&&!part.ends_with('.'),"invalid selection component")?;
        let base=part.split('.').next().unwrap().to_ascii_uppercase();
        require(!matches!(base.as_str(),"CON"|"PRN"|"AUX"|"NUL"|"CLOCK$")&&!(base.len()==4&&(base.starts_with("COM")||base.starts_with("LPT"))&&base.as_bytes()[3].is_ascii_digit()),"device path denied")?;
    }
    let last=parts.last().unwrap();
    require(last.starts_with("sample-")&&(last.ends_with(".txt")||last.ends_with(".md")),"only synthetic TXT/MD samples allowed")
}
fn selected_file(root:&Path,name:&str)->io::Result<Selected>{
    selected_name(name)?;
    let source=root.join("selected").join(name);
    let _locks=lock_directory_chain(source.parent().ok_or_else(||io::Error::other("selection parent"))?)?;
    let f=fs::OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(&source)?;
    let mut info:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(f.as_raw_handle().cast(),&mut info),"selection identity")?;}
    let size=(u64::from(info.size_hi)<<32)|u64::from(info.size_lo);
    require(info.attrs&(BAD_ATTR|0x10|0x40)==0&&info.links==1&&size>0&&size<=65536,"selection file identity rejected")?;
    let mut bytes=Vec::with_capacity(size as usize);
    (&f).take(65537).read_to_end(&mut bytes)?;
    require(bytes.len() as u64==size&&bytes.starts_with(b"CS_SYNTHETIC_IMPORT_V1\n")&&std::str::from_utf8(&bytes).is_ok(),"invalid synthetic sample bytes")?;
    let hash=sha256(&bytes)?;
    // Bind the exact absolute selection and root object as well as the file handle.
    let root_locks=lock_directory_chain(root)?;
    let root_handle=root_locks.last().ok_or_else(||io::Error::other("root identity unavailable"))?;
    let mut root_info:FileInfo=unsafe{zeroed()};
    unsafe{check(GetFileInformationByHandle(root_handle.as_raw_handle().cast(),&mut root_info),"root identity")?;}
    let root_pin=sha256(format!("{}|{:08x}|{:08x}{:08x}",root.display(),root_info.volume,root_info.index_hi,root_info.index_lo).as_bytes())?;
    let proof=format!("{name}|{:08x}|{:08x}{:08x}|{size}|{hash}|{root_pin}",info.volume,info.index_hi,info.index_lo);
    Ok(Selected{source,proof,hash,bytes})
}
fn selected_list(root:&Path,args:&[String],verify:bool)->io::Result<Vec<Selected>>{
    require((1..=4).contains(&args.len()),"select one to four samples")?;
    let mut all=Vec::new();let mut names=std::collections::HashSet::new();
    for arg in args {
        let name=if verify {arg.split('|').next().unwrap_or("")}else{arg};
        require(names.insert(name.to_ascii_lowercase()),"duplicate selection")?;
        let selected=selected_file(root,name)?;
        require(!verify||selected.proof==*arg,"approved file identity or digest changed")?;
        all.push(selected);
    }
    Ok(all)
}
fn import_root(root:&Path)->io::Result<()>{
    root_shape(root)?;
    require(root.parent().and_then(Path::file_name).and_then(OsStr::to_str).is_some_and(|n|n.starts_with("cs-operation-preview-import-")),"isolated synthetic import root required")?;
    require(!root.display().to_string().chars().any(|c|c.is_control()||c=='"'),"invalid root display")?;
    require(token_flag(20)?==0&&token_flag(29)?==0,"nonordinary host refused")
}
pub fn import_selection(args:&[String],mode:&str)->i32{
    let result=(||->io::Result<()>{
        require(args.len()>=2,"missing explicit selection")?;
        let root=Path::new(&args[0]);
        import_root(root)?;
        let _locks=lock_directory_chain(root)?;
        validate_root(root)?;
        // The host allocates the optional quarantine nonce for this one selected
        // operation. Neither inspection nor consent accepts output arguments.
        let (nonce,proofs)=if mode=="--run-cli-os-import-fixture"&&args.get(1).is_some_and(|x|x=="--output-nonce"){
            require(args.len()>=4&&valid_nonce(&args[2]),"invalid selected output nonce")?;
            (Some(args[2].as_str()),&args[3..])
        }else{(None,&args[1..])};
        let selections=selected_list(root,proofs,mode!="--inspect-cli-os-import-fixture")?;
        match mode {
            "--inspect-cli-os-import-fixture"=>{
                for s in selections{emit(&s.proof)?;} Ok(())
            },
            "--confirm-cli-os-import-preview"=>{
                #[link(name="user32")]
                extern "system" {fn MessageBoxW(hwnd:H,text:*const u16,caption:*const u16,kind:D)->i32;}
                let mut prompt=String::from("确认选定的合成测试文件导入，不涉及真实用户文件。\n\n");
                for s in &selections{
                    prompt.push_str(&format!("{}\n{} bytes\nSHA256 {}\nIdentity {}\n\n",s.source.display(),s.bytes.len(),s.hash,s.proof));
                }
                prompt.push_str("只读暂存经确认的文件快照，不授予原目录访问权限。");
                require(unsafe{MessageBoxW(null_mut(),wide(prompt).as_ptr(),wide("ContentStudio - 合成文件导入确认").as_ptr(),0x00000004|0x00000020|0x00000100|0x00010000)}==6,"import not confirmed")
            },
            // This low-level test primitive is not human consent. No normal app route invokes it.
            "--run-cli-os-import-fixture"=>host(root,nonce,&selections),
            _=>Err(io::Error::other("unsupported import mode"))
        }
    })();
    match result{Ok(())=>0,Err(e)=>{eprintln!("Synthetic import unavailable: {e}");2}}
}
fn child_selected(stage:&Path,args:&[String])->io::Result<()>{
    require(args.len()%3==0&&args.len()<=12,"invalid child selected list")?;
    for (i,chunk) in args.chunks(3).enumerate(){
        let file=stage.join(format!("selected-{i}.input"));
        require(chunk[0]==format!("selected-{i}.input"),"invalid staged filename")?;
        let bytes=fs::read(&file)?;
        require(bytes.len()<=65536&&sha256(&bytes)?==chunk[2],"staged selected SHA mismatch")?;
        require(fs::OpenOptions::new().write(true).open(&file).is_err_and(|e|e.kind()==io::ErrorKind::PermissionDenied),"selected stage not readonly")?;
        require(fs::read(Path::new(&chunk[1])).is_err_and(|e|e.kind()==io::ErrorKind::PermissionDenied),"selected original access not denied")?;
    }
    if !args.is_empty(){eprintln!("CS_OS_IMPORT_VERIFIED {}",args.len()/3);}
    Ok(())
}

#[cfg(test)]
mod file_cleanup_tests{
    use super::*;
    #[test]
    fn stage_cleanup_rejects_equal_bytes_replacement_and_unknown_nested_file(){
        let root=std::env::temp_dir().join(format!("cs-native-stage-test-{}",crate::bridge_token().unwrap()));
        let stage=root.join("stage");fs::create_dir(&root).unwrap();fs::create_dir(&stage).unwrap();
        let pin={let l=lock_directory_chain(&stage).unwrap();file_pin(l.last().unwrap()).unwrap()};
        let mut objects=Vec::new();stage_copy(&stage,"approved.txt",APPROVED,&mut objects,None).unwrap();
        let good=stage.join("approved.txt");let backup=root.join("original.txt");
        fs::rename(&good,&backup).unwrap();create_new(&good,APPROVED).unwrap();
        assert!(remove_stage(&stage,&pin,&objects).is_err());assert_eq!(fs::read(&good).unwrap(),APPROVED);
        fs::remove_file(&good).unwrap();fs::rename(&backup,&good).unwrap();
        let extra=stage.join("unowned.txt");create_new(&extra,b"keep").unwrap();
        assert!(remove_stage(&stage,&pin,&objects).is_err());assert_eq!(fs::read(&extra).unwrap(),b"keep");
        fs::remove_file(&extra).unwrap();remove_stage(&stage,&pin,&objects).unwrap();fs::remove_dir(&root).unwrap();
    }
    #[test]
    fn failed_write_rolls_back_exact_new_handle_without_overwriting(){
        let root=std::env::temp_dir().join(format!("cs-native-write-test-{}",crate::bridge_token().unwrap()));
        fs::create_dir(&root).unwrap();
        let path=root.join("partial.txt");
        let failed=create_new_with(&path,|file|{file.write_all(b"synthetic partial")?;Err(io::Error::other("injected write failure"))});
        assert!(failed.is_err());assert!(!path.exists());
        create_new(&path,b"original").unwrap();
        assert!(create_new_with(&path,|file|file.write_all(b"overwrite")).is_err());
        assert_eq!(fs::read(&path).unwrap(),b"original");
        fs::remove_file(&path).unwrap();fs::remove_dir(&root).unwrap();
    }
}
