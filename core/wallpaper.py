"""壁纸项目生成公共工具：模板渲染、project.json、背景样式。"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import uuid
from pathlib import Path

from core.palette import extract_palette, find_palette_source, mode_css

ROOT = Path(__file__).resolve().parent.parent
TEMPLATES = ROOT / "templates"
L2D_APP = TEMPLATES / "live2d-app.js"
WALLPAPER_LAYOUT = TEMPLATES / "wallpaper-layout.js"

# WE 封面文件：project.json 的 preview 字段指向它。必须是真实存在的文件——
# WE 找不到 preview 会导致壁纸列表封面空白或报图标错误。
PREVIEW_NAME = "preview.jpg"
_PREVIEW_MAX = (1280, 1280)
_PREVIEW_FALLBACK_PALETTE = ["#1d3f6e", "#0e1b33", "#13294d", "#0b0f17"]
_HEX6_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
# Pillow 不可用/封面绘制彻底失败时的兜底 JPEG（160×90 纯色 #182438，376B）。
_FALLBACK_PREVIEW_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUf"
    "GhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgo"
    "KCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABaAKADASIAAhEBAxEB/8QAFQAB"
    "AQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAA"
    "AAT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCBgLkwAAAAAAAAAAAAAAAAAAAAAAAA"
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    "AAAAAAAAAAAAAD//2Q=="
)


def _vendor_file(name: str) -> Path:
    """运行时 JS 文件定位：开发版在 frontend/public/vendor，打包版在 frontend/dist/vendor（vite 把 public 复制到 dist）。"""
    for base in (ROOT / "frontend" / "public" / "vendor", ROOT / "frontend" / "dist" / "vendor"):
        p = base / name
        if p.exists():
            return p
    return ROOT / "frontend" / "public" / "vendor" / name


SPINE_RUNTIME = _vendor_file("spine-webgl-3.8.js")
SPINE_RUNTIME_43 = _vendor_file("spine-webgl-4.3.js")
L2D_CORE = _vendor_file("live2dcubismcore.min.js")

# 与 wallpaper-layout.js 的 ALIGN_ORDER / project.json combo 选项顺序一致
ALIGN_NAMES = ["center", "left-top", "right-top", "left-bottom", "right-bottom"]
ALIGN_LABELS = ["居中", "左上", "右上", "左下", "右下"]

BG_STYLES = {
    "solid": "background: linear-gradient(180deg, #182438, #0b0f17);",
    "gradient": "background: linear-gradient(135deg, #1d3f6e, #0e1b33 55%, #13294d);",
    "monet": (
        "background: radial-gradient(60% 70% at 20% 25%, rgba(122,92,255,.35), transparent 60%),"
        "radial-gradient(55% 65% at 80% 20%, rgba(58,167,255,.3), transparent 60%),"
        "radial-gradient(70% 80% at 50% 95%, rgba(255,122,92,.22), transparent 60%),"
        "linear-gradient(160deg, #141b2e, #0b0f17);"
    ),
    "frost": (
        "background: radial-gradient(45% 55% at 30% 30%, rgba(58,167,255,.25), transparent 60%),"
        "radial-gradient(45% 55% at 75% 70%, rgba(122,92,255,.22), transparent 60%),"
        "linear-gradient(180deg, #101826, #0b0f17);"
    ),
    "star": (
        "background: radial-gradient(1.5px 1.5px at 20% 30%, rgba(255,255,255,.7), transparent 60%),"
        "radial-gradient(1.5px 1.5px at 60% 15%, rgba(255,255,255,.6), transparent 60%),"
        "radial-gradient(1.5px 1.5px at 80% 45%, rgba(255,255,255,.5), transparent 60%),"
        "radial-gradient(1.5px 1.5px at 40% 70%, rgba(255,255,255,.55), transparent 60%),"
        "radial-gradient(1.5px 1.5px at 90% 80%, rgba(255,255,255,.45), transparent 60%),"
        "linear-gradient(180deg, #101a2e, #080c14);"
    ),
}


def bg_css(bg: str) -> str:
    return BG_STYLES.get(bg, BG_STYLES["monet"])


def bg_css_for_skin(skin: dict, root, bg: str, bg_color: str | None = None) -> str:
    """预览与导出共用的背景 CSS：所有模式都优先按皮肤素材取色生成，取色失败才用固定样式。"""
    src = find_palette_source(skin, root)
    palette = extract_palette(src) if src else None
    if palette:
        return mode_css(bg, palette, solid_color=bg_color)
    if bg == "solid" and bg_color:
        return f"background: {bg_color};"
    return bg_css(bg)


def _hex_rgb(value: str) -> tuple[int, int, int]:
    h = value.lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _normalize_palette(palette) -> list[str]:
    colors = [str(c) for c in (palette or []) if isinstance(c, str) and _HEX6_RE.match(str(c))]
    if not colors:
        colors = list(_PREVIEW_FALLBACK_PALETTE)
    while len(colors) < 4:
        colors.append(colors[-1])
    return colors


def preview_palette(skin: dict, root) -> list[str]:
    """取色用于封面背景（与壁纸 HTML 的背景取色同源），失败时回退固定调色板。"""
    src = find_palette_source(skin, root)
    return _normalize_palette(extract_palette(src) if src else None)


def _linear_gradient(width: int, height: int, stops: list[str], angle: float):
    from PIL import Image

    if len(stops) == 1:
        return Image.new("RGB", (width, height), _hex_rgb(stops[0]))
    colors = [_hex_rgb(color) for color in stops]
    theta = math.radians(angle)
    dx, dy = math.sin(theta), -math.cos(theta)
    length = abs(width * dx) + abs(height * dy) or 1.0
    image = Image.new("RGB", (width, height))
    pixels = image.load()
    last = len(colors) - 1
    for y in range(height):
        oy = y + 0.5 - height / 2
        for x in range(width):
            t = ((x + 0.5 - width / 2) * dx + oy * dy) / length + 0.5
            t = max(0.0, min(1.0, t))
            pos = t * last
            index = min(int(pos), last - 1)
            frac = pos - index
            c0, c1 = colors[index], colors[index + 1]
            pixels[x, y] = (
                int(c0[0] + (c1[0] - c0[0]) * frac + 0.5),
                int(c0[1] + (c1[1] - c0[1]) * frac + 0.5),
                int(c0[2] + (c1[2] - c0[2]) * frac + 0.5),
            )
    return image


def _radial_glow(
    image, cx_pct: float, cy_pct: float, rx_pct: float, ry_pct: float,
    color: str, alpha: float, stop: float = 0.6,
) -> None:
    """在 RGB 图上叠加一层 CSS radial-gradient 语义的椭圆光斑（低分辨率绘制）。"""
    width, height = image.size
    cr, cg, cb = _hex_rgb(color)
    cx, cy = width * cx_pct / 100.0, height * cy_pct / 100.0
    rx = max(1.0, width * rx_pct / 100.0)
    ry = max(1.0, height * ry_pct / 100.0)
    pixels = image.load()
    for y in range(height):
        dy = (y + 0.5 - cy) / ry
        for x in range(width):
            dx = (x + 0.5 - cx) / rx
            dist = math.sqrt(dx * dx + dy * dy)
            if dist >= stop:
                continue
            a = alpha * (1.0 - dist / stop)
            r, g, b = pixels[x, y]
            pixels[x, y] = (
                int(r + (cr - r) * a + 0.5),
                int(g + (cg - g) * a + 0.5),
                int(b + (cb - b) * a + 0.5),
            )


def _draw_cover_stars(image):
    from PIL import Image, ImageDraw

    width, height = image.size
    layer = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    radius = max(1, round(min(width, height) * 0.003))
    for xp, yp, alpha in ((20, 30, .7), (60, 15, .6), (80, 45, .5), (40, 70, .55), (90, 80, .45)):
        x, y = width * xp / 100.0, height * yp / 100.0
        draw.ellipse((x - radius, y - radius, x + radius, y + radius),
                     fill=(255, 255, 255, int(255 * alpha)))
    return Image.alpha_composite(image.convert("RGBA"), layer).convert("RGB")


def render_cover_background(
    width: int, height: int, palette=None, bg: str = "monet", bg_color: str | None = None,
):
    """按导出背景样式栅格化封面背景（与 palette.mode_css 的 CSS 渐变语义一致）。"""
    from PIL import Image

    width, height = max(1, int(width)), max(1, int(height))
    colors = _normalize_palette(palette)
    c0, c1, c2 = colors[0], colors[1], colors[2]
    mode = str(bg or "auto").strip().lower()
    if mode == "gradient":
        mode = "monet"

    if mode == "solid":
        fill = bg_color if isinstance(bg_color, str) and _HEX6_RE.match(bg_color) else c0
        return Image.new("RGB", (width, height), _hex_rgb(fill))

    low_w = 480
    low_h = max(1, round(low_w * height / width))
    if mode == "monet":
        base = _linear_gradient(low_w, low_h, [c0, "#0b0f17"], 160)
        _radial_glow(base, 20, 25, 60, 70, c0, .35)
        _radial_glow(base, 80, 20, 55, 65, c1, .30)
        _radial_glow(base, 50, 95, 70, 80, c2, .22)
    elif mode == "frost":
        base = _linear_gradient(low_w, low_h, [c0, "#0b0f17"], 180)
        _radial_glow(base, 30, 30, 45, 55, c0, .25)
        _radial_glow(base, 75, 70, 45, 55, c1, .22)
    elif mode == "star":
        base = _linear_gradient(low_w, low_h, [c0, "#080c14"], 180)
    else:  # auto / 未知模式
        base = _linear_gradient(low_w, low_h, colors, 120)

    image = base if base.size == (width, height) else base.resize((width, height), Image.Resampling.BICUBIC)
    return _draw_cover_stars(image) if mode == "star" else image


def _open_preview_source(path):
    """打开封面素材；超分图可达上亿像素，临时解除 PIL 的解压炸弹上限。"""
    from PIL import Image

    old_limit = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = None
    try:
        with Image.open(path) as im:
            return im.convert("RGBA")
    finally:
        Image.MAX_IMAGE_PIXELS = old_limit


def _cover_font(size: int):
    from PIL import ImageFont

    for name in ("msyh.ttc", "msyhbd.ttc", "simhei.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(f"C:/Windows/Fonts/{name}", size)
        except Exception:  # noqa: BLE001
            continue
    return ImageFont.load_default()


def _draw_cover_title(image, title: str, subtitle: str = "") -> None:
    """占位封面上的文字（只在没有任何立绘素材且无前端截图时使用）。"""
    from PIL import ImageDraw

    title = str(title or "").strip()
    if not title:
        return
    width, height = image.size
    draw = ImageDraw.Draw(image)
    font = _cover_font(max(20, int(height * 0.055)))
    sub_font = _cover_font(max(14, int(height * 0.032)))
    for text, use_font, offset_y in ((title, font, 0), (subtitle, sub_font, int(height * 0.08))):
        if not text:
            continue
        try:
            box = draw.textbbox((0, 0), text, font=use_font)
            x = (width - (box[2] - box[0])) / 2
            y = height * 0.52 + offset_y
            draw.text((x + 2, y + 2), text, font=use_font, fill=(0, 0, 0))
            draw.text((x, y), text, font=use_font, fill=(235, 240, 250))
        except Exception:  # noqa: BLE001
            continue


def _save_preview(image, proj: Path) -> Path:
    from PIL import Image

    image = image.convert("RGB")
    image.thumbnail(_PREVIEW_MAX, Image.Resampling.LANCZOS)
    preview = Path(proj) / PREVIEW_NAME
    # 原子写：WE 可能随时读取封面，不能让它看到半张 JPEG
    temp = preview.with_name(preview.name + ".tmp")
    try:
        image.save(temp, "JPEG", quality=88, optimize=True)
        os.replace(temp, preview)
    finally:
        temp.unlink(missing_ok=True)
    return preview


def write_preview_from_data_url(
    proj, data_url: str, palette=None, bg: str = "monet", bg_color: str | None = None,
) -> Path | None:
    """把前端截取的完整立绘帧（PNG dataURL）写成 WE 封面 preview.jpg。"""
    import io

    from PIL import Image

    if not data_url or "," not in str(data_url):
        return None
    try:
        payload = base64.b64decode(str(data_url).split(",", 1)[1])
    except Exception:  # noqa: BLE001
        return None
    if not payload.startswith(b"\x89PNG"):
        return None
    try:
        with Image.open(io.BytesIO(payload)) as raw:
            character = raw.convert("RGBA")
        background = render_cover_background(
            character.width, character.height, palette, bg, bg_color
        ).convert("RGBA")
        merged = Image.alpha_composite(background, character)
        return _save_preview(merged, Path(proj))
    except Exception as ex:  # noqa: BLE001
        print(f"[preview] 写入封面失败: {ex}", flush=True)
        return None


def generate_preview_image(
    proj, image_file=None, palette=None, bg: str = "monet",
    bg_color: str | None = None, title: str = "", subtitle: str = "",
) -> Path:
    """为壁纸项目生成兜底封面 preview.jpg（已存在则保留）。"""
    proj = Path(proj)
    preview = proj / PREVIEW_NAME
    if preview.is_file():
        return preview
    try:
        from PIL import Image

        if image_file and Path(image_file).is_file():
            character = _open_preview_source(Path(image_file))
            character.thumbnail(_PREVIEW_MAX, Image.Resampling.LANCZOS)
            background = render_cover_background(
                character.width, character.height, palette, bg, bg_color
            ).convert("RGBA")
            _save_preview(Image.alpha_composite(background, character), proj)
        else:
            placeholder = render_cover_background(1280, 720, palette, bg, bg_color)
            _draw_cover_title(placeholder, title, subtitle)
            _save_preview(placeholder, proj)
    except Exception as ex:  # noqa: BLE001
        print(f"[preview] 生成封面失败，改用内置兜底图: {ex}", flush=True)
    if not preview.is_file():
        preview.write_bytes(_FALLBACK_PREVIEW_JPEG)
    return preview


def layout_storage_key(skin: dict, wallpaper_type: str) -> str:
    """生成不含随机导出目录的稳定布局存储键，并按壁纸类型隔离。"""
    identity = "\0".join(
        str(skin.get(key) or "")
        for key in ("ship", "bundle", "painting", "name")
    )
    digest = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:20]
    return f"azurlane-dynamic-wallpaper:layout:v1:{wallpaper_type}:{digest}"


def project_dir_name(ship: str, name: str) -> str:
    """生成安全的壁纸项目目录名。

    每次导出追加 8 位随机后缀：Wallpaper Engine 按“目录路径”记忆滑块覆盖值，
    同一目录重复导出会沿用旧覆盖值导致新的导出默认偏移“不生效”。新目录 = 全新壁纸，
    可避免命中旧路径的覆盖值；同一路径后续仍须采纳首次属性推送以恢复用户设置。Windows 不允许目录名以空格/点结尾，也禁止
    <>:"/\\|?* 等字符。
    """
    raw = f"{ship}_{name}"
    cleaned = "".join(ch for ch in raw if ch not in '<>:"/\\|?*').rstrip(" .")
    return f"{cleaned or 'wallpaper'}_{uuid.uuid4().hex[:8]}"


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def project_json(
    title: str,
    preview: str = PREVIEW_NAME,
    scale: int = 100,
    offset_x: int = 0,
    offset_y: int = 0,
    alignment: int = 0,
    animations: list[str] | None = None,
    animation: str = "",
    l2d: bool = False,
    voice: bool = True,
    subtitle: bool = True,
    intro: bool = True,
    interact: bool = True,
    track: bool = True,
    spine: bool = False,
    dual: bool = False,
    dual_default: str = "live2d",
) -> dict:
    # 语义与预览一致：scale 为百分比（100 = 自适应），偏移为画布宽/高百分比
    scale_ctl = int(_clamp(scale, 20, 800))
    ox = int(_clamp(offset_x, -100, 100))
    oy = int(_clamp(offset_y, -100, 100))

    # 采用 Wallpaper Engine 编辑器自己保存的字段格式（editable/fraction/index/order），
    # 避免 WE 导入时对滑块 value 做二次换算/误写覆盖值。
    def slider(text: str, value: int, lo: int, hi: int, order: int, index: int) -> dict:
        return {
            "text": text,
            "type": "slider",
            "value": value,
            "min": lo,
            "max": hi,
            "editable": True,
            "fraction": False,
            "index": index,
            "order": order,
        }

    def bool_ctl(text: str, value: bool, order: int, index: int) -> dict:
        return {
            "text": text,
            "type": "bool",
            "value": bool(value),
            "editable": True,
            "index": index,
            "order": order,
        }

    properties = {
        "scalectrl": slider("缩放", scale_ctl, 20, 800, 103, 3),
        "offsetx": slider("水平偏移", ox, -100, 100, 101, 1),
        "offsety": slider("垂直偏移", oy, -100, 100, 102, 2),
        "alignment": {
            "text": "对齐方式", "type": "combo",
            # WE combo 标准格式：value 是选中项的字符串值，options 是 {label,value} 对象数组。
            # 旧格式（整数索引 + 字符串数组）会导致该属性在 WE 侧边栏不显示。
            "value": (
                ALIGN_NAMES[alignment]
                if isinstance(alignment, int) and 0 <= alignment < len(ALIGN_NAMES)
                else str(alignment or "center")
            ),
            "options": [
                {"label": label, "value": name}
                for name, label in zip(ALIGN_NAMES, ALIGN_LABELS)
            ],
            # editable 必须为 true：WE 属性面板只显示 editable 的属性，
            # 漏掉该字段会导致「对齐方式」在 WE 控件里不显示
            "editable": True,
            "index": 0,
            "order": 100,
        },
    }

    if dual:
        default_mode = "spine" if str(dual_default).lower() == "spine" else "live2d"
        properties["formmode"] = {
            "text": "形态",
            "type": "combo",
            "value": default_mode,
            "options": [
                {"label": "Live2D", "value": "live2d"},
                {"label": "Spine", "value": "spine"},
            ],
            "editable": True,
            "index": 12,
            "order": 99,
        }

    properties["adjustsize"] = bool_ctl("调整位置", False, 109, 9)

    # 动态壁纸专属目标帧率：WE 按壁纸路径保存覆盖值，首次属性推送时恢复。
    if l2d or spine:
        properties["targetfps"] = slider("目标帧率", 60, 15, 200, 104, 4)

    # Live2D 专属面板开关：语音（互动语音开/关）、开场动画（login 播一次再回 idle）、
    # 互动（点击/拖拽等交互是否生效）、鼠标追踪（视线/头部跟随鼠标）。
    # 任一开关在导出时关闭 → 不生成对应属性：WE 右侧面板不出现该控件，壁纸也不带该功能
    #（如开场动画关闭则固定只播 idle、语音关闭则无语音文件与控件）。
    if l2d:
        if voice:
            properties["voice"] = bool_ctl("语音", True, 105, 5)
            if subtitle:
                properties["showsubtitle"] = bool_ctl("显示台词", True, 110, 10)
        if intro:
            properties["playintro"] = bool_ctl("开场动画", True, 106, 6)
        if interact:
            properties["interact"] = bool_ctl("互动", True, 107, 7)
            properties["showhitareas"] = bool_ctl("显示交互区域", False, 111, 11)
        if track:
            properties["mousetrack"] = bool_ctl("鼠标追踪", True, 108, 8)

    # Spine 互动皮肤专属开关：互动语音/互动（与 L2D 同款）。
    # 开场动画（playintro）仅皮肤有 login 动画时生成（导出器自动检测 has_login）。
    # 导出时关闭的功能不生成对应属性（WE 面板不出现、壁纸不带该功能）。
    if spine:
        if voice:
            properties["voice"] = bool_ctl("语音", voice, 105, 5)
            if subtitle:
                properties["showsubtitle"] = bool_ctl("显示台词", subtitle, 110, 10)
        if intro:
            properties["playintro"] = bool_ctl("开场动画", intro, 106, 6)
        if interact:
            properties["interact"] = bool_ctl("互动", interact, 107, 7)
            properties["showhitareas"] = bool_ctl("显示交互区域", False, 111, 11)

    return {
        "file": "index.html",
        "general": {"properties": properties},
        "title": title,
        "type": "web",
        "preview": preview,
    }


def export_defaults(options: dict) -> dict:
    """把预览的缩放/偏移/对齐换算成壁纸 HTML 初始值（与预览语义一致）。"""
    scale = int(_clamp(int(options.get("scale", 100) or 100), 20, 800))
    ox = int(_clamp(int(options.get("offsetX", 0) or 0), -100, 100))
    oy = int(_clamp(int(options.get("offsetY", 0) or 0), -100, 100))
    align = options.get("alignment", 0)
    align_name = ALIGN_NAMES[align] if isinstance(align, int) and 0 <= align < len(ALIGN_NAMES) else str(align or "center")
    anim = options.get("animation") or ""
    return {
        "SCALE": str(scale),
        "OFFSET_X": str(ox),
        "OFFSET_Y": str(oy),
        "ALIGNMENT": align_name,
        "ANIMATION": json.dumps(str(anim), ensure_ascii=False),
    }


def render_template(name: str, **replacements) -> str:
    text = (TEMPLATES / name).read_text(encoding="utf-8")
    for key, value in replacements.items():
        text = text.replace("{{" + key + "}}", value)
    return text
