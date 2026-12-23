"""官方 Live2D 交互配置（ship_l2d.json）查询模块。

通过 resources/metadata/official/ship_skin_template.json 建立 painting → ship_skin_id 映射，
再从 resources/metadata/official/ship_l2d.json 提取该皮肤的全部官方交互规则条目。
供预览后端 API（/api/l2d/config）与 Live2D 壁纸导出器（内嵌离线数据）共用。
"""

from __future__ import annotations

import json
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OFFICIAL_DIR = ROOT / "resources" / "metadata" / "official"
SKIN_TEMPLATE_PATH = OFFICIAL_DIR / "ship_skin_template.json"
SHIP_L2D_PATH = OFFICIAL_DIR / "ship_l2d.json"

# 仅保留运行时交互与命中区展示需要的字段，避免导出 HTML 冗余膨胀
KEEP_KEYS = (
    "id",
    "draw_able_name",
    "parameter",
    "range",
    "range_abs",
    "start_value",
    "offset_x",
    "offset_y",
    "drag_direct",
    "smooth",
    "revert",
    "revert_smooth",
    "revert_idle_index",
    "parts_data",
    "action_trigger",
    "action_trigger_active",
    "relation_parameter",
    "listener_data",
    "ignore_react",
    "ignore_action",
)

_LOCK = threading.Lock()
_CACHE: dict = {
    "skin_mtime": None,
    "l2d_mtime": None,
    "painting_to_sids": {},
    "by_skin_id": {},
}


def _mtime(path: Path) -> float | None:
    try:
        return path.stat().st_mtime
    except OSError:
        return None


def _slim_entry(raw: dict) -> dict:
    out: dict = {}
    for k in KEEP_KEYS:
        if k in raw:
            v = raw[k]
            if v != "" and v is not None:
                out[k] = v
    return out


def _ensure_loaded() -> None:
    sm = _mtime(SKIN_TEMPLATE_PATH)
    lm = _mtime(SHIP_L2D_PATH)
    with _LOCK:
        if _CACHE["skin_mtime"] == sm and _CACHE["l2d_mtime"] == lm:
            return
        p2s: dict[str, list[int]] = {}
        if sm is not None:
            try:
                skins = json.loads(SKIN_TEMPLATE_PATH.read_text(encoding="utf-8"))
                for v in skins.values():
                    if not isinstance(v, dict):
                        continue
                    painting = str(v.get("painting") or "").strip().lower()
                    sid = v.get("id")
                    if painting and isinstance(sid, (int, str)):
                        try:
                            p2s.setdefault(painting, []).append(int(sid))
                        except ValueError:
                            pass
            except (OSError, json.JSONDecodeError):
                p2s = {}
        by_sid: dict[int, list[dict]] = {}
        if lm is not None:
            try:
                l2d = json.loads(SHIP_L2D_PATH.read_text(encoding="utf-8"))
                for v in l2d.values():
                    if not isinstance(v, dict):
                        continue
                    sid = v.get("ship_skin_id")
                    if sid is None:
                        continue
                    try:
                        sid_int = int(sid)
                    except (TypeError, ValueError):
                        continue
                    by_sid.setdefault(sid_int, []).append(_slim_entry(v))
            except (OSError, json.JSONDecodeError):
                by_sid = {}
        for lst in by_sid.values():
            lst.sort(key=lambda e: int(e.get("id") or 0))
        _CACHE["skin_mtime"] = sm
        _CACHE["l2d_mtime"] = lm
        _CACHE["painting_to_sids"] = p2s
        _CACHE["by_skin_id"] = by_sid


def ship_l2d_for(painting: str) -> dict:
    """按 painting 返回官方 ship_l2d 配置：{skinId, entries}。无数据时 entries=[]。"""
    key = (painting or "").strip().lower()
    if not key:
        return {"skinId": None, "entries": []}
    _ensure_loaded()
    with _LOCK:
        sids = _CACHE["painting_to_sids"].get(key) or []
        by_sid = _CACHE["by_skin_id"]
        for sid in sids:
            if sid in by_sid:
                return {"skinId": sid, "entries": by_sid[sid]}
        # 兼容官方 ship_l2d 偶发漏写末尾皮肤序号（如诺曼底 nuomandi_2: 模板 805041 vs l2d 表 80504）
        known_sids = {s for lst in _CACHE["painting_to_sids"].values() for s in lst}
        for sid in sids:
            if sid % 10 == 1:
                short_sid = sid // 10
                if short_sid in by_sid and short_sid not in known_sids:
                    return {"skinId": sid, "entries": by_sid[short_sid]}
        return {"skinId": sids[0] if sids else None, "entries": []}
