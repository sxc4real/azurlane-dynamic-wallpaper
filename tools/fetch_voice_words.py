"""从碧蓝航线 bwiki API 自动/手动补抓缺失的角色与皮肤语音台词，写入 voice_words.json。

用法：
  python tools/fetch_voice_words.py --sync-missing    # 批量补齐已下载 + 最新增量中缺台词的皮肤
  python tools/fetch_voice_words.py <船名或URL> [目标painting]   # 单船抓取（兼容旧用法）
"""

from __future__ import annotations

import html as html_mod
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa: BLE001
    pass

ROOT = Path(__file__).resolve().parents[1]
MD = ROOT / "resources" / "metadata"
WORDS_FILE = MD / "voice_words.json"
SKINS_FILE = MD / "skins.json"
LOCAL_SKINS_FILE = MD / "local_skins.json"
UPDATE_REPORT_FILE = MD / "update_report.json"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    "Accept": "application/json,text/html;q=0.9",
    "Accept-Language": "zh-CN,zh;q=0.9",
}

CAT_MAP = {
    "headtouch": "headtouch",
    "touch": "touch",
    "touch2": "touch2",
    "login": "login",
    "home": "home",
    "main": "main",
}


def norm_title(s: str) -> str:
    s = html_mod.unescape(str(s or "")).strip()
    s = re.sub(r"\s*[（(]\s*(?:特殊形态|动态|L2D|Live2D|Spine|特殊)\s*[)）]\s*$", "", s, flags=re.I)
    s = re.sub(r"[\s·・“”\"'「」『』！!？?，,。.：:—\-–~～]+", "", s)
    return s.lower()


def fetch_ship_html_api(ship_name: str, tries: int = 3) -> str:
    """通过 bwiki MediaWiki API 获取舰船页面 HTML（比直接爬网页稳定且不易触发验证页）。"""
    page = ship_name.strip()
    if page.startswith("http"):
        m = re.search(r"/blhx/([^?#]+)", page)
        if m:
            page = urllib.parse.unquote(m.group(1))
    url = (
        "https://wiki.biligame.com/blhx/api.php?action=parse&format=json&prop=text&redirects=1&page="
        + urllib.parse.quote(page)
    )
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=25) as resp:
                raw = resp.read()
            payload = json.loads(raw.decode("utf-8", errors="ignore"))
            txt = ((payload.get("parse") or {}).get("text") or {}).get("*", "")
            if txt and ("ship_word_line" in txt or "table-ShipWordsTable" in txt):
                return txt
            if payload.get("error"):
                return ""
        except Exception as e:  # noqa: BLE001
            if i == tries - 1:
                print(f"  [{ship_name}] API 失败: {e}")
            time.sleep(1.5 * (i + 1))
    return ""


def _parse_table_words(table_html: str) -> dict:
    """解析单张 table-ShipWordsTable 中的互动台词。"""
    grouped: dict[str, list[str]] = {}
    for key, body in re.findall(r'<tr\s+data-key="([^"]+)"[^>]*>(.*?)</tr>', table_html, re.S):
        lines = re.findall(r'data-lang="zh"[^>]*>\s*(.*?)\s*</p>', body, re.S)
        lines = [html_mod.unescape(re.sub(r"<[^>]+>", "", ln)).strip() for ln in lines]
        lines = [ln for ln in lines if ln]
        if lines:
            grouped.setdefault(key, []).extend(lines)
    words: dict = {}
    for cat, field in CAT_MAP.items():
        vals = grouped.get(cat)
        if not vals:
            continue
        words[field] = vals if field == "main" else vals[0]
    if words and "main" not in words:
        words["main"] = []
    return words


def parse_all_word_tables(html_text: str) -> list[tuple[str, bool, dict]]:
    """返回 [(data_title, has_desc, words_dict), ...] 按页面出现顺序。"""
    tables = re.findall(
        r'<table[^>]*class="[^"]*table-ShipWordsTable[^"]*"([^>]*)>(.*?)</table>',
        html_text,
        re.S,
    )
    out: list[tuple[str, bool, dict]] = []
    for attrs, body in tables:
        m = re.search(r'data-title="([^"]*)"', attrs)
        title = html_mod.unescape(m.group(1)).strip() if m else ""
        has_desc = 'data-key="desc"' in body
        words = _parse_table_words(body)
        if words:
            out.append((title, has_desc, words))
    return out


def match_tables_to_skins(
    tables: list[tuple[str, bool, dict]],
    ship_name: str,
    target_skins: list[dict],
) -> dict[str, dict]:
    """把 bwiki 语音表精准匹配到该船的皮肤 painting（返回 {painting_lower: words}）。"""
    base_words: dict = {}
    by_norm_title: dict[str, list[dict]] = {}
    for title, has_desc, w in tables:
        if not has_desc and not base_words:
            base_words = w
        if title:
            by_norm_title.setdefault(norm_title(title), []).append(w)

    # 兜底：取第一张表当作本体台词
    if not base_words and tables:
        base_words = tables[0][2]

    matched: dict[str, dict] = {}
    ship_norm = norm_title(ship_name)
    used_idx: dict[str, int] = {}

    for sk in sorted(target_skins, key=lambda x: str(x.get("painting") or "").lower()):
        p = str(sk.get("painting") or "").strip().lower()
        name = str(sk.get("name") or "").strip()
        if not p:
            continue
        is_base = (not re.search(r"_\d+", p)) or norm_title(name) == ship_norm
        chosen: dict | None = None
        if is_base and base_words:
            chosen = dict(base_words)
        else:
            nt = norm_title(name)
            cands = by_norm_title.get(nt)
            if cands:
                idx = used_idx.get(nt, 0)
                chosen = dict(cands[min(idx, len(cands) - 1)])
                used_idx[nt] = idx + 1
            else:
                # 模糊包含匹配（例如标题略有不同的换装）
                for key_nt, cands in by_norm_title.items():
                    if key_nt and nt and (key_nt in nt or nt in key_nt):
                        chosen = dict(cands[0])
                        break
        if chosen:
            if not chosen.get("main") and base_words.get("main"):
                chosen["main"] = list(base_words["main"])
            if not chosen.get("headtouch") and base_words.get("headtouch"):
                chosen["headtouch"] = base_words["headtouch"]
            matched[p] = chosen
    return matched


def sync_missing(limit_ships: int | None = None) -> int:
    """批量补抓已下载皮肤与最近增量报告中缺失台词的船。"""
    words_data = json.loads(WORDS_FILE.read_text(encoding="utf-8")) if WORDS_FILE.exists() else {}
    skins = json.loads(SKINS_FILE.read_text(encoding="utf-8")) if SKINS_FILE.exists() else []
    by_sb = {(s.get("ship"), s.get("bundle")): s for s in skins}
    by_ship: dict[str, list[dict]] = {}
    for s in skins:
        if s.get("ship"):
            by_ship.setdefault(s["ship"], []).append(s)

    # 收集需要检查的船：已下载皮肤 + 最近增量报告新增皮肤
    need_ships: set[str] = set()
    if LOCAL_SKINS_FILE.exists():
        try:
            local_skins = json.loads(LOCAL_SKINS_FILE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            local_skins = []
        for s in local_skins:
            ship = s.get("ship") or ""
            p = str(s.get("painting") or "").lower()
            if not p:
                meta = by_sb.get((ship, s.get("bundle")))
                p = str((meta or {}).get("painting") or "").lower()
            if ship and p and not words_data.get(p):
                need_ships.add(ship)

    if UPDATE_REPORT_FILE.exists():
        try:
            rep = json.loads(UPDATE_REPORT_FILE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            rep = {}
        for a in rep.get("added") or []:
            ship = a.get("ship") or ""
            p = str(a.get("painting") or "").lower()
            if ship and p and not words_data.get(p):
                need_ships.add(ship)

    # 过滤掉纯 ASCII 占位名（还没上 wiki 的新船如 gaoliang / makesi）
    targets = sorted(s for s in need_ships if re.search(r"[\u4e00-\u9fff]", s) or s in ("2B", "A2"))
    if limit_ships:
        targets = targets[:limit_ships]

    if not targets:
        print("没有需要补抓台词的舰船。")
        return 0

    print(f"准备从 bwiki API 补抓 {len(targets)} 艘船的缺失台词…")
    updated_count = 0
    for idx, ship in enumerate(targets, 1):
        ship_skins = by_ship.get(ship) or []
        if not ship_skins:
            continue
        html_text = fetch_ship_html_api(ship)
        if not html_text:
            print(f"  [{idx}/{len(targets)}] {ship}: 未获取到页面")
            continue
        tables = parse_all_word_tables(html_text)
        if not tables:
            print(f"  [{idx}/{len(targets)}] {ship}: 页面无语音表")
            continue
        matched = match_tables_to_skins(tables, ship, ship_skins)
        added_here = 0
        for p, w in matched.items():
            # 仅写入缺失项，或原有项缺字段时补全
            if not words_data.get(p):
                words_data[p] = w
                added_here += 1
        if added_here:
            updated_count += added_here
            print(f"  [{idx}/{len(targets)}] {ship}: 新增 {added_here} 套台词 ({', '.join(sorted(k for k in matched if k in words_data)[:5])})")
        else:
            print(f"  [{idx}/{len(targets)}] {ship}: 无新增匹配（页面表数={len(tables)}）")
        time.sleep(0.25)

    if updated_count:
        WORDS_FILE.write_text(json.dumps(words_data, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"已写入 {WORDS_FILE.name}，共补齐 {updated_count} 套皮肤台词。")
    return updated_count


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    if sys.argv[1] == "--sync-missing":
        limit = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else None
        sync_missing(limit)
        return

    page = sys.argv[1]
    painting = sys.argv[2].lower() if len(sys.argv) > 2 else None
    print(f"抓取 {page} …")
    html_text = fetch_ship_html_api(page)
    if not html_text:
        print("失败：未能获取页面")
        sys.exit(2)
    tables = parse_all_word_tables(html_text)
    if not tables:
        print("失败：页面无语音数据")
        sys.exit(2)

    data = json.loads(WORDS_FILE.read_text(encoding="utf-8")) if WORDS_FILE.exists() else {}
    if painting is None:
        painting = input("目标 painting（如 u2501_2）：").strip().lower()

    skins = json.loads(SKINS_FILE.read_text(encoding="utf-8")) if SKINS_FILE.exists() else []
    target_sk = [s for s in skins if str(s.get("painting") or "").lower() == painting]
    if target_sk:
        ship_name = target_sk[0].get("ship") or page
        matched = match_tables_to_skins(tables, ship_name, target_sk)
        if painting in matched:
            data[painting] = matched[painting]
            WORDS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            print(f"已写入 {painting}: {json.dumps(matched[painting], ensure_ascii=False)}")
            return

    # 兜底：取最后一张语音表
    _, _, words = tables[-1]
    if not words.get("main") and tables[0][2].get("main"):
        words["main"] = list(tables[0][2]["main"])
    data[painting] = words
    WORDS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"已写入 {painting}: {json.dumps(words, ensure_ascii=False)}")


if __name__ == "__main__":
    main()
