#!/usr/bin/env python3
"""通道 B 补充：拉取发表记录（appmsgpublish，稳定接口）写入 发表记录.csv。

背景：内容分析的 get_article_list 接口 2026-09 起逐步下线（ret=200005、窗口逐日收窄），
「每天发了什么」改由发表记录接口兜底——它有稳定主键 appmsgid_itemidx（aid），
多图文一条记录里每篇文章单独一行。

用法：python fetch_publish.py --dir <数据目录> [--session gzh]
产出：<数据目录>/发表记录.csv（utf-8-sig，按 msgid 去重更新）
"""
import argparse
import base64
import csv
import io
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone, timedelta

CSV_PATH = "发表记录.csv"
COLUMNS = ["msgid", "标题", "发表日期", "发表类型"]
CST = timezone(timedelta(hours=8))


def log(msg):
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


def run_opencli(session, js, timeout=90):
    """返回 opencli eval 的原始 stdout（eval 返回值直接打印，字符串不带引号）。"""
    cli = shutil.which("opencli")
    if not cli:
        sys.exit("[ERROR] 找不到 opencli（需已安装并在 PATH）")
    b64 = base64.b64encode(js.encode("utf-8")).decode("ascii")
    p = subprocess.run([cli, "browser", session, "eval", f"eval(decodeURIComponent(escape(atob('{b64}'))))"],
                       capture_output=True, timeout=timeout)
    out = p.stdout.decode("utf-8", "replace").strip()
    if p.returncode != 0 or not out:
        raise RuntimeError((p.stderr or out or "empty output").strip()[:300])
    return out


def js_page(token, begin, count):
    return (
        "(async()=>{"
        f"const r=await fetch('/cgi-bin/appmsgpublish?sub=list&begin={begin}"
        f"&count={count}&query=&fakeid=&type=101_1&free_publish_type=1&sub_action=list_ex"
        f"&token={token}&lang=zh_CN&f=json&ajax=1',{{credentials:'include'}});"
        "const j=await r.json();"
        "if(!j.publish_page)return JSON.stringify({err:'no publish_page',base:JSON.stringify(j.base_resp||null)});"
        "const page=JSON.parse(j.publish_page);"
        "const arts=[];"
        "for(const p of page.publish_list){"
        "const info=JSON.parse(p.publish_info);"
        "const list=(info.appmsgex&&info.appmsgex.length)?info.appmsgex:[info];"
        "for(const a of list){"
        "arts.push({aid:(a.appmsgid||'')+'_'+(a.itemidx||1),title:a.title||'',"
        "ts:a.create_time||info.create_time||0,ptype:p.publish_type||''});"
        "}}"
        "return JSON.stringify({total:page.total_count||0,arts});"
        "})()"
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--session", default="gzh")
    args = ap.parse_args()

    js_loc = "(async()=>{return location.search.match(/token=(\\d+)/)?.[1]||location.href.match(/token=(\\d+)/)?.[1]||''})()"
    try:
        token = run_opencli(args.session, js_loc, timeout=30).strip().strip('"')
    except Exception as e:
        sys.exit(f"[ERROR] 取 token 失败（请先 opencli browser gzh open https://mp.weixin.qq.com/ 登录）：{e}")
    log(f"通道 B（后台 web 接口）：token={token}，会话={args.session}")

    out_csv = os.path.join(args.dir, CSV_PATH)
    os.makedirs(args.dir, exist_ok=True)
    old = {}
    if os.path.exists(out_csv):
        with io.open(out_csv, encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                if r.get("msgid"):
                    old[r["msgid"]] = r

    begin, page, arts_all, total = 0, 0, [], 0
    while page < 30:
        data = json.loads(run_opencli(args.session, js_page(token, begin, 20)))
        if data.get("err"):
            sys.exit(f"[ERROR] 接口返回异常：{data}")
        batch = data.get("arts") or []
        if not batch:
            break
        arts_all.extend(batch)
        begin += len(batch)
        page += 1
        total = data.get("total") or 0
        if begin >= total:
            break
        time.sleep(0.4)

    ptype_map = {"101": "发表"}
    for a in arts_all:
        day = datetime.fromtimestamp(a["ts"], CST).strftime("%Y-%m-%d") if a.get("ts") else ""
        row = {"msgid": a["aid"], "标题": a["title"], "发表日期": day,
               "发表类型": ptype_map.get(str(a.get("ptype", "")), "发表")}
        prev = old.get(a["aid"])
        if prev:
            # 已有行保留人工标注（如「群发」），只补空字段、刷新标题
            merged = {**row}
            for k, v in prev.items():
                if v and (k != "标题"):
                    merged[k] = v
            if prev.get("标题"):
                merged["标题"] = prev["标题"]
            old[a["aid"]] = merged
        else:
            old[a["aid"]] = row

    rows = sorted(old.values(), key=lambda r: r.get("发表日期") or "0000", reverse=True)
    with io.open(out_csv, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(rows)
    log(f"发表记录 {len(arts_all)} 行（本次接口返回），累计 {len(rows)} 篇 -> {out_csv}")


if __name__ == "__main__":
    main()
