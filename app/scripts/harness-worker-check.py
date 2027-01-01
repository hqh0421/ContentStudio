"""Real bundled SDK worker + synthetic loopback only; no account or model access."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WORKER=Path(__file__).with_name("qianzhi_harness_runner.py").resolve()
spec=importlib.util.spec_from_file_location("contentstudio_worker",WORKER)
worker=importlib.util.module_from_spec(spec);spec.loader.exec_module(worker)
from qianzhi_harness import AIMessage
assert worker.HARNESS_VERSION=="0.4.0.dev8"
for state in ({"messages":[]},{"messages":[AIMessage(content="synthetic stop")],"qianzhi_stopped_reason":"budget_exhausted"},
              {"messages":[AIMessage(content="synthetic approval")],"__interrupt__":["x"]},
              {"messages":[AIMessage(content="partial",response_metadata={"finish_reason":"length"})]}):
    try: worker._confirmed_answer(state)
    except ValueError: pass
    else: raise AssertionError("unconfirmed terminal accepted")
assert worker._confirmed_answer({"messages":[AIMessage(content="ok",response_metadata={"finish_reason":"stop"})]})=="ok"

class Fixture(BaseHTTPRequestHandler):
    requests=[];mode="normal"
    def log_message(self,*a):pass
    def do_POST(self):
        assert self.path=="/v1/chat/completions"
        assert self.headers.get("Authorization")=="Bearer synthetic-local-only"
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert body["model"]=="synthetic-only"
        Fixture.requests.append(body)
        if Fixture.mode=="503":
            self.send_response(503);self.end_headers();return
        finish="length" if Fixture.mode=="length" else "stop"
        msg={"role":"assistant","content":"SYNTHETIC_FINAL"}
        if Fixture.mode=="tool" and len(Fixture.requests)==1:
            finish="tool_calls";msg={"role":"assistant","content":None,"tool_calls":[{"id":"call_fixture","type":"function","function":{"name":"list_workspace_assets","arguments":"{}"}}]}
        result={"id":"fixture-completion","object":"chat.completion","model":"synthetic-only",
            "choices":[{"index":0,"message":msg,"finish_reason":finish}],
            "usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}
        raw=json.dumps(result).encode();self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)

with tempfile.TemporaryDirectory(prefix="cs-harness-worker-qa-") as td:
    root=Path(td).resolve();ws=root/"workspace";data=root/"data";ws.mkdir();data.mkdir();(ws/"projects").mkdir();(ws/"gate").mkdir();(ws/"projects"/"fixture.txt").write_text("fixture",encoding="utf8")
    assert worker._safe_write_path(ws,"projects/new.txt")==ws/"projects"/"new.txt"
    for rel in ("../outside","gate/script.py","projects/../gate/script.py","/absolute","C:/anything"):
        try:worker._safe_write_path(ws,rel)
        except ValueError:pass
        else:raise AssertionError("unsafe path accepted")
    try:worker._load_skill_text("../../outside",ws,data)
    except ValueError:pass
    else:raise AssertionError("skill traversal accepted")
    tools,_=worker.build_workspace_tools(ws);assert {t.name for t in tools}=={"list_workspace_assets","read_workspace_file","write_workspace_file"}
    server=ThreadingHTTPServer(("127.0.0.1",0),Fixture);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    base=f"http://127.0.0.1:{server.server_port}/v1"
    def run(mode,fault,expected):
        Fixture.requests=[];Fixture.mode=fault
        payload={"mode":mode,"run_id":"qa-"+mode+"-"+fault,"workspace":str(ws),"data_dir":str(data),"prompt":"Synthetic only; list files then answer.","profile":"balanced","max_steps":3,
                 "model":{"base_url":base,"model":"synthetic-only","api_key":"synthetic-local-only"}}
        keep={"SYSTEMROOT","WINDIR","PATH","PATHEXT","COMSPEC","TEMP","TMP","SYSTEMDRIVE","OS"}
        env={k:v for k,v in os.environ.items() if k.upper() in keep};env.update(PYTHONIOENCODING="utf-8",PYTHONUTF8="1",HOME=str(root),USERPROFILE=str(root))
        res=subprocess.run([sys.executable,"-I","-X","utf8","-u",str(WORKER)],input=json.dumps(payload),text=True,encoding="utf8",capture_output=True,env=env,cwd=ws,timeout=30)
        assert len(Fixture.requests)==expected,(mode,fault,len(Fixture.requests),res.stdout,res.stderr)
        if fault in ("503","length"):
            assert res.returncode!=0,(mode,fault,res.stdout,res.stderr)
        else:
            assert res.returncode==0 and "SYNTHETIC_FINAL" in res.stdout,(mode,fault,res.stdout,res.stderr)
            if fault=="tool":assert any(m.get("role")=="tool" for m in Fixture.requests[-1]["messages"])
    try:
        run("probe","normal",1);run("probe","503",1);run("probe","length",1)
        run("run","tool",2);run("run","503",1);run("run","length",1)
    finally:server.shutdown();server.server_close();thread.join(3)
    assert (data/"qianzhi_harness_checkpoints.db").is_file()
assert not root.exists(),"test data cleanup"
print("PASS actual dev8 embedded SDK probe/run/tool/terminal, no replay on 503/length, workspace boundary; temporary database removed")
