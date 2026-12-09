import json
from pathlib import Path
import re
from datetime import datetime, date, timedelta

from . import RequestUtil as Request
from . import ToolsUtil as Tools
from . import GetAllMomentsUtil as GetAllMoments

from ..utils import get_blog_root


DT_JSON_PATH = Path(get_blog_root()) / "assets" / "data" / "dt.json"


def _parse_message_time(date_str):
    if date_str is None:
        return None
    raw = str(date_str).replace('\xa0', ' ').strip()
    if not raw:
        return None
    try:
        return datetime.strptime(raw, "%Y年%m月%d日 %H:%M:%S")
    except ValueError:
        pass
    try:
        return datetime.strptime(raw, "%Y年%m月%d日 %H:%M")
    except ValueError:
        return None


def _compute_next_id(existing_entries, date_key):
    """计算给定日期的下一个可用序号"""
    max_seq = 0
    for entry in existing_entries:
        eid = entry.get('id', '')
        prefix = f"{date_key}-"
        if eid.startswith(prefix):
            try:
                seq = int(eid[len(prefix):])
                max_seq = max(max_seq, seq)
            except ValueError:
                pass
    return max_seq + 1


def generate_json_entries(posts, existing_entries):
    """生成新说说的 JSON 条目列表（reverse chronological）"""
    if not posts:
        return None

    posts_sorted = sorted(
        posts,
        key=lambda x: _parse_message_time(x[0]) or datetime.min,
        reverse=True
    )

    new_entries = []
    next_ids = {}
    for item in posts_sorted:
        time_str = item[0]
        content_raw = Tools.get_content_from_split(item[1])
        content_raw = content_raw.strip()

        title = "今日更新"
        body = ""
        if content_raw:
            lines = content_raw.splitlines()
            first_line = lines[0].strip() if lines else ""
            if first_line and len(first_line) < 15:
                title = first_line
                body = "\n".join(lines[1:]).strip()
            else:
                body = content_raw.strip()

        date_value = _parse_message_time(time_str)
        date_text = date_value.strftime("%Y-%m-%d") if date_value else time_str

        content = body or ""

        # 收集全部图片 URL（前端展示限9张，画廊可浏览全部）
        img_urls = str(item[2]).split(",")
        images = [
            url.strip() for url in img_urls
            if url.strip().startswith("http")
        ]
        if len(images) > 0:
            print(f"  📷 {title} ({date_text}) → {len(images)} 张图片")

        # 计算ID
        if date_text not in next_ids:
            next_ids[date_text] = _compute_next_id(existing_entries, date_text)
        seq = next_ids[date_text]
        next_ids[date_text] += 1
        entry_id = f"{date_text}-{seq}"

        new_entries.append({
            "id": entry_id,
            "title": title,
            "date": date_text,
            "content": content,
            "images": images,
        })

    return new_entries


def run():
    with DT_JSON_PATH.open(encoding="utf8") as file:
        existing_entries = json.load(file)
    latest = date.fromisoformat(existing_entries[0]["date"]) if existing_entries else None
    today_date = date.today()

    if latest:
        start_dt = datetime.combine(latest + timedelta(days=1), datetime.min.time())
        if start_dt.date() > today_date:
            print("dt.json 已有最新数据，无需更新")
            return
    else:
        start_dt = None
    end_dt = datetime.combine(today_date, datetime.min.time())

    start_str = start_dt.date().isoformat() if start_dt else "不限"
    print(f"自动检测时间范围: {start_str} ~ {today_date}")

    # 2. 登录
    try:
        Request.get_login_user_info()
        print(f"用户<{Request.get_uin()}>登录成功")
    except Exception as e:
        raise RuntimeError("QQ 空间登录失败，请刷新登录态。") from e

    # 3. 获取说说
    texts = GetAllMoments.get_visible_moments_list(start_dt=start_dt, end_dt=end_dt) or []

    # 3.5 补充全部图片（列表接口只返回前9张，通过详情接口获取全部图片）
    # 注意：列表API用 url1(缩略图)，详情API用 url3(原图)，URL格式不同，
    # 因此直接替换为详情结果即可——URL不重复，且质量更高
    uin = Request.get_uin()
    for item in texts:
        tid = item[4] if len(item) > 4 else ''
        if not tid or not item[2]:
            continue
        old_count = len(item[2].split(','))
        all_pics = GetAllMoments.get_moment_all_pictures(uin, tid)
        if all_pics and len(all_pics) > old_count:
            item[2] = ','.join(all_pics)

    # 5. 生成新条目
    new_entries = generate_json_entries(texts, existing_entries)
    if not new_entries:
        print('没有找到新的说说')
        return

    # 6. 合并（新内容在最前）
    combined = new_entries + existing_entries

    with open(DT_JSON_PATH, 'w', encoding='utf-8') as f:
        json.dump(combined, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"已合并 {len(new_entries)} 条说说至 {DT_JSON_PATH}")
