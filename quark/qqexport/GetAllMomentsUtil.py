import json
import re
import time
from datetime import datetime, timedelta

import requests
from tqdm import tqdm

from . import RequestUtil as Request
from . import LoginUtil
from . import ToolsUtil as Tool


def get_user_qzone_info(page_size, offset=0):
    url = 'https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6'
    cookies = Request.get_cookies()
    g_tk = LoginUtil.bkn(cookies.get('p_skey'))
    qqNumber = Request.get_uin()
    skey = cookies.get('skey')
    p_uin = cookies.get('p_uin')
    pt4_token = cookies.get('pt4_token')
    p_skey = cookies.get('p_skey')
    headers = {
        'accept': '*/*',
        'accept-language': 'en-US,en;q=0.9',
        'cookie': f'uin={p_uin};skey={skey};p_uin={p_uin};pt4_token={pt4_token};p_skey={p_skey}',
        'priority': 'u=1, i',
        'referer': f'https://user.qzone.qq.com/{qqNumber}/main',
        'sec-ch-ua': '"Not;A=Brand";v="24", "Chromium";v="128"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Linux"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    }

    params = {
        'uin': f'{qqNumber}',
        'ftype': '0',
        'sort': '0',
        'pos': f'{offset}',
        'num': f'{page_size}',
        'replynum': '100',
        'g_tk': f'{g_tk}',
        'callback': '_preloadCallback',
        'code_version': '1',
        'format': 'jsonp',
        'need_private_comment': '1'
    }
    response = requests.get(url, headers=headers, params=params, timeout=15)
    response.raise_for_status()
    raw = re.sub(r'^_preloadCallback\((.*)\);?$', r'\1', response.text.strip(), flags=re.S)
    data = json.loads(raw)
    if data["code"] != 0:
        raise RuntimeError("QQ 空间拒绝了说说列表请求，请检查登录态。")
    return data


def get_moment_all_pictures(uin, tid):
    """获取单条说说的全部图片（列表接口只返回前9张，需通过详情接口获取全部）"""
    cookie_jar = Request.get_cookies()
    g_tk = Request.get_g_tk()
    url = "https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msgdetail_v6"

    cookie_str = '; '.join([f'{k}={v}' for k, v in cookie_jar.items()])

    headers = {
        'accept': '*/*',
        'accept-language': 'en-US,en;q=0.9',
        'cookie': cookie_str,
        'referer': f'https://user.qzone.qq.com/{uin}/main',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    }
    params = {
        "uin": uin,
        "tid": tid,
        "g_tk": g_tk,
        "format": "jsonp",
        "callback": "_preloadCallback",
    }
    try:
        resp = requests.get(url, headers=headers, params=params, timeout=15)
        raw = resp.text.strip()
        if raw.startswith('_preloadCallback('):
            raw = re.sub(r'^_preloadCallback\((.*)\);?$', r'\1', raw, flags=re.S)
        data = json.loads(raw)

        pic_list = data.get('pic')
        pictotal = data.get('pictotal', 0)
        if not isinstance(pic_list, list):
            return None  # 响应格式不对，放弃补充

        def _extract(pics):
            urls = []
            for pic in pics:
                if isinstance(pic, str):
                    urls.append(pic)
                else:
                    for k in ('url3', 'url2', 'url1'):
                        v = pic.get(k)
                        if v:
                            urls.append(v)
                            break
            return urls

        all_urls = _extract(pic_list)

        # 从图片URL中提取相册ID前缀
        # URL格式: https://photonjmaz.photo.store.qq.com/psc?/ALBUM_ID/PHOTO_KEY
        album_prefix = None
        if pic_list and isinstance(pic_list[0], dict):
            u = pic_list[0].get('url1', '')
            if '/psc?/' in u:
                parts = u.split('/psc?/')
                if len(parts) > 1 and '/' in parts[1]:
                    album_prefix = parts[1].split('/')[0]

        # 如果详情API取不够，试相册API
        if len(all_urls) < pictotal and album_prefix:
            album_url = "https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_photolist_v6"
            album_params = {
                "uin": uin,
                "albumid": album_prefix,
                "pos": "0",
                "num": str(pictotal),
                "g_tk": Request.get_g_tk(),
                "format": "jsonp",
                "callback": "_preloadCallback",
            }
            try:
                resp = requests.get(album_url, headers=headers, params=album_params, timeout=15, allow_redirects=False)
                raw = resp.text.strip()
                if raw.startswith('_preloadCallback('):
                    raw = re.sub(r'^_preloadCallback\((.*)\);?$', r'\1', raw, flags=re.S)
                album_data = json.loads(raw)
                album_pics = album_data.get('photos') or album_data.get('pic') or album_data.get('photoList') or []
                if album_pics and isinstance(album_pics, list) and len(album_pics) > len(all_urls):
                    all_urls = _extract(album_pics[:pictotal])
            except (requests.RequestException, ValueError):
                pass

        # 去重
        seen = set()
        deduped = []
        for url in all_urls:
            if url not in seen:
                seen.add(url)
                deduped.append(url)
        return deduped
    except (requests.RequestException, ValueError):
        return None


def get_visible_moments_list(start_dt, end_dt):
    page_size = 30
    first_page = get_user_qzone_info(page_size)
    total = first_page["total"]
    end_exclusive = end_dt + timedelta(days=1)
    moments = []
    for offset in range(0, total, page_size):
        page = first_page if offset == 0 else get_user_qzone_info(page_size, offset)
        reached_start = False
        for item in page.get("msglist") or []:
            created = datetime.fromtimestamp(item["created_time"])
            if start_dt is not None and created < start_dt:
                reached_start = True
            elif created < end_exclusive:
                moments.append(item)
        if reached_start:
            break
        if offset + page_size < total:
            time.sleep(0.02)

    texts = []
    for item in tqdm(moments, desc="获取未删除说说", unit="条"):
        content = item['content'] if item['content'] else ""
        nickname = item['name']
        create_time = Tool.format_timestamp(item['created_time'])

        pictures = ""
        if 'pic' in item:
            for picture in item['pic']:
                pictures += picture['url1'] + ","
        if 'video' in item:
            for picture in item['video']:
                pictures += picture['url1'] + ","
        pictures = pictures[:-1] if pictures != "" else pictures

        comments = []
        if 'commentlist' in item:
            for commentToMe in item['commentlist']:
                comment_content = commentToMe['content']
                comment_create_time = commentToMe['createTime2']
                comment_nickname = commentToMe['name']
                comment_uin = commentToMe['uin']
                comments.append([comment_create_time, comment_content, comment_nickname, comment_uin])

        texts.append([create_time, f"{nickname} ：{content}", pictures, comments, item.get('tid', '')])
    return texts
