#!/usr/bin/env python3
"""通道 B 补充：拉取留言管理（文章评论）写入 文章评论.csv。

接口（mp 后台「留言」页，复用 opencli + Browser Bridge 会话）：
1. /misc/appmsgcomment?action=list_latest_comment&begin=&count=10&sendtype=MASSSEND&scene=1
   -> app_msg_list(JSON串)：全部已发表文章 + comment_id + total_comment_cnt
2. /misc/appmsgcomment?action=list_comment&comment_id=<cid>&begin=&count=50
   -> comment_list(JSON串)：单篇全部评论（含作者回复/精选/点赞）

用法：python fetch_comments.py --dir <数据目录> [--session gzh]
产出：<数据目录>/文章评论.csv（utf-8-sig，按评论ID去重更新）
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
from datetime import datetime

CSV_PATH = "文章评论.csv"
COLUMNS = ["文章标题", "发表时间", "评论ID", "昵称", "评论时间", "内容",
           "点赞", "精选", "置顶", "作者回应", "作者回复", "回复", "文章评论总数", "拉取时间"]


def log(msg):
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


def run_opencli(session, js, timeout=90):
    """返回 opencli eval 的原始 stdout（eval 返回值直接打印，字符串不带引号）。"""
    cli = shutil.which("opencli")
    if not cli:
        sys.exit("[ERROR] 找不到 opencli（需已安装并在 PATH）")
    b64 = base64.b64encode(js.encode("utf-8")).decode("ascii")
    p = subprocess.run([cli, "browser", session, "eval", f"eval(atob('{b64}'))"],
                       capture_output=True, timeout=timeout)
    out = p.stdout.decode("utf-8", "replace").strip()
    if p.returncode != 0 or not out:
        raise RuntimeError((p.stderr or out or "empty output").strip()[:300])
    return out


def js_article_page(token, begin, count):
    return (
        "(async()=>{"
        f"const r=await fetch('/misc/appmsgcomment?action=list_latest_comment&begin={begin}"
        f"&count={count}&sendtype=MASSSEND&scene=1&token={token}&lang=zh_CN&f=json&ajax=1',"
        "{credentials:'include'});"
        "const j=await r.json();"
        "if(!j.app_msg_list)return JSON.stringify({err:'no app_msg_list',base:JSON.stringify(j.base_resp||null)});"
        "const inner=JSON.parse(j.app_msg_list);"
        "const arts=inner.app_msg.map(a=>({title:(a.item&&a.item.title)||'',"
        "cid:(a.item&&a.item.comment_id)||'',pub:a.date_time||0,total:a.total_comment_cnt||0}));"
        "return JSON.stringify({total:inner.total_count,arts});"
        "})()"
    )


def js_comment_page(token, cid, begin, count):
    return (
        "(async()=>{"
        f"const r=await fetch('/misc/appmsgcomment?action=list_comment&comment_id={cid}"
        f"&begin={begin}&count={count}&sendtype=MASSSEND&scene=1&token={token}&lang=zh_CN&f=json&ajax=1',"
        "{credentials:'include'});"
        "const j=await r.json();"
        "if(!j.comment_list)return JSON.stringify({err:'no comment_list',base:JSON.stringify(j.base_resp||null)});"
        "const cl=typeof j.comment_list==='string'?JSON.parse(j.comment_list):j.comment_list;"
        "const arr=(cl.comment||[]).map(c=>({id:c.content_id||(''+c.comment_id+'_'+c.id),"
        "nick:c.nick_name||'',content:c.content||'',ts:c.post_time||0,like:c.like_num||0,"
        "elect:c.is_elected||0,top:c.is_top||0,del:c.del_flag||0,alike:c.author_like_status||0,"
        "replies:((c.reply&&c.reply.reply_list)||[]).map(r=>({t:r.content||'',e:r.reply_is_elected||0,"
        "del:r.reply_del_flag||0,ts:r.create_time||0}))}));"
        "return JSON.stringify({total:cl.total_count||0,total_cr:cl.total_count_contains_reply||0,"
        "elected:cl.total_elected_count||0,arr});"
        "})()"
    )


def fmt_ts(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else ""


def flatten(art, comments, total_all, pull_time):
    rows = []
    for c in comments:
        if c.get("del"):
            continue
        replies = [f"[回复]{r['t'].replace(chr(10), ' ').strip()}" + ("（精选）" if r.get("e") else "")
                   for r in c.get("replies") or [] if not r.get("del")]
        rows.append({
            "文章标题": art["title"],
            "发表时间": fmt_ts(art.get("pub")),
            "评论ID": c["id"],
            "昵称": c.get("nick", ""),
            "评论时间": fmt_ts(c.get("ts")),
            "内容": (c.get("content") or "").replace("\n", " ").strip(),
            "点赞": c.get("like") or 0,
            "精选": "是" if c.get("elect") else "",
            "置顶": "是" if c.get("top") else "",
            "作者回应": "赞过" if c.get("alike") else "",
            "作者回复": "是" if replies else "",
            "回复": " || ".join(replies),
            "文章评论总数": total_all,
            "拉取时间": pull_time,
        })
    return rows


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
                old[r["评论ID"]] = r

    pull_time = datetime.now().strftime("%Y-%m-%d %H:%M")
    # 1) 文章列表分页
    arts, begin, page = [], 0, 0
    while page < 50:
        data = json.loads(run_opencli(args.session, js_article_page(token, begin, 10)))
        if data.get("err"):
            sys.exit(f"[ERROR] 文章列表返回异常：{data}")
        batch = data.get("arts") or []
        if not batch:
            break
        arts.extend(batch)
        begin += len(batch)
        page += 1
        if begin >= (data.get("total") or 0):
            break
        time.sleep(0.4)
    log(f"留言管理文章列表 {len(arts)} 篇")

    # 2) 逐篇拉全量评论（只拉 total>0 的）
    new_rows, with_cmt = 0, 0
    for art in arts:
        if not (art.get("total") or 0) > 0 or not art.get("cid"):
            continue
        with_cmt += 1
        cbegin, cpage = 0, 0
        while cpage < 20:
            data = json.loads(run_opencli(args.session, js_comment_page(token, art["cid"], cbegin, 50)))
            if data.get("err"):
                log(f"  [WARN] 评论拉取失败：{art['title'][:20]} {data}")
                break
            arr = data.get("arr") or []
            for row in flatten(art, arr, data.get("total_cr") or art.get("total") or "", pull_time):
                if row["评论ID"] not in old:
                    new_rows += 1
                old[row["评论ID"]] = row
            cbegin += len(arr)
            cpage += 1
            if not arr or cbegin >= (data.get("total") or 0):
                break
            time.sleep(0.3)
        time.sleep(0.3)

    rows = sorted(old.values(), key=lambda r: (r["文章标题"], r["评论时间"]))
    with io.open(out_csv, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(rows)
    log(f"有留言文章 {with_cmt} 篇；本次新增 {new_rows} 条，累计 {len(rows)} 条 -> {out_csv}")


if __name__ == "__main__":
    main()
