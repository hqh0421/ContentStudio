# -*- coding: utf-8 -*-
"""
通道 B · 后台 web 接口拉数（opencli 浏览器通道，任何公众号可用，无需微信认证）。
适用：官方 datacube API 报 48001（未认证号）时的替代方案——复用 mp 后台
「数据分析」页面自己的 ajax 接口（同源 Cookie + token）。

实际端点（2026-09 实测，f=json&ajax=1，无需 fingerprint）：
  /misc/useranalysis      用户分析：逐日 新增/取关/净增/累计（source=99999999 为合计，
                          传来源码列表则按来源分组），单次窗口约 30 天
  /misc/appmsganalysis?action=get_article_stat_tendency_and_source
                          内容分析趋势：逐日全号 read_uv/share_uv（scene=9999 合计）
                          + 窗口内阅读来源场景汇总
  /misc/appmsganalysis?action=get_article_list
                          文章列表：每篇 发表日期/累计阅读人数/阅读占比 +
                          tendency_list 近 30 天逐日阅读人数（分页 next_offset）

前置（人工一次性）：
  1. opencli 浏览器桥接可用（opencli doctor 全绿）；
  2. 打开后台并扫码登录（前台窗口）：
     opencli browser gzh open https://mp.weixin.qq.com/ --window foreground
     登录成功后地址栏形如 .../cgi-bin/home?...&token=123456789

用法：
  python fetch_web.py --dir <数据目录>                  # 每次都是全窗口拉（约 30 天）
  python fetch_web.py --dir <数据目录> --session gzh    # 换 opencli 会话名
  --backfill/--date 参数仅为与通道 A 对齐，本通道忽略（窗口固定约 30 天）。

注意：后台登录态数小时~数天过期，脚本报「未登录」就重扫一次码。
"""
import argparse
import base64
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from datastore import (Store, log, upsert_csv, USER_SOURCE, SCENE,  # noqa: E402
                       ARTICLE_COLS, TOTAL_COLS, READ_SOURCE_COLS,
                       PROMO_ORDER_COLS)


def _opencli_exe():
    """Windows 下 opencli 是 .cmd shim，subprocess 需要完整路径。"""
    exe = shutil.which("opencli")
    if not exe:
        raise SystemExit("PATH 里找不到 opencli，请先安装并确认 opencli doctor 全绿。")
    return exe


def oc(session, *cmd, timeout=120):
    r = subprocess.run([_opencli_exe(), "browser", session, *cmd],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=timeout)
    if r.returncode != 0:
        raise SystemExit(
            f"opencli 调用失败（browser {session} {cmd[0]}）：\n"
            f"{(r.stderr or r.stdout).strip()[:800]}\n"
            "检查：opencli doctor；浏览器桥接扩展是否连接；会话是否已 bind。"
        )
    return r.stdout


def eval_js(session, js):
    """base64 包裹后 eval：Windows 下 opencli 是 .cmd shim，参数里的 & | < > 等
    会被 cmd.exe 二次解析切碎（URL query 尤其致命）；base64 字母表天然安全。"""
    b64 = base64.b64encode(js.encode("utf-8")).decode("ascii")
    return oc(session, "eval", f"eval(atob('{b64}'))")


def parse_eval_output(out):
    """opencli eval 的输出可能是裸字符串或 JSON 包裹，逐层剥。"""
    s = out.strip()
    for _ in range(3):
        try:
            v = json.loads(s)
        except ValueError:
            break
        if isinstance(v, dict):
            for key in ("result", "value", "data", "output"):
                if key in v:
                    v = v[key]
                    break
            else:
                return v
        if isinstance(v, str):
            s = v.strip()
            continue
        return v
    return s


def get_backend_token(session):
    href = str(parse_eval_output(eval_js(session, "location.href")))
    if "mp.weixin.qq.com" not in href:
        raise SystemExit(
            "当前会话不在 mp 后台页面。请先执行：\n"
            f"  opencli browser {session} open https://mp.weixin.qq.com/ --window foreground\n"
            "并用手机扫码登录，再重跑本脚本。"
        )
    m = re.search(r"token=(\d+)", href)
    if not m:
        raise SystemExit("未登录后台（URL 里没有 token），请扫码登录后重跑。")
    return m.group(1)


def get_json(session, token, path, params):
    """页面上下文同步 XHR GET，返回 (dict|None, error|None)。"""
    q = "&".join(f"{k}={v}" for k, v in params.items())
    url = f"{path}?{q}&token={token}&lang=zh_CN&f=json&ajax=1"
    js = ("(function(){try{var x=new XMLHttpRequest();x.open('GET',"
          f"{json.dumps(url)},false);x.send();"
          "return x.responseText;}catch(e){return 'ERR:'+e.message;}})()")
    raw = parse_eval_output(eval_js(session, js))
    if isinstance(raw, str) and raw.startswith("ERR:"):
        return None, raw
    if isinstance(raw, str):
        if raw.lstrip().startswith("<"):
            return None, "返回了 HTML（登录态失效，重新扫码）"
        try:
            raw = json.loads(raw)
        except ValueError:
            return None, f"无法解析响应：{raw[:200]}"
    if not isinstance(raw, dict):
        return None, f"响应不是对象：{str(raw)[:200]}"
    ret = raw.get("base_resp", {}).get("ret", -1)
    if ret != 0:
        return None, f"base_resp.ret={ret} {raw.get('base_resp', {}).get('err_msg', '')}"
    return raw, None


def _iframe_available(session):
    """探测当前页是否有加热工具 iframe（channels.weixin.qq.com）。"""
    out = parse_eval_output(eval_js(session, """(function(){
      var fs=document.querySelectorAll('iframe');
      for(var i=0;i<fs.length;i++){
        if(fs[i].src && fs[i].src.indexOf('channels.weixin.qq.com/promote')>=0) return '1';
      }
      return '0';
    })()"""))
    return str(out).strip() == "1"


def _eval_iframe(session, js):
    """在跨域 iframe 里执行 JS（--frame 0），返回解析后的结果。"""
    b64 = base64.b64encode(js.encode("utf-8")).decode("ascii")
    raw = oc(session, "eval", f"eval(atob('{b64}'))", "--frame", "0")
    return parse_eval_output(raw)


def fetch_promo_orders(session, store):
    """从加热工具 iframe 后台接口拉取全部订单，写入 加热订单.csv。
    当前页不是加热页就静默跳过（不是每个号都开通过加热工具）。"""
    import time as _t
    if not _iframe_available(session):
        log(store.logf, "加热订单：当前页无加热工具 iframe，跳过（如需拉取请先打开加热工具页）。")
        return

    # 装 XHR 嗅探（只抓 selectBizPromotion 接口）
    _eval_iframe(session, """(function(){
if(window.__pSniffReady) return 'already';
window.__pSniff=[];
var oo=XMLHttpRequest.prototype.open, osh=XMLHttpRequest.prototype.setRequestHeader, os=XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.open=function(m,u){
  this.__u=u; this.__m=m; this.__hdrs={};
  return oo.apply(this,arguments);
};
XMLHttpRequest.prototype.setRequestHeader=function(k,v){
  try{this.__hdrs[k]=String(v).slice(0,300);}catch(e){}
  return osh.apply(this,arguments);
};
XMLHttpRequest.prototype.send=function(b){
  var x=this;
  x.addEventListener('load',function(){
    try{
      var u=String(x.__u||'');
      if(u.indexOf('selectBizPromotion')>=0){
        window.__pSniff.push({
          url: u.slice(0,500), method: x.__m,
          hdrs: JSON.parse(JSON.stringify(x.__hdrs)),
          body: b?String(b).slice(0,4000):'',
          resp: String(x.responseText).slice(0,40000)
        });
      }
    }catch(e){}
  });
  return os.apply(this,arguments);
};
window.__pSniffReady=true;
return 'installed';
})()""")

    # 触发一次列表请求：点第 2 页
    _eval_iframe(session, """(function(){
      var labels=document.querySelectorAll('label.weui-desktop-pagination__num');
      for(var i=0;i<labels.length;i++){
        if((labels[i].innerText||'').trim()=='2'){labels[i].click();return 'clicked';}
      }
      return 'nf';
    })()""")

    for _ in range(20):
        _t.sleep(1)
        n = _eval_iframe(session, "(window.__pSniff||[]).length")
        try:
            if int(str(n).strip()) >= 1:
                break
        except (ValueError, TypeError):
            pass
    else:
        log(store.logf, "加热订单：未捕获到列表请求（可能无订单或页面未加载完成），跳过。")
        return

    # 带全头重放，拉 pageSize=50 全量
    out = _eval_iframe(session, """(function(){
  var arr=window.__pSniff||[];
  if(!arr.length) return 'NO_SNIFF';
  var s=arr[arr.length-1];
  var body;
  try{body=JSON.parse(s.body);}catch(e){return 'BAD_BODY';}
  body.req.selectContext.pageNum=0;
  body.req.selectContext.pageSize=50;
  body.baseReq.requestId=Date.now().toString()+Math.floor(Math.random()*1e6);
  body.baseReq.traceId=Date.now().toString()+Math.floor(Math.random()*1e6);
  var x=new XMLHttpRequest();
  x.open('POST', s.url, false);
  for(var k in s.hdrs){x.setRequestHeader(k,s.hdrs[k]);}
  x.send(JSON.stringify(body));
  return x.responseText;
})()""")
    if not out:
        log(store.logf, "加热订单：重放无响应，跳过。")
        return
    try:
        j = json.loads(out) if isinstance(out, str) else out
    except (ValueError, TypeError):
        log(store.logf, "加热订单：响应无法解析，跳过。")
        return
    try:
        lst = j["data"]["resp"]["bizPromotions"]
    except (KeyError, TypeError):
        br = (j.get("data", {}) if isinstance(j, dict) else {}).get("baseResp", {})
        log(store.logf, "加热订单：响应无 bizPromotions，errcode=%s 跳过。" % br.get("errcode", "?"))
        return

    STATUS = {0:"待支付",1:"待加热",2:"加热中",3:"主动取消",4:"审核中",
              5:"审核未通过",6:"审核未通过",10:"熔断",11:"已结束",
              12:"结算中",13:"已完成"}
    TARGET = {35: "关注"}
    rows = []
    for p in lst:
        info = p.get("info", {}) if isinstance(p, dict) else {}
        arts = info.get("articles", []) or []
        title = arts[0].get("title", "") if arts else ""
        cond = info.get("condition", {}) or {}
        pay = info.get("payInfo", {}) or {}
        ind = p.get("indicator", {}) or {}
        # 接口字段单位为 0.1 豆（分豆），除以 10 换算成豆
        budget = int(cond.get("budget", 0) or 0) / 10.0
        cost = int(p.get("cost", 0) or 0) / 10.0
        reads = int(ind.get("readCount", 0) or 0)
        subs = int(ind.get("subscribeCount", 0) or 0)
        status = STATUS.get(p.get("status"), "状态%s" % p.get("status"))
        target_code = cond.get("target")
        target = TARGET.get(target_code, "目标%s" % target_code)
        duration_h = int(cond.get("duration", 0) or 0) / 3600.0 if cond.get("duration") else 0

        def _fmt(v):
            if not v: return ""
            try: return dt.datetime.fromtimestamp(int(v)).strftime("%Y-%m-%d %H:%M")
            except (ValueError, OSError): return str(v)

        create = _fmt(p.get("createTs"))
        start = _fmt(p.get("startTs"))
        end = _fmt(p.get("endTs"))

        notes = []
        pay_amt = int(pay.get("payAmount", 0) or 0) / 10.0
        refund = int(pay.get("refundAmount", 0) or 0) / 10.0
        if pay_amt: notes.append("支付%g豆" % pay_amt)
        if refund: notes.append("退款%g豆" % refund)
        vio = info.get("violationInfo", {}) or {}
        if vio.get("violated"): notes.append("含违规标记")
        notes.append("promotionId=%s" % p.get("promotionId", ""))

        rows.append({
            "订单ID": p.get("promotionId", ""),
            "下单时间": create, "开始时间": start, "结束时间": end,
            "文章标题": title, "目标": target, "状态": status,
            "计划时长(小时)": ("%g" % duration_h),
            "预算(豆)": "%g" % budget, "实际消耗(豆)": "%g" % cost,
            "约合人民币": ("%.1f" % (cost/10.0)) if cost else "",
            "阅读": reads, "关注": subs,
            "创建者": (p.get("creator", {}) or {}).get("name", ""),
            "备注": "；".join(notes),
        })

    rows.sort(key=lambda r: r["下单时间"], reverse=True)
    n = upsert_csv(store.d / "加热订单.csv", ["订单ID"], rows, PROMO_ORDER_COLS)
    log(store.logf, "加热订单：拉取 %d 条（全部历史，按键去重更新）" % n)


def parse_tendency_list(tl, msgid, title):
    """"20260906_v1,v2,...,v30" → 逐日行（值从旧到新，末位=表头日期）。"""
    rows = []
    if not tl or "_" not in tl:
        return rows
    head, _, vals = tl.partition("_")
    try:
        end_d = dt.datetime.strptime(head, "%Y%m%d").date()
    except ValueError:
        return rows
    vs = vals.split(",")
    for i, v in enumerate(vs):
        day = end_d - dt.timedelta(days=len(vs) - 1 - i)
        try:
            n = int(v)
        except ValueError:
            continue
        rows.append({"日期": str(day), "msgid": msgid, "标题": title,
                     "阅读人数": n, "阅读次数": "", "分享人数": "",
                     "分享次数": "", "收藏次数": "", "送达人数": ""})
    return rows


def main():
    ap = argparse.ArgumentParser(description="公众号后台 web 接口拉数（opencli 通道）")
    ap.add_argument("--dir", required=True, help="数据目录（CSV 存放处）")
    ap.add_argument("--session", default="gzh", help="opencli 浏览器会话名，默认 gzh")
    ap.add_argument("--date", help="（与通道 A 参数对齐，本通道忽略）")
    ap.add_argument("--backfill", type=int, default=0, help="（本通道忽略：每次全窗口拉）")
    args = ap.parse_args()

    store = Store(args.dir)
    token = get_backend_token(args.session)
    log(store.logf, f"通道 B（后台 web 接口）：token={token}，会话={args.session}")

    today = dt.date.today()
    end_d = today - dt.timedelta(days=1)
    begin_d = today - dt.timedelta(days=30)
    end_ts = int(time.time())
    begin_ts = end_ts - 29 * 86400

    # 1) 用户分析：合计 + 分来源（单次 30 天窗口）
    j, err = get_json(args.session, token, "/misc/useranalysis", {
        "": "", "begin_date": begin_d, "end_date": end_d, "source": 99999999})
    if err:
        log(store.logf, f"useranalysis(合计) 失败：{err}")
    else:
        for cat in j.get("category_list", []):
            if str(cat.get("user_source")) != "99999999":
                continue
            for it in cat.get("list", []):
                s = store.slot(it["date"])
                s["新增关注"] = it.get("new_user", 0)
                s["取消关注"] = it.get("cancel_user", 0)
                s["净增关注"] = it.get("netgain_user", 0)
                s["累计关注"] = it.get("cumulate_user", "")
        log(store.logf, f"用户分析(合计) {begin_d}~{end_d}：OK")

    src_list = "99999999,0,1,2,3,4,17,30,51,57,75,100,149,161,200,201"
    j, err = get_json(args.session, token, "/misc/useranalysis", {
        "": "", "begin_date": begin_d, "end_date": end_d, "source": src_list})
    if err:
        log(store.logf, f"useranalysis(分来源) 失败：{err}")
    else:
        rows = []
        for cat in j.get("category_list", []):
            code = str(cat.get("user_source"))
            if code == "99999999":
                continue
            for it in cat.get("list", []):
                if not it.get("new_user") and not it.get("cancel_user"):
                    continue  # 全零行不落盘，控制文件大小
                rows.append({"日期": it["date"], "来源码": code,
                             "来源": USER_SOURCE.get(code, f"来源{code}"),
                             "新增关注": it.get("new_user", 0),
                             "取消关注": it.get("cancel_user", 0)})
        n = upsert_csv(store.d / "关注来源.csv", ["日期", "来源码"], rows,
                       ["日期", "来源码", "来源", "新增关注", "取消关注"])
        log(store.logf, f"关注来源(非零行)：{n} 行")

    # 2) 内容分析趋势：逐日全号 read_uv/share_uv + 窗口阅读场景汇总
    j, err = get_json(args.session, token, "/misc/appmsganalysis", {
        "begin_timestamp": begin_ts, "end_timestamp": end_ts,
        "action": "get_article_stat_tendency_and_source"})
    if err:
        log(store.logf, f"appmsganalysis(趋势) 失败：{err}")
    else:
        for it in j.get("all_article_stat_tendency", {}).get("list", []):
            if it.get("scene") != 9999:
                continue
            day = dt.datetime.fromtimestamp(it["date"]).date()
            if day >= today:
                continue  # 今天是不完整数据，不落盘
            s = store.slot(str(day))
            s["阅读人数"] = it.get("read_uv", "")
            s["分享人数"] = it.get("share_uv", "")
        log(store.logf, "内容分析趋势(逐日 read_uv/share_uv)：OK")
        rows = [{"统计起": str(begin_d), "统计止": str(end_d),
                 "场景码": str(it.get("scene")),
                 "场景": SCENE.get(str(it.get("scene")), f"场景{it.get('scene')}"),
                 "阅读人数": it.get("read_uv", 0), "分享人数": it.get("share_uv", 0)}
                for it in j.get("all_article_stat_source", {}).get("list", [])]
        n = upsert_csv(store.d / "阅读来源.csv", ["统计止", "场景码"], rows, READ_SOURCE_COLS)
        log(store.logf, f"阅读来源(窗口汇总)：{n} 行")

    # 3) 文章列表（分页）：累计 + 逐日明细
    offset, pages, tot_rows, day_rows = 0, 0, [], []
    while pages < 20:
        j, err = get_json(args.session, token, "/misc/appmsganalysis", {
            "action": "get_article_list", "begin_timestamp": begin_ts,
            "end_timestamp": end_ts, "article_source": 9999,
            "offset": offset, "count": 20})
        if err:
            log(store.logf, f"appmsganalysis(文章列表 offset={offset}) 失败：{err}")
            break
        arts = j.get("article_list", [])
        for a in arts:
            msgid = f"{a.get('msg_id', '')}_{a.get('item_idx', 1)}"
            title = a.get("title", "")
            ratio = a.get("read_uv_ratio", "")
            tot_rows.append({
                "msgid": msgid, "标题": title, "发表日期": a.get("ref_date", ""),
                "统计截止": str(end_d), "送达人数": "",
                "阅读人数": a.get("total_read_uv", ""), "阅读次数": "",
                "分享人数": "", "分享次数": "", "收藏次数": "",
                "阅读占比": f"{ratio:.4f}" if isinstance(ratio, float) else ratio,
            })
            day_rows += parse_tendency_list(a.get("tendency_list", ""), msgid, title)
        nxt = j.get("next_offset")
        pages += 1
        if not arts or not nxt or nxt == offset:
            break
        offset = nxt
    if tot_rows:
        n1 = upsert_csv(store.d / "文章累计.csv", ["msgid"], tot_rows, TOTAL_COLS)
        n2 = upsert_csv(store.d / "文章明细.csv", ["日期", "msgid"], day_rows, ARTICLE_COLS)
        log(store.logf, f"文章列表 {pages} 页：累计 {n1} 篇，逐日明细 {n2} 行")

    store.flush_overview()

    # 4) 加热订单（可选：当前页是加热工具页时才会拉到）
    try:
        fetch_promo_orders(args.session, store)
    except Exception as e:
        log(store.logf, "加热订单拉取异常（跳过）：%s" % e)

    log(store.logf, "本次拉取完成（通道 B）。")


if __name__ == "__main__":
    main()
