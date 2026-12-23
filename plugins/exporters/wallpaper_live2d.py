"""Live2D 壁纸导出插件：生成 WE web 壁纸项目（pixi + Cubism 运行时）。"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from core.registry import ExporterPlugin
from core.wallpaper import (
    L2D_APP,
    L2D_CORE,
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


class WallpaperLive2DExporter(ExporterPlugin):
    id = "wallpaper_live2d"
    name = "Live2D 壁纸导出"

    def export(self, skin: dict, options: dict, out_dir: str) -> str:
        out = Path(out_dir)
        proj = out / project_dir_name(skin["ship"], skin["name"])
        model_dir = proj / "assets" / "model"
        model_dir.mkdir(parents=True, exist_ok=True)

        src_dir = Path(options["root"]) / "resources" / skin["asset"]["dir"]
        # 复制模型目录全部文件（model3.json/moc3/贴图/动作）
        for f in src_dir.rglob("*"):
            if f.is_file():
                rel = f.relative_to(src_dir)
                dst = model_dir / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, dst)

        shutil.copy2(L2D_CORE, proj / "live2dcubismcore.min.js")
        shutil.copy2(L2D_APP, proj / "live2d-app.js")
        shutil.copy2(WALLPAPER_LAYOUT, proj / "wallpaper-layout.js")

        cfg = {"model": "assets/model/" + skin["asset"]["model"]}
        # WE 面板开关默认值：语音开、开场动画开、互动开、鼠标追踪开（用户在 WE 右侧面板可随时切换）。
        # 任一开关关闭 → 壁纸不引入对应功能与控件：语音关闭时也不复制语音文件。
        voice_on = bool(options.get("voice", True))
        subtitle_on = bool(options.get("subtitle", True)) and voice_on
        intro_on = bool(options.get("intro", True))
        interact_on = bool(options.get("interact", True))
        track_on = bool(options.get("track", True))
        # 互动语音：开关开启且本地有该船语音时复制进壁纸并注入运行时配置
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
        # 官方 ship_l2d 交互配置（内嵌进壁纸 HTML，离线可用）
        ship_l2d_cfg = {"skinId": None, "entries": []}
        try:
            from core import l2d_cfg as l2d_cfg_mod
            ship_l2d_cfg = l2d_cfg_mod.ship_l2d_for(skin.get("painting", ""))
        except Exception:  # noqa: BLE001
            ship_l2d_cfg = {"skinId": None, "entries": []}
        html = render_template(
            "wallpaper_live2d.html",
            L2D_CONFIG_JSON=json.dumps(cfg, ensure_ascii=False),
            L2D_VOICE_JSON=json.dumps(voice_cfg, ensure_ascii=False) if voice_cfg else "null",
            L2D_SHIP_CFG_JSON=json.dumps(ship_l2d_cfg, ensure_ascii=False),
            L2D_TITLE_JSON=json.dumps(f"{skin['ship']} · {skin['name']}", ensure_ascii=False),
            BG_CSS=bg_css_for_skin(
                skin, options.get("root"), options.get("bg", "monet"), options.get("bgColor")
            ),
            L2D_ANIM=options.get("animation", "") or "",
            VOICE="true" if voice_on else "false",
            SUBTITLE="true" if subtitle_on else "false",
            INTRO="true" if intro_on else "false",
            INTERACT="true" if interact_on else "false",
            TRACK="true" if track_on else "false",
            LAYOUT_STORAGE_KEY=json.dumps(layout_storage_key(skin, "live2d"), ensure_ascii=False),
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
                    l2d=True,
                    voice=voice_on,
                    subtitle=subtitle_on,
                    intro=intro_on,
                    interact=interact_on,
                    track=track_on,
                ),
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        # 兜底封面：正常 UI 导出会由前端截取完整立绘帧并覆盖此文件；
        # 无预览上下文的导出也保证 preview.jpg 真实存在。
        generate_preview_image(
            proj,
            palette=preview_palette(skin, options.get("root")),
            bg=options.get("bg", "monet"),
            bg_color=options.get("bgColor"),
            title=f"{skin['ship']} · {skin['name']}",
        )
        return str(proj)
