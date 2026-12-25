# -*- coding: utf-8 -*-
"""生成碧蓝航线皮肤/舰船更新排序索引 resources/metadata/release_order.json。

数据源（全部本地，零额外网络请求）：
- resources/metadata/official/ship_skin_template.json  (shop_id 为全局递增上架序号)
- resources/metadata/official/ship_data_group.json     (code 为图鉴上线顺序兜底)
- resources/metadata/update_report.json                (最近一次 CDN 增量新增皮肤，置顶)
- resources/metadata/ships.json / skins.json
"""

from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa: BLE001
    pass

ROOT = Path(__file__).resolve().parents[1]
MD = ROOT / "resources" / "metadata"
OFF = MD / "official"
OUT = MD / "release_order.json"


def _read_json(path: Path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def main() -> int:
    skins_tpl = _read_json(OFF / "ship_skin_template.json", {})
    groups_tpl = _read_json(OFF / "ship_data_group.json", {})
    skins = _read_json(MD / "skins.json", [])
    ships = _read_json(MD / "ships.json", [])
    update_report = _read_json(MD / "update_report.json", {})

    # 1) ship_skin_template: painting_lower -> (shop_id, ship_group, skin_id)
    paint_shop: dict[str, int] = {}
    group_max_shop: dict[int, int] = {}
    paint_group: dict[str, int] = {}
    max_shop_id = 0

    if isinstance(skins_tpl, dict):
        for sid_str, info in skins_tpl.items():
            if not isinstance(info, dict):
                continue
            pt = (info.get("painting") or "").strip().lower()
            if not pt:
                continue
            try:
                shop_id = int(info.get("shop_id") or 0)
            except (TypeError, ValueError):
                shop_id = 0
            try:
                sg = int(info.get("ship_group") or 0)
            except (TypeError, ValueError):
                sg = 0
            if sg:
                paint_group.setdefault(pt, sg)
            if shop_id > 0:
                if shop_id > paint_shop.get(pt, 0):
                    paint_shop[pt] = shop_id
                if sg and shop_id > group_max_shop.get(sg, 0):
                    group_max_shop[sg] = shop_id
                if shop_id > max_shop_id:
                    max_shop_id = shop_id

    # 2) ship_data_group: group_type -> code (作为无 shop_id 船只的上线顺序兜底)
    group_code: dict[int, int] = {}
    if isinstance(groups_tpl, dict):
        for v in groups_tpl.values():
            if not isinstance(v, dict):
                continue
            gt = int(v.get("group_type") or 0)
            code = int(v.get("code") or 0)
            if gt and code > 0:
                # 归一到 0..60000，低于 shop_id（70000+），保持同大类内越新越大
                group_code[gt] = code

    # 3) CDN 最近一次新增皮肤(update_report.json["added"])：强制置顶
    cdn_added_paints: list[str] = []
    for item in (update_report.get("added") or []):
        if isinstance(item, dict):
            p = (item.get("painting") or "").strip().lower()
            if p and p not in cdn_added_paints:
                cdn_added_paints.append(p)
    cdn_boost: dict[str, int] = {}
    base_boost = max(max_shop_id, 70000) + 1000
    for idx, p in enumerate(reversed(cdn_added_paints)):
        cdn_boost[p] = base_boost + idx

    # 4) 组装 skins_order (painting_lower -> order) & ships_order (ship_name -> order)
    skins_order: dict[str, int] = {}
    ships_order: dict[str, int] = {}

    # 收集每个舰船名在 skins.json 中对应的最大 shop_id / group_code / cdn_boost
    for sk in skins:
        ship_name = (sk.get("ship") or "").strip()
        pt = (sk.get("painting") or "").strip().lower()
        if not pt:
            continue
        ord_val = 0
        if pt in cdn_boost:
            ord_val = cdn_boost[pt]
        elif pt in paint_shop:
            ord_val = paint_shop[pt]
        else:
            sg = paint_group.get(pt, 0)
            if sg and sg in group_code:
                # 基础/免费皮肤按舰船图鉴序号排在商店皮肤下方
                ord_val = group_code[sg]
        if ord_val > 0:
            skins_order[pt] = max(skins_order.get(pt, 0), ord_val)
        if ship_name and ord_val > ships_order.get(ship_name, 0):
            ships_order[ship_name] = ord_val

    # 为仍未在 ships_order 中的船兜底（仅用 < 10000 的普通图鉴号，避免 900xxx/1080xxx 压过商店序号）
    for s in ships:
        nm = (s.get("name") or "").strip()
        if nm and nm not in ships_order:
            no = str(s.get("no") or "")
            if no.isdigit():
                nval = int(no)
                if 0 < nval < 10000:
                    ships_order[nm] = nval

    payload = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "max_shop_id": max_shop_id,
        "cdn_added_count": len(cdn_added_paints),
        "skins_shop_count": len(paint_shop),
        "skins_covered": len(skins_order),
        "ships_covered": len(ships_order),
        "skins_order": skins_order,
        "ships_order": ships_order,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(
        f"[release_order] generated: skins_covered={len(skins_order)} "
        f"(shop={len(paint_shop)}, cdn_new={len(cdn_added_paints)}), "
        f"ships_covered={len(ships_order)}, max_shop_id={max_shop_id}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
