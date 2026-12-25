"""Spine 壁纸导出插件：生成 WE web 壁纸项目（base64 内嵌骨架 + 多贴图）。"""

from __future__ import annotations

import base64
import json
import re
import shutil
from pathlib import Path

from core.registry import ExporterPlugin
from core.wallpaper import (
    SPINE_RUNTIME,
    SPINE_RUNTIME_43,
    WALLPAPER_LAYOUT,
    bg_css_for_skin,
    export_defaults,
    generate_preview_image,
    layout_storage_key,
    preview_palette,
    project_dir_name,
    project_json,
    render_template,
)


def _detect_spine_major(skel: bytes) -> int:
    m = re.search(rb"(\d+)\.\d+(?:\.\d+)?", skel[:64])
    return int(m.group(1)) if m else 3


class WallpaperSpineExporter(ExporterPlugin):
    id = "wallpaper_spine"
    name = "Spine 壁纸导出"

    def export(self, skin: dict, options: dict, out_dir: str) -> str:
        out = Path(out_dir)
        proj = out / project_dir_name(skin["ship"], skin["name"])
        assets = proj / "assets"
        assets.mkdir(parents=True, exist_ok=True)

        src_dir = Path(options["root"]) / "resources" / skin["asset"]["dir"]
        shutil.copy2(WALLPAPER_LAYOUT, proj / "wallpaper-layout.js")

        layers = []
        bg_images = []
        has_login = False
        spine_major = 3
        for layer in skin["asset"]["layers"]:
            if "skel" not in layer:
                # 独立背景图图层（*BG.png，无骨架，如海咲-夜空盛放之花）：
                # 复制进 assets/，由模板铺在角色层下面（与预览 SpinePreview 的 drawBg 同款逻辑）
                if layer.get("bg"):
                    shutil.copy2(src_dir / layer["bg"], assets / layer["bg"])
                    bg_images.append("assets/" + layer["bg"])
                continue
            skel = (src_dir / layer["skel"]).read_bytes()
            spine_major = max(spine_major, _detect_spine_major(skel))
            # 自动检测 login 动画：直接在 skel 二进制里搜动画名字符串
            # （比运行时解析轻量；碧蓝 skel 动画名以可读 ASCII 存储）
            if b"login" in skel:
                has_login = True
            atlas_text = (src_dir / layer["atlas"]).read_text(encoding="utf-8")
            pages = re.findall(r"^([^\r\n]+\.png)\s*$", atlas_text, re.M)
            textures = []
            for page in pages:
                shutil.copy2(src_dir / page, assets / page)
                textures.append({"page": page, "file": "assets/" + page})
            layers.append({
                "name": layer["skel"].replace(".skel", ""),
                "skelData": base64.b64encode(skel).decode("ascii"),
                "atlasText": atlas_text,
                "textures": textures,
            })

        if spine_major >= 4:
            runtime_src = SPINE_RUNTIME_43
            runtime_file = "spine-webgl-4.3.js"
        else:
            runtime_src = SPINE_RUNTIME
            runtime_file = "spine-webgl-3.8.js"
        shutil.copy2(runtime_src, proj / runtime_file)

        # 互动语音：开关开启且本地有该船语音时复制进壁纸并注入运行时配置
        voice_on = bool(options.get("voice", True))
        subtitle_on = bool(options.get("subtitle", True)) and voice_on
        voice_cfg = None
        if voice_on:
            try:
                from core import voice as voice_mod
                painting = skin.get("painting", "")
                ship_id = voice_mod.ship_id_for(painting)
                if ship_id:
                    voice_cfg = voice_mod.export_voice(ship_id, proj / "assets" / "voice", painting=painting)
            except Exception:  # noqa: BLE001
                voice_cfg = None

        # 开场动画：仅皮肤有 login 动画时提供（自动检测）；关闭时不播入场直接待机
        intro_on = bool(options.get("intro", True)) and has_login
        # 互动开关（点击/拖拽触发动画反应）
        interact_on = bool(options.get("interact", True))

        # 交互区域数据：从参考数据集（游戏 prefab 提取的碰撞框）拉取，
        # 加本地磁盘缓存 + 短期负缓存 + 3s 短超时，避免每次导出白等 10~20 秒超时。
        hit_areas = []
        interact_rules = []
        try:
            import time as _time
            import urllib.error as _uerr
            import urllib.parse as _up
            import urllib.request as _req

            painting = skin.get("painting", "")
            cache_dir = Path(options["root"]) / "resources" / "metadata" / "nagami_cache"
            cache_dir.mkdir(parents=True, exist_ok=True)
            # 无代理 opener：系统代理（127.0.0.1:xxxx）会拦截数据站返回 403
            opener = _req.build_opener(_req.ProxyHandler({}))
            opener.addheaders = [("User-Agent", "Mozilla/5.0")]

            def _get_json_cached(cache_name: str, url: str, ttl_ok: int = 86400 * 7, ttl_miss: int = 21600):
                cf = cache_dir / cache_name
                now = _time.time()
                if cf.is_file():
                    try:
                        wrapped = json.loads(cf.read_text(encoding="utf-8"))
                        age = now - float(wrapped.get("_ts", 0))
                        if wrapped.get("_miss"):
                            if age < ttl_miss:
                                return None
                        elif age < ttl_ok:
                            return wrapped.get("data")
                    except Exception:  # noqa: BLE001
                        pass
                try:
                    with opener.open(url, timeout=3) as resp:
                        data = json.load(resp)
                    cf.write_text(json.dumps({"_ts": now, "data": data}, ensure_ascii=False), encoding="utf-8")
                    return data
                except (_uerr.HTTPError, _uerr.URLError, TimeoutError, OSError, ValueError):
                    try:
                        cf.write_text(json.dumps({"_ts": now, "_miss": True}), encoding="utf-8")
                    except Exception:  # noqa: BLE001
                        pass
                    return None

            safe_p = re.sub(r"[^a-zA-Z0-9._-]", "_", painting)
            model_data = _get_json_cached(
                f"model_{safe_p}.json",
                f"https://data.nagami.moe/spine/models/{_up.quote(painting)}.json",
            )
            if isinstance(model_data, dict) and isinstance(model_data.get("hitAreas"), list):
                hit_areas = model_data["hitAreas"]

            # 仅当存在对应模型数据时再查官方点击互动规则（config_client）
            if isinstance(model_data, dict):
                idx = _get_json_cached(
                    "index.json",
                    "https://data.nagami.moe/spine/index.json",
                    ttl_ok=86400,
                    ttl_miss=3600,
                )
                if isinstance(idx, dict):
                    skin_id = next((s.get("id") for s in idx.get("skins", []) if s.get("asset") == painting), None)
                    if skin_id:
                        safe_id = re.sub(r"[^a-zA-Z0-9._-]", "_", str(skin_id))
                        skin_cfg = _get_json_cached(
                            f"skin_{safe_id}.json",
                            f"https://data.nagami.moe/spine/skins/{_up.quote(str(skin_id))}.json",
                        )
                        if isinstance(skin_cfg, dict):
                            cc = ((skin_cfg.get("interaction") or {}).get("drag_data") or {}).get("config_client")
                            if isinstance(cc, list):
                                interact_rules = [r for r in cc if isinstance(r, dict)]
        except Exception as e:  # noqa: BLE001
            print(f"[spine] 交互区域数据拉取失败（降级为无区域）: {e}")

        html = render_template(
            "wallpaper_spine.html",
            SPINE_RUNTIME_FILE=runtime_file,
            SPINE_MAJOR=str(spine_major),
            LAYERS_JSON=json.dumps(layers, ensure_ascii=False),
            BG_IMAGES_JSON=json.dumps(bg_images, ensure_ascii=False),
            TITLE=f"{skin['ship']} · {skin['name']}",
            TITLE_JSON=json.dumps(f"{skin['ship']} · {skin['name']}", ensure_ascii=False),
            BG_CSS=bg_css_for_skin(
                skin, options.get("root"), options.get("bg", "monet"), options.get("bgColor")
            ),
            VOICE_JSON=json.dumps(voice_cfg, ensure_ascii=False) if voice_cfg else "null",
            VOICE="true" if voice_on else "false",
            SUBTITLE="true" if subtitle_on else "false",
            INTRO="true" if intro_on else "false",
            INTERACT="true" if interact_on else "false",
            HIT_AREAS_JSON=json.dumps(hit_areas, ensure_ascii=False),
            INTERACT_RULES_JSON=json.dumps(interact_rules, ensure_ascii=False),
            LAYOUT_STORAGE_KEY=json.dumps(layout_storage_key(skin, "spine"), ensure_ascii=False),
            **export_defaults(options),
        )
        (proj / "index.html").write_text(html, encoding="utf-8")
        (proj / "project.json").write_text(
            json.dumps(
                project_json(
                    f"{skin['ship']} · {skin['name']}",
                    scale=options.get("scale", 100),
                    offset_x=options.get("offsetX", 0),
                    offset_y=options.get("offsetY", 0),
                    alignment=options.get("alignment", 0),
                    animations=options.get("animations") or [],
                    animation=options.get("animation") or "",
                    spine=True,
                    voice=voice_on,
                    subtitle=subtitle_on,
                    intro=intro_on,
                    interact=bool(options.get("interact", True)),
                ),
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        # 兜底封面：正常 UI 导出会由前端截取完整立绘帧并覆盖此文件；
        # 无预览上下文的导出也保证 preview.jpg 真实存在（优先含独立背景图时也至少保底生成）。
        generate_preview_image(
            proj,
            palette=preview_palette(skin, options.get("root")),
            bg=options.get("bg", "monet"),
            bg_color=options.get("bgColor"),
            title=f"{skin['ship']} · {skin['name']}",
        )
        return str(proj)
