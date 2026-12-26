# 碧蓝航线动态壁纸工坊（azurlane-dynamic-wallpaper）

《碧蓝航线》（Azur Lane）立绘提取与 Wallpaper Engine 动态壁纸工具。从官方 CDN 下载并提取 Spine 动态立绘、Live2D 皮肤、静态拼合立绘与互动语音，在本地界面预览调校后导出为 Wallpaper Engine 网页壁纸。

## 基本功能

- **图鉴管理**：已随库预置基础图鉴、角色头像与 `resources/metadata/official/` 官方配置表（含 `ship_skin_template.json`、`ship_data_statistics.json`、`ship_data_group.json`、`ship_l2d.json`），克隆后开箱即用，无需先执行「更新元数据」；支持在设置中增量同步官方 CDN 清单与 BWIKI 角色/换装中文名，支持拼音与首字母检索。
- **三类立绘提取**：支持 Spine 动态立绘（含多骨架分层合并）、Live2D Cubism 3/4 皮肤（动作、物理与视线追踪）、静态拼合立绘以及 CriWare 语音包下载解包。
- **预览与互动**：支持 Spine / Live2D 双引擎渲染、20%~800% 缩放与自由平移、触摸部位互动与拖拽反应链、台词字幕与原声语音播放。
- **壁纸样式**：内置四套界面主题，支持根据立绘主色调自动提取并生成多种背景样式。
- **壁纸导出**：一键生成并应用到 Wallpaper Engine，支持侧边栏实时调节缩放、位置及语音/开场/互动开关。

## 快速开始

### 环境要求

- Windows 10 / 11（需要 WebView2 运行时，Win11 通常自带）
- Python 3.12（或 3.10+）
- Node.js 18+

### 启动（源码版）

```bat
:: 1. 安装 Python 依赖
pip install -r requirements.txt

:: 2. 安装前端依赖（start_dev.bat 也会在缺失时自动执行）
cd frontend && npm install && cd ..

:: 3. 一键启动（默认后端 8766 / 前端 5173 / 桌面窗口）
start_dev.bat
```

- 关闭应用窗口后启动器会自动清理后端与 Vite 进程；也可执行 `start_dev.bat --stop` 手动关闭。
- 仓库已预置 `resources/metadata/`（含 `skins.json`、`ships.json` 等）与 `resources/metadata/official/` 底表，**首次启动无需先点「更新元数据」**，直接即可浏览、下载、预览与导出。
- 目前默认连接 **国服（CN）CDN**，角色/换装名、台词与图鉴同步均来自国服表与 Bilibili Wiki（简体中文），暂未提供 TW/JP/EN 区服切换；工具无需登录游戏账号，非国服玩家也可直接使用，但部分皮肤可能存在进度、译名或国服立绘和谐差异。
- 语音解码需要自备 [vgmstream](https://github.com/vgmstream/vgmstream) 放入 `tools/vgmstream/`；完整 Live2D 转换与静态碎片合成依赖可选放入 `references/`。
- 打包桌面版可执行 `python scripts/build_pack.py`（产物位于 `dist/azurlane-wallpaper/`，内置后端 8770 / 静态前端 5174）。

## 第三方开源代码与协议

### 参考项目与集成工具

| 项目 / 工具 | 用途 | 开源协议 |
|---|---|---|
| [nobbyfix/AzurLane-AssetDownloader](https://github.com/nobbyfix/AzurLane-AssetDownloader) | 碧蓝航线官方 CDN 协议与下载逻辑参考 | MIT |
| [azurlaneDoujin/AzurLanePaintingExtract](https://github.com/azurlaneDoujin/AzurLanePaintingExtract) | 静态立绘提取思路参考 | MIT |
| [Fernando2603/azurpaint](https://github.com/Fernando2603/azurpaint) | 静态立绘 Mesh/Texture 碎片重组参考（`references/azur-paint`） | MIT |
| [mos9527/UnityPyLive2DExtractor](https://github.com/mos9527/UnityPyLive2DExtractor) | Live2D 模型提取转换（`references/UnityPyLive2DExtractor`） | Apache-2.0 |
| [Guan/simple-live2d-wallpaper](https://github.com/Guan/simple-live2d-wallpaper) | Wallpaper Engine Live2D 壁纸模板参考 | MIT |
| [vgmstream](https://github.com/vgmstream/vgmstream) | CriWare 语音包解码（需自备放入 `tools/vgmstream/`） | 宽松自定义开源协议（Permissive，ISC-like） |
| [EsotericSoftware/spine-runtimes](https://github.com/EsotericSoftware/spine-runtimes) | Spine 3.8 WebGL 渲染运行时（`spine-webgl`） | Spine Runtimes License Agreement |
| Live2D Cubism SDK Core | Live2D 网页渲染核心（`live2dcubismcore.min.js`） | Live2D Proprietary License |

### 核心依赖库

- **Python**：`pywebview`（BSD-3-Clause）、`UnityPy`（MIT）、`Pillow`（MIT-CMU）、`requests`（Apache-2.0）、`protobuf`（BSD-3-Clause）、`sssekai`（MIT）、`fmod_toolkit` / `pyfmodex`（MIT）、`coloredlogs`（MIT）、`pypinyin`（MIT）
- **前端**：`Vue` / `Vue Router` / `Naive UI` / `PixiJS` / `pixi-live2d-display-lipsyncpatch`（MIT）

## 免责声明

- 本工具仅作为个人学习、桌面预览与 Wallpaper Engine 壁纸制作用途，仓库不内置、不传播任何游戏版权素材。
- 所有提取的立绘、模型与语音版权均归《碧蓝航线》版权方与发行商所有，请遵守游戏服务条款，勿用于商业用途。
