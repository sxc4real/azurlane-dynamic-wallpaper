from __future__ import annotations

import base64
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from PIL import Image, ImageDraw

from core.wallpaper import (
    PREVIEW_NAME,
    generate_preview_image,
    project_json,
    render_cover_background,
    write_preview_from_data_url,
)
from plugins.exporters.wallpaper_live2d import WallpaperLive2DExporter
from plugins.exporters.wallpaper_spine import WallpaperSpineExporter
from plugins.exporters.wallpaper_static import WallpaperStaticExporter


def png_data_url(width: int = 320, height: int = 180) -> str:
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle(
        (width // 3, height // 4, width * 2 // 3, height * 3 // 4),
        fill=(220, 30, 30, 255),
    )
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


class PreviewCoverTests(unittest.TestCase):
    def test_project_json_points_to_preview_jpg(self):
        self.assertEqual(project_json("title")["preview"], PREVIEW_NAME)

    def test_background_modes_render_rgb(self):
        for mode in ("auto", "monet", "frost", "star", "solid"):
            image = render_cover_background(
                320, 180, ["#705090", "#223355"], mode, "#123456"
            )
            self.assertEqual(image.size, (320, 180))
            self.assertEqual(image.mode, "RGB")

    def test_data_url_composites_character_over_background(self):
        with tempfile.TemporaryDirectory() as temp:
            proj = Path(temp)
            out = write_preview_from_data_url(
                proj,
                png_data_url(),
                palette=["#102030"],
                bg="solid",
                bg_color="#102030",
            )
            self.assertIsNotNone(out)
            self.assertEqual(out.name, PREVIEW_NAME)
            self.assertTrue(out.is_file())
            with Image.open(out) as image:
                rgb = image.convert("RGB")
                center = rgb.getpixel((rgb.width // 2, rgb.height // 2))
                corner = rgb.getpixel((2, 2))
            self.assertGreater(center[0], 120)
            self.assertLess(corner[0], 80)

    def test_invalid_data_url_returns_none(self):
        with tempfile.TemporaryDirectory() as temp:
            self.assertIsNone(write_preview_from_data_url(Path(temp), "not-a-png"))
            self.assertIsNone(write_preview_from_data_url(Path(temp), ""))

    def test_static_image_cover_and_placeholder(self):
        with tempfile.TemporaryDirectory() as temp:
            proj = Path(temp) / "static"
            proj.mkdir()
            painting = Path(temp) / "painting.png"
            Image.new("RGBA", (400, 600), (10, 200, 10, 255)).save(painting)
            out = generate_preview_image(
                proj, image_file=painting, bg="solid", bg_color="#000000"
            )
            self.assertTrue(out.is_file())
            with Image.open(out) as image:
                self.assertLessEqual(max(image.size), 1280)

            placeholder_dir = Path(temp) / "live2d"
            placeholder_dir.mkdir()
            placeholder = generate_preview_image(placeholder_dir, title="舰船 · 皮肤")
            self.assertTrue(placeholder.is_file())
            with Image.open(placeholder) as image:
                self.assertEqual(image.size, (1280, 720))

            # 已有封面不被兜底覆盖（前端截图写入后不应被二次生成冲掉）
            before = out.read_bytes()
            generate_preview_image(proj, image_file=painting)
            self.assertEqual(out.read_bytes(), before)

    def test_exporters_always_create_preview_matching_project_json(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "repo"
            out_dir = Path(temp) / "out"
            out_dir.mkdir()

            # 1) Static
            st_dir = root / "resources" / "extracted" / "static" / "demo"
            st_dir.mkdir(parents=True)
            Image.new("RGBA", (300, 400), (30, 150, 220, 255)).save(st_dir / "painting.png")
            st_proj = Path(
                WallpaperStaticExporter().export(
                    {
                        "ship": "测试",
                        "name": "静态",
                        "bundle": "",
                        "painting": "demo",
                        "type": "static",
                        "asset": {"dir": "extracted/static/demo", "image": "painting.png"},
                    },
                    {"root": str(root)},
                    str(out_dir),
                )
            )
            self.assertEqual(json.loads((st_proj / "project.json").read_text("utf-8"))["preview"], PREVIEW_NAME)
            self.assertTrue((st_proj / PREVIEW_NAME).is_file())

            # 2) Live2D fallback
            l2d_dir = root / "resources" / "extracted" / "live2d" / "demo_2"
            l2d_dir.mkdir(parents=True)
            (l2d_dir / "demo_2.model3.json").write_text("{}", encoding="utf-8")
            l2d_proj = Path(
                WallpaperLive2DExporter().export(
                    {
                        "ship": "测试",
                        "name": "L2D",
                        "bundle": "_2",
                        "painting": "demo_2",
                        "type": "live2d",
                        "asset": {"dir": "extracted/live2d/demo_2", "model": "demo_2.model3.json"},
                    },
                    {"root": str(root), "voice": False},
                    str(out_dir),
                )
            )
            self.assertEqual(json.loads((l2d_proj / "project.json").read_text("utf-8"))["preview"], PREVIEW_NAME)
            self.assertTrue((l2d_proj / PREVIEW_NAME).is_file())

            # 3) Spine fallback
            sp_dir = root / "resources" / "extracted" / "spine" / "demo_3"
            sp_dir.mkdir(parents=True)
            (sp_dir / "demo_3.skel").write_bytes(b"skel")
            (sp_dir / "demo_3.atlas").write_text("", encoding="utf-8")
            sp_proj = Path(
                WallpaperSpineExporter().export(
                    {
                        "ship": "测试",
                        "name": "Spine",
                        "bundle": "_3",
                        "painting": "demo_3",
                        "type": "spine",
                        "asset": {
                            "dir": "extracted/spine/demo_3",
                            "layers": [{"skel": "demo_3.skel", "atlas": "demo_3.atlas"}],
                        },
                    },
                    {"root": str(root), "voice": False},
                    str(out_dir),
                )
            )
            self.assertEqual(json.loads((sp_proj / "project.json").read_text("utf-8"))["preview"], PREVIEW_NAME)
            self.assertTrue((sp_proj / PREVIEW_NAME).is_file())


if __name__ == "__main__":
    unittest.main()
