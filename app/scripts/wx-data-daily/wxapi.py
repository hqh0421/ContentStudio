# -*- coding: utf-8 -*-
"""
wx-data-daily 公共模块：凭证加载 + access_token（带缓存）+ datacube 请求。
通用实现，不含任何账号专属信息：
  凭证优先级：环境变量 WECHAT_APPID / WECHAT_APPSECRET
            > env 文件（GZH_CREDENTIALS_FILE 指定路径，默认 ~/.wx-gzh-credentials.env）
  env 文件格式（每行 KEY=VALUE，支持 # 注释）：
    WECHAT_APPID=wx1234567890abcdef
    WECHAT_APPSECRET=your_secret_here
  注意：secret 永远只放用户主目录的 env 文件，不要写进任何项目目录 / 文章 / skill 文件。
"""
import json
import os
import time
from pathlib import Path

import requests

API = "https://api.weixin.qq.com"


def load_credentials():
    appid = os.environ.get("WECHAT_APPID", "").strip()
    secret = os.environ.get("WECHAT_APPSECRET", "").strip()
    if appid and secret:
        return appid, secret

    env_file = Path(
        os.environ.get("GZH_CREDENTIALS_FILE")
        or (Path.home() / ".wx-gzh-credentials.env")
    )
    if not env_file.exists():
        raise SystemExit(
            "找不到凭证。请任选其一：\n"
            "  1) 设置环境变量 WECHAT_APPID / WECHAT_APPSECRET\n"
            f"  2) 创建文件 {env_file}，内容两行：\n"
            "     WECHAT_APPID=wx...\n"
            "     WECHAT_APPSECRET=...\n"
        )
    vals = {}
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        vals[k.strip()] = v.strip().strip('"').strip("'")
    appid = vals.get("WECHAT_APPID", "")
    secret = vals.get("WECHAT_APPSECRET", "")
    if not appid or not secret:
        raise SystemExit(f"{env_file} 里缺少 WECHAT_APPID / WECHAT_APPSECRET")
    return appid, secret


def get_token(appid, secret, cache_path=None):
    """取 access_token；cache_path 提供时本地缓存，避免反复消耗配额。"""
    if cache_path:
        cache_path = Path(cache_path)
        if cache_path.exists():
            try:
                c = json.loads(cache_path.read_text(encoding="utf-8"))
                if c.get("expires_at", 0) > time.time() + 60:
                    return c["token"]
            except Exception:
                pass
    r = requests.get(
        f"{API}/cgi-bin/token",
        params={"grant_type": "client_credential", "appid": appid, "secret": secret},
        timeout=30,
    )
    j = r.json()
    if "access_token" not in j:
        hint = ""
        if j.get("errcode") == 40164:
            hint = "（40164=调用方 IP 不在白名单：到公众平台后台「设置与开发→基本配置→IP白名单」添加 errmsg 里给出的出口 IP）"
        raise SystemExit(
            f"获取 access_token 失败 errcode={j.get('errcode')} errmsg={j.get('errmsg')} {hint}"
        )
    if cache_path:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(
            json.dumps(
                {
                    "token": j["access_token"],
                    "expires_at": time.time() + int(j.get("expires_in", 7200)) - 120,
                }
            ),
            encoding="utf-8",
        )
    return j["access_token"]


def post_datacube(token, endpoint, payload):
    """调 datacube 接口。返回 (data|None, error|None)。

    注意：datacube 各接口官方限制每天调用次数（多数为每天 1 次），
    超限时返回 errcode 非 0，调用方应记录并跳过，次日再拉。
    """
    r = requests.post(
        f"{API}/datacube/{endpoint}",
        params={"access_token": token},
        json=payload,
        timeout=30,
    )
    try:
        j = r.json()
    except ValueError:
        return None, f"HTTP {r.status_code}，响应不是 JSON"
    err = j.get("errcode", 0)
    if err:
        return None, f"errcode={err} errmsg={j.get('errmsg')}"
    return j, None
