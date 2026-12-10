# -*- coding: utf-8 -*-
"""
通道 A · 官方 datacube API 每日拉数（需微信认证账号；数据 T+1）。
未认证号调用会报 errcode=48001（api unauthorized）——请改用通道 B：fetch_web.py。

用法：
  python fetch_daily.py --dir <数据目录>                     # 拉昨天（日常每日一跑）
  python fetch_daily.py --dir <数据目录> --date 2026-09-01   # 拉指定日期
  python fetch_daily.py --dir <数据目录> --backfill 7        # 首跑：关注类 7 天窗口一次回填
                                                             #       + 30 天窗口文章累计明细
产出 CSV / 周报 / 口径说明见 ../SKILL.md 与 datastore.py。
"""
import argparse
import datetime as dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from wxapi import load_credentials, get_token, post_datacube  # noqa: E402
from datastore import Store, log  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description="公众号 datacube 每日拉数（官方 API 通道）")
    ap.add_argument("--dir", required=True, help="数据目录（CSV 存放处）")
    ap.add_argument("--date", help="拉取日期 YYYY-MM-DD，默认昨天")
    ap.add_argument("--backfill", type=int, default=0,
                    help="首跑回填天数（关注类≤7 天窗口一次拉；文章累计按 30 天窗口）")
    args = ap.parse_args()

    store = Store(args.dir)
    target = args.date or str(dt.date.today() - dt.timedelta(days=1))
    if args.backfill > 0:
        begin = str(dt.date.today() - dt.timedelta(days=min(args.backfill, 7)))
        end = str(dt.date.today() - dt.timedelta(days=1))
    else:
        begin = end = target

    appid, secret = load_credentials()
    token = get_token(appid, secret, cache_path=store.d / ".token.json")

    unauthorized = False

    def call(endpoint, payload, handler, ok_msg=None):
        nonlocal unauthorized
        j, err = post_datacube(token, endpoint, payload)
        if err:
            if "48001" in err:
                unauthorized = True
            log(store.logf, f"{endpoint} 失败：{err}")
            return
        handler(j.get("list", []))

    call("getusersummary", {"begin_date": begin, "end_date": end, "source": 0},
         lambda items: store.apply_usersummary(items, begin, end))
    call("getusercumulate", {"begin_date": begin, "end_date": end},
         lambda items: store.apply_usercumulate(items, begin, end))
    call("getuserread", {"begin_date": target, "end_date": target},
         lambda items: store.apply_read(items, target))
    call("getusershare", {"begin_date": target, "end_date": target},
         lambda items: store.apply_share(items, target))
    call("getarticlesummary", {"begin_date": target, "end_date": target},
         lambda items: store.apply_articlesummary(items, target))

    if args.backfill > 0 or args.date:
        b30 = str(dt.date.today() - dt.timedelta(days=30))
        e30 = str(dt.date.today() - dt.timedelta(days=1))
        call("getarticletotal", {"begin_date": b30, "end_date": e30},
             lambda items: store.apply_articletotal(items, b30, e30))

    store.flush_overview()

    if unauthorized:
        log(store.logf, "⚠️ errcode=48001：本号未获「数据统计接口」权限（该接口仅对微信认证"
                        "账号开放）。请改用通道 B：fetch_web.py（opencli 登录后台 web 接口，"
                        "任何号可用）。")
    else:
        log(store.logf, "本次拉取完成。")


if __name__ == "__main__":
    main()
