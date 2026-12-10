# -*- coding: utf-8 -*-
"""
共享数据层：CSV upsert + datacube 响应归一化。
官方开放 API（fetch_daily.py）与后台 web 接口（fetch_web.py）返回字段一致，
两个通道都经本模块写入同一组 CSV（utf-8-sig，Excel 直开，按键去重更新）。
"""
import csv
import datetime as dt
import time
from pathlib import Path

# 关注来源枚举（官方文档常用值；未知码原样透传为「来源N」）
USER_SOURCE = {
    "0": "会话",
    "1": "好友消息",
    "2": "二维码",
    "3": "名片",
    "4": "其他",
    "30": "扫一扫",
    "51": "微信支付后界面",
    "57": "公众号文章",
    "75": "公众号搜索",
}

OVERVIEW_COLS = ["日期", "新增关注", "取消关注", "净增关注", "累计关注",
                 "阅读人数", "阅读次数", "分享人数", "分享次数"]
SOURCE_COLS = ["日期", "来源码", "来源", "新增关注", "取消关注"]
ARTICLE_COLS = ["日期", "msgid", "标题", "阅读人数", "阅读次数",
                "分享人数", "分享次数", "收藏次数", "送达人数"]
TOTAL_COLS = ["msgid", "标题", "发表日期", "统计截止", "送达人数", "阅读人数",
              "阅读次数", "分享人数", "分享次数", "收藏次数", "阅读占比"]
PROMO_COLS = ["日期", "文章标题", "豆数", "约合人民币", "当日观察新增关注", "备注"]
PROMO_ORDER_COLS = [
    "订单ID", "下单时间", "开始时间", "结束时间",
    "文章标题", "目标", "状态", "计划时长(小时)",
    "预算(豆)", "实际消耗(豆)", "约合人民币",
    "阅读", "关注", "创建者", "备注",
]
READ_SOURCE_COLS = ["统计起", "统计止", "场景码", "场景", "阅读人数", "分享人数"]

# 图文阅读场景枚举（后台内容分析口径；0–5 为官方旧文档值，6/7 为现行后台常见值；
# 未知码原样透传为「场景N」）
SCENE = {
    "0": "会话",
    "1": "好友消息",
    "2": "朋友圈",
    "3": "腾讯微博",
    "4": "历史消息",
    "5": "其他",
    "6": "看一看/推荐",
    "7": "搜一搜",
}


def log(path: Path, msg: str):
    line = f"[{dt.datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
    print(line)
    if path:
        # 网盘同步客户端会短暂锁住日志文件；重试后仍锁住就放弃写日志，不让日志拖垮拉数
        for attempt in range(3):
            try:
                with open(path, "a", encoding="utf-8") as f:
                    f.write(line + "\n")
                return
            except PermissionError:
                time.sleep(1.5 * (attempt + 1))


def upsert_csv(path: Path, key_cols, rows, cols):
    """按 key_cols 去重更新写回 CSV（按第一列排序）。返回本次写入/更新的行数。"""
    data = {}
    if path.exists():
        with open(path, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                data[tuple(str(r.get(k, "")) for k in key_cols)] = r
    for r in rows:
        data[tuple(str(r.get(k, "")) for k in key_cols)] = {**r}
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for k in sorted(data, key=lambda t: t[0]):
            w.writerow({c: data[k].get(c, "") for c in cols})
    return len(rows)


def ensure_promo(d: Path, logf: Path):
    """投流记录.csv 不存在则从模板创建（豆数据不在任何接口内，只能手工登记）。"""
    promo = d / "投流记录.csv"
    if not promo.exists():
        tpl = Path(__file__).parent.parent / "assets" / "投流记录-模板.csv"
        if tpl.exists():
            promo.write_text(tpl.read_text(encoding="utf-8-sig"), encoding="utf-8-sig")
        else:
            with open(promo, "w", encoding="utf-8-sig", newline="") as f:
                csv.writer(f).writerow(PROMO_COLS)
        log(logf, "已创建 投流记录.csv（需手工登记：豆数不在接口内）")


class Store:
    """一次拉取的落盘器：apply_* 接收接口 list，flush_overview 合并写总览。"""

    def __init__(self, dirpath):
        self.d = Path(dirpath)
        self.d.mkdir(parents=True, exist_ok=True)
        self.logf = self.d / "fetch_log.txt"
        self.overview = {}

    def slot(self, date):
        return self.overview.setdefault(date, {"日期": date})

    def apply_usersummary(self, items, begin, end):
        src_rows = []
        for it in items:
            code = str(it.get("user_source", ""))
            s = self.slot(it.get("ref_date", ""))
            s["新增关注"] = s.get("新增关注", 0) + int(it.get("new_user", 0) or 0)
            s["取消关注"] = s.get("取消关注", 0) + int(it.get("cancel_user", 0) or 0)
            src_rows.append({
                "日期": it.get("ref_date", ""), "来源码": code,
                "来源": USER_SOURCE.get(code, f"来源{code}"),
                "新增关注": it.get("new_user", 0), "取消关注": it.get("cancel_user", 0),
            })
        n = upsert_csv(self.d / "关注来源.csv", ["日期", "来源码"], src_rows, SOURCE_COLS)
        log(self.logf, f"关注来源 {begin}~{end}：{n} 行")

    def apply_usercumulate(self, items, begin, end):
        for it in items:
            self.slot(it.get("ref_date", ""))["累计关注"] = it.get("cumulate_user", "")
        log(self.logf, f"累计关注 {begin}~{end}：{len(items)} 行")

    def apply_read(self, items, target):
        for it in items:
            s = self.slot(it.get("ref_date", target))
            s["阅读人数"] = it.get("read_user", "")
            s["阅读次数"] = it.get("read_count", "")
        log(self.logf, f"阅读总量 {target}：OK")

    def apply_share(self, items, target):
        for it in items:
            s = self.slot(it.get("ref_date", target))
            s["分享人数"] = it.get("share_user", "")
            s["分享次数"] = it.get("share_count", "")
        log(self.logf, f"分享总量 {target}：OK")

    def apply_articlesummary(self, items, target):
        rows = [{
            "日期": it.get("ref_date", target), "msgid": it.get("msgid", ""),
            "标题": it.get("title", ""),
            "阅读人数": it.get("int_page_read_user", 0),
            "阅读次数": it.get("int_page_read_count", 0),
            "分享人数": it.get("share_user", 0),
            "分享次数": it.get("share_count", 0),
            "收藏次数": it.get("add_to_fav_count", 0),
            "送达人数": it.get("target_user", ""),
        } for it in items]
        n = upsert_csv(self.d / "文章明细.csv", ["日期", "msgid"], rows, ARTICLE_COLS)
        log(self.logf, f"文章明细 {target}：{n} 行")

    def apply_articletotal(self, items, begin, end):
        tot_rows, day_rows = [], []
        for it in items:
            details = it.get("details", [])
            agg = {"msgid": it.get("msgid", ""), "标题": it.get("title", ""),
                   "统计截止": details[-1].get("stat_date", "") if details else ""}
            for k, col in (("target_user", "送达人数"),
                           ("int_page_read_user", "阅读人数"),
                           ("int_page_read_count", "阅读次数"),
                           ("share_user", "分享人数"),
                           ("share_count", "分享次数"),
                           ("add_to_fav_count", "收藏次数")):
                vals = [dd.get(k) for dd in details if isinstance(dd.get(k), int)]
                agg[col] = max(vals) if k == "target_user" and vals else sum(vals)
            tot_rows.append(agg)
            for dd in details:
                day_rows.append({
                    "日期": dd.get("stat_date", ""), "msgid": it.get("msgid", ""),
                    "标题": it.get("title", ""),
                    "阅读人数": dd.get("int_page_read_user", 0),
                    "阅读次数": dd.get("int_page_read_count", 0),
                    "分享人数": dd.get("share_user", 0),
                    "分享次数": dd.get("share_count", 0),
                    "收藏次数": dd.get("add_to_fav_count", 0),
                    "送达人数": dd.get("target_user", ""),
                })
        n1 = upsert_csv(self.d / "文章累计.csv", ["msgid"], tot_rows, TOTAL_COLS)
        n2 = upsert_csv(self.d / "文章明细.csv", ["日期", "msgid"], day_rows, ARTICLE_COLS)
        log(self.logf, f"文章累计 {begin}~{end}：{n1} 篇；逐日明细补 {n2} 行")

    def flush_overview(self):
        for s in self.overview.values():
            if isinstance(s.get("新增关注"), int) and isinstance(s.get("取消关注"), int):
                s["净增关注"] = s["新增关注"] - s["取消关注"]
        n = upsert_csv(self.d / "每日总览.csv", ["日期"],
                       list(self.overview.values()), OVERVIEW_COLS)
        log(self.logf, f"每日总览：本次写入/更新 {n} 行")
        ensure_promo(self.d, self.logf)
