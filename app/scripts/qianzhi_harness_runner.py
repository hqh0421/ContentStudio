# -*- coding: utf-8 -*-
"""
ContentStudio · Embedded Qianzhi-Harness SDK Runner

Runs Qianzhi-Harness directly in-process (zero external server, zero CLI dependency)
using the user's own OpenAI-compatible LLM API (DeepSeek / GLM / OpenAI / Ollama / etc.)
with 5-layer deterministic harness, SQLite WAL checkpoints, and workspace path guardrails.

Input (JSON via stdin):
  {
    "mode": "run" | "probe",
    "run_id": "rj_...",
    "workspace": "D:\\AI\\creator-video-studio",
    "data_dir": "D:\\AI\\ContentStudio\\app\\data",
    "skill": "video-studio-pipeline",
    "prompt": "...",
    "profile": "balanced",
    "max_steps": 12,
    "model": { "base_url": "...", "model": "...", "api_key": "..." }
  }
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from qianzhi_harness import (
    GuardrailMiddleware,
    GuardrailVerdict,
    HostTool,
    HumanMessage,
    OpenAICompatibleChatModel,
    SqliteAgentStore,
    __version__ as HARNESS_VERSION,
    create_harness_loop,
)


def log(line: str) -> None:
    print(line, flush=True)


def _safe_resolve(workspace: Path, rel_path: str) -> Path:
    clean = str(rel_path or "").lstrip("/\\")
    full = (workspace / clean).resolve()
    ws = workspace.resolve()
    try:
        full.relative_to(ws)
    except ValueError as exc:
        raise ValueError(f"路径越界被拦截：{rel_path}") from exc
    return full


def _load_skill_text(skill_name: str, workspace: Path, data_dir: Path) -> dict[str, str]:
    if not skill_name:
        return {}
    candidates = [
        Path.home() / ".agents" / "skills" / skill_name / "SKILL.md",
        data_dir / "skills" / skill_name / "SKILL.md",
        workspace / "skills" / skill_name / "SKILL.md",
    ]
    for c in candidates:
        if c.is_file():
            try:
                txt = c.read_text(encoding="utf-8")
                log(f"[harness] 已挂载技能规范：{skill_name} ({len(txt)} 字符)")
                return {skill_name: txt[:6000]}
            except OSError:
                pass
    return {}


class ListArgs(BaseModel):
    subdir: str = Field(default="", description="工作区相对子目录，留空列根目录、projects、vault")


class ReadArgs(BaseModel):
    rel_path: str = Field(..., description="工作区内相对路径，如 projects/ep001-2026-ai-review/script.md")
    max_chars: int = Field(default=6000, ge=200, le=20000)


class WriteArgs(BaseModel):
    rel_path: str = Field(..., description="仅允许写入 projects/ 或 cloud-studio/jobs/ 下的文件")
    content: str = Field(..., description="UTF-8 文件全文")


class TtsCheckArgs(BaseModel):
    text: str = Field(..., description="待检查的口播脚本文本")


class GateArgs(BaseModel):
    slug: str = Field(..., description="projects/ 下的视频工程目录名，如 ep001-2026-ai-review")


def build_workspace_tools(workspace: Path) -> tuple[list[HostTool], GuardrailMiddleware]:
    ws_root = workspace.resolve()

    async def list_workspace_assets(args: dict[str, Any], scope: Any) -> str:
        sub = str(args.get("subdir") or "").strip()
        target = _safe_resolve(ws_root, sub) if sub else ws_root
        log(f"[tool] list_workspace_assets({sub or '.'})")
        if not target.exists():
            return json.dumps({"exists": False, "path": sub}, ensure_ascii=False)
        items = []
        for entry in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name))[:60]:
            if entry.name.startswith(".") or entry.name in ("node_modules", "__pycache__"):
                continue
            items.append({
                "name": entry.name,
                "type": "dir" if entry.is_dir() else "file",
                "bytes": entry.stat().st_size if entry.is_file() else None,
            })
        return json.dumps({"dir": sub or ".", "items": items}, ensure_ascii=False)

    async def read_workspace_file(args: dict[str, Any], scope: Any) -> str:
        rel = str(args.get("rel_path") or "")
        limit = int(args.get("max_chars") or 6000)
        log(f"[tool] read_workspace_file({rel})")
        full = _safe_resolve(ws_root, rel)
        if not full.is_file():
            return json.dumps({"error": f"文件不存在: {rel}"}, ensure_ascii=False)
        txt = full.read_text(encoding="utf-8", errors="replace")
        return txt[:limit] + ("\n…(已截断)" if len(txt) > limit else "")

    async def write_workspace_file(args: dict[str, Any], scope: Any) -> str:
        rel = str(args.get("rel_path") or "")
        content = str(args.get("content") or "")
        log(f"[tool] write_workspace_file({rel}, {len(content)} chars)")
        full = _safe_resolve(ws_root, rel)
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_text(content, encoding="utf-8")
        return json.dumps({"ok": True, "rel_path": rel, "bytes": full.stat().st_size}, ensure_ascii=False)

    async def check_tts_pronunciation(args: dict[str, Any], scope: Any) -> str:
        txt = str(args.get("text") or "")
        log(f"[tool] check_tts_pronunciation({len(txt)} chars)")
        gate_dir = ws_root / "gate"
        if not (gate_dir / "tts_pronunciation_guard.py").is_file():
            return json.dumps({"ok": False, "error": "工作区未包含 gate/tts_pronunciation_guard.py"}, ensure_ascii=False)
        sys.path.insert(0, str(gate_dir))
        from tts_pronunciation_guard import normalize_for_tts  # type: ignore

        tts_text, warnings = normalize_for_tts(txt)
        return json.dumps({"tts_text": tts_text, "warnings": warnings}, ensure_ascii=False)

    async def run_video_gate(args: dict[str, Any], scope: Any) -> str:
        slug = str(args.get("slug") or "").strip()
        log(f"[tool] run_video_gate({slug})")
        proj_dir = _safe_resolve(ws_root, f"projects/{slug}")
        gate_py = ws_root / "gate" / "video_publish_gate.py"
        if not gate_py.is_file() or not proj_dir.is_dir():
            return json.dumps({"ok": False, "error": f"工程或闸门脚本不存在: {slug}"}, ensure_ascii=False)
        proc = subprocess.run(
            [sys.executable, str(gate_py), str(proj_dir)],
            cwd=str(ws_root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=90,
        )
        return json.dumps(
            {"ok": proc.returncode == 0, "exit_code": proc.returncode, "output": (proc.stdout + proc.stderr)[-3000:]},
            ensure_ascii=False,
        )

    def workspace_guard(tool_name: str, args: dict[str, Any]) -> GuardrailVerdict:
        # 严格路径沙箱：写文件只允许落 projects/ 或 cloud-studio/jobs/
        if tool_name == "write_workspace_file":
            rel = str(args.get("rel_path") or "").replace("\\", "/").lstrip("/")
            if ".." in rel.split("/") or not (rel.startswith("projects/") or rel.startswith("cloud-studio/jobs/")):
                return GuardrailVerdict(allow=False, reason="安全护栏：只允许写入 projects/ 或 cloud-studio/jobs/ 下的文件")
        if tool_name in ("read_workspace_file", "list_workspace_assets"):
            rel = str(args.get("rel_path") or args.get("subdir") or "").replace("\\", "/")
            if ".." in rel.split("/"):
                return GuardrailVerdict(allow=False, reason="安全护栏：禁止越界访问工作区外部路径")
        return GuardrailVerdict(allow=True)

    tools = [
        HostTool(
            name="list_workspace_assets",
            description="列出本地视频资产工作区内的目录与文件（projects / vault/voices / vault/avatars / vault/library）",
            args_schema=ListArgs,
            coroutine=list_workspace_assets,
        ),
        HostTool(
            name="read_workspace_file",
            description="读取工作区内的脚本、project.json、publish-pack.md、voices.json 等文本文件",
            args_schema=ReadArgs,
            coroutine=read_workspace_file,
        ),
        HostTool(
            name="write_workspace_file",
            description="在工作区 projects/ 或 cloud-studio/jobs/ 下新建或更新脚本、配置、发布包文件",
            args_schema=WriteArgs,
            coroutine=write_workspace_file,
        ),
        HostTool(
            name="check_tts_pronunciation",
            description="对口播脚本文本执行中文多音字（得/落/重/调/26年）与读音陷阱预检",
            args_schema=TtsCheckArgs,
            coroutine=check_tts_pronunciation,
        ),
        HostTool(
            name="run_video_gate",
            description="对 projects/<slug> 视频工程运行发布前技术与红线自动闸门",
            args_schema=GateArgs,
            coroutine=run_video_gate,
        ),
    ]
    guardrails = GuardrailMiddleware(tool_guardrails=[workspace_guard], fail_mode="abort_message")
    return tools, guardrails


async def run_main(payload: dict[str, Any]) -> int:
    mode = str(payload.get("mode") or "run")
    run_id = str(payload.get("run_id") or "qh_run")
    workspace = Path(str(payload.get("workspace") or os.getcwd())).resolve()
    data_dir = Path(str(payload.get("data_dir") or workspace)).resolve()
    skill = str(payload.get("skill") or "").strip()
    prompt = str(payload.get("prompt") or "").strip()
    profile = str(payload.get("profile") or "balanced")
    if profile not in ("guarded", "balanced", "autonomous"):
        profile = "balanced"
    max_steps = max(2, min(int(payload.get("max_steps") or 12), 24))

    mcfg = payload.get("model") or {}
    base_url = str(mcfg.get("base_url") or "").strip()
    model_name = str(mcfg.get("model") or "").strip()
    api_key = str(mcfg.get("api_key") or "").strip()
    if not base_url or not model_name or not api_key:
        log("[error] 未配置大模型 API：请先在右上角「设置 → ① 写作模型」填写 Base URL、模型名与 API Key。")
        return 2

    model = OpenAICompatibleChatModel(
        base_url=base_url,
        model=model_name,
        api_key=api_key,
        timeout=90.0,
        max_retries=2,
        temperature=0.2,
    )

    if mode == "probe":
        msg = await model.ainvoke([HumanMessage(content="只回复四个字：内嵌连通")])
        reply = str(msg.content or "").strip()
        log(json.dumps({
            "ok": True,
            "sdk_version": HARNESS_VERSION,
            "model": model_name,
            "reply": reply[:80],
        }, ensure_ascii=False))
        return 0

    log(f"[qianzhi-harness v{HARNESS_VERSION}] 内嵌 SDK 启动 · profile={profile} · model={model_name}")
    log(f"[workspace] {workspace}")

    ckpt_db = data_dir / "qianzhi_harness_checkpoints.db"
    ckpt_db.parent.mkdir(parents=True, exist_ok=True)
    store = SqliteAgentStore(str(ckpt_db))
    await store.setup()

    tools, guardrails = build_workspace_tools(workspace)
    skills = _load_skill_text(skill, workspace, data_dir)

    system_prompt = (
        "你是 ContentStudio 内嵌的 Qianzhi-Harness 执行大脑，专门协助创作者在本地工作区完成"
        "视频工程策划、口播脚本精修、多音字预检、资产盘点与发布闸门核验。\n"
        "铁律：\n"
        "1. 绝不自动对外发布任何内容，所有对外平台操作只停留在草稿/发布包准备阶段。\n"
        "2. 涉及工作区文件时，先用工具读取真实文件，禁止编造数据或文件路径。\n"
        "3. 输出简明中文结论，列出修改的文件路径与下一步建议。"
    )

    loop = create_harness_loop(
        model=model,
        tools=tools,
        system_prompt=system_prompt,
        checkpointer=store,
        max_steps=max_steps,
        skills=skills or None,
        profile=profile,  # type: ignore[arg-type]
        extra_middleware=[guardrails],
    )

    state = await loop.ainvoke(
        {"messages": [HumanMessage(content=prompt)]},
        {"configurable": {"thread_id": run_id}},
    )
    messages = state.get("messages") or []
    final_msg = messages[-1] if messages else None
    content = str(getattr(final_msg, "content", "") or "").strip()
    steps_used = state.get("qianzhi_model_calls", 0)
    log(f"\n--- Qianzhi-Harness 输出（共 {steps_used} 步 · SQLite Checkpoint 已落盘）---\n")
    log(content or "(模型未返回正文)")
    return 0


if __name__ == "__main__":
    try:
        raw_in = sys.stdin.read()
        payload = json.loads(raw_in) if raw_in.strip() else {}
        code = asyncio.run(run_main(payload))
        sys.exit(code)
    except Exception as exc:
        log(f"[qianzhi-harness error] {type(exc).__name__}: {exc}")
        sys.exit(1)
