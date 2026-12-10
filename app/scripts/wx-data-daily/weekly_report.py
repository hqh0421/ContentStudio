# -*- coding: utf-8 -*-
"""
从 fetch_daily.py 维护的 CSV 生成运营周报（markdown）。

用法：
  python weekly_report.py --dir <数据目录>            # 最近 7 天
  python weekly_report.py --dir <数据目录> --days 14
产出：
  <数据目录>/数据周报.md（覆盖式重写，历史数据都在 CSV 里不会丢）
"""
import argparse
import csv
import datetime as dt
from pathlib import Path


def read_csv(path: Path):
    if not path.exists():
        return []
    with open(path, encoding="utf-8-sig", newline="") as f:
        return [r for r in csv.DictReader(f)]


def num(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def main():
    ap = argparse.ArgumentParser(description="公众号数据周报")
    ap.add_argument("--dir", required=True)
    ap.add_argument("--days", type=int, default=7)
    args = ap.parse_args()
    d = Path(args.dir)

    today = dt.date.today()
    since = str(today - dt.timedelta(days=args.days))

    overview = [r for r in read_csv(d / "每日总览.csv") if r["日期"] >= since]
    overview.sort(key=lambda r: r["日期"])
    articles = [r for r in read_csv(d / "文章明细.csv") if r["日期"] >= since]
    sources = [r for r in read_csv(d / "关注来源.csv") if r["日期"] >= since]
    promo = [r for r in read_csv(d / "投流记录.csv") if r.get("日期", "") >= since]

    L = []
    L.append(f"# 公众号数据周报（{since} ~ {today - dt.timedelta(days=1)}）")
    L.append("")
    L.append(f"> 生成时间：{today} · 数据源：公众号数据接口（官方 API 或后台 web 通道，T+1）· 明细见本目录 CSV")
    L.append("")

    # 一、总览
    L.append("## 一、七日总览")
    L.append("")
    if overview:
        new_sum = sum(num(r["新增关注"]) for r in overview)
        cancel_sum = sum(num(r["取消关注"]) for r in overview)
        net = new_sum - cancel_sum
        last_cum = next((r["累计关注"] for r in reversed(overview) if r["累计关注"]), "—")
        read_days = [r for r in overview if num(r["阅读人数"]) > 0]
        avg_read = (sum(num(r["阅读人数"]) for r in read_days) // len(read_days)) if read_days else 0
        L.append(f"- 新增关注 **{new_sum}**，取消 **{cancel_sum}**，净增 **{net:+d}**；期末累计 **{last_cum}**")
        if new_sum:
            rate = cancel_sum / new_sum * 100
            flag = " ⚠️ 偏高，检查新关注来源质量" if rate > 50 else ""
            L.append(f"- 取关/新增比 **{rate:.0f}%**{flag}")
        L.append(f"- 日均阅读人数 **{avg_read}**（有阅读数据的 {len(read_days)} 天）")
        L.append("")
        L.append("| 日期 | 新增 | 取关 | 净增 | 累计 | 阅读人数 | 分享人数 |")
        L.append("|---|---|---|---|---|---|---|")
        for r in overview:
            L.append(f"| {r['日期']} | {r['新增关注']} | {r['取消关注']} | {r['净增关注']} "
                     f"| {r['累计关注']} | {r['阅读人数']} | {r['分享人数']} |")
    else:
        L.append("（本窗口暂无总览数据，先跑 fetch_daily.py）")
    L.append("")

    # 二、文章表现
    L.append("## 二、文章表现（近 %d 天有数据的）" % args.days)
    L.append("")
    if articles:
        agg = {}
        for r in articles:
            a = agg.setdefault((r["msgid"], r["标题"]),
                               {"read": 0, "read_cnt": 0, "share": 0, "fav": 0, "days": set()})
            a["read"] += num(r["阅读人数"])
            a["read_cnt"] += num(r["阅读次数"])
            a["share"] += num(r["分享人数"])
            a["fav"] += num(r["收藏次数"])
            a["days"].add(r["日期"])
        ranked = sorted(agg.items(), key=lambda kv: -kv[1]["read"])
        L.append("| 标题 | 窗口内阅读人数 | 阅读次数 | 分享人数 | 收藏 | 有数据天数 |")
        L.append("|---|---|---|---|---|---|")
        for (mid, title), a in ranked[:10]:
            t = (title or mid)[:40]
            L.append(f"| {t} | {a['read']} | {a['read_cnt']} | {a['share']} | {a['fav']} | {len(a['days'])} |")
        L.append("")
        L.append("> 注：后台 web 通道只提供「阅读人数」口径，其余列为 0 表示接口未提供该字段。")
    else:
        L.append("（本窗口暂无文章明细数据）")
    L.append("")

    # 三、关注来源
    L.append("## 三、关注来源")
    L.append("")
    if sources:
        src = {}
        for r in sources:
            s = src.setdefault(r["来源"], [0, 0])
            s[0] += num(r["新增关注"])
            s[1] += num(r["取消关注"])
        L.append("| 来源 | 新增 | 取关 |")
        L.append("|---|---|---|")
        for k, (n1, n2) in sorted(src.items(), key=lambda kv: -kv[1][0]):
            L.append(f"| {k} | {n1} | {n2} |")
        L.append("")
        L.append("> 注：「付费推广/投流」带来的关注在官方接口里不单列来源码，")
        L.append("> 投流效果以 投流记录.csv 手工登记对账为准。")
    else:
        L.append("（本窗口暂无来源数据）")
    L.append("")

    # 四、投流复盘
    L.append("## 四、投流复盘（手工登记）")
    L.append("")
    if promo:
        beans = sum(num(r["豆数"]) for r in promo)
        money = sum(float(r["约合人民币"] or 0) for r in promo if r.get("约合人民币"))
        follows = sum(num(r["当日观察新增关注"]) for r in promo)
        L.append(f"- 本窗口登记投流 {len(promo)} 笔：豆 **{beans}**（约 ¥{money:.0f}），观察新增关注 **{follows}**")
        if follows and money:
            L.append(f"- 粗算 CPA ≈ **¥{money / follows:.1f} / 关注**（口径：登记日观察值，未扣自然增长，偏保守）")
        L.append("")
        L.append("| 日期 | 文章 | 豆数 | 约合¥ | 观察新增 | 备注 |")
        L.append("|---|---|---|---|---|---|")
        for r in promo:
            L.append(f"| {r['日期']} | {r.get('文章标题','')} | {r['豆数']} | {r.get('约合人民币','')} "
                     f"| {r.get('当日观察新增关注','')} | {r.get('备注','')} |")
        L.append("")
        L.append("> 建议判定：投后盯 7 天——取关率低且这批人持续读后续文章 → 可加量；只涨数不读数 → 停。")
    else:
        L.append("（本窗口无投流登记。投过流记得补录 投流记录.csv）")
    L.append("")

    out = d / "数据周报.md"
    out.write_text("\n".join(L), encoding="utf-8")
    print(f"✓ 周报已生成：{out}")


if __name__ == "__main__":
    main()
