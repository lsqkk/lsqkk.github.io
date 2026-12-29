import hashlib
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

import click

API_BASE = os.environ.get("QUARK_API_BASE", "https://api.130923.xyz").rstrip("/")
SITE_ORIGIN = os.environ.get("QUARK_SITE_ORIGIN", "https://lsqkk.github.io")
TOKEN_CACHE = Path.home() / ".quark-notice-token.json"


def _request_json(url, method="GET", body=None, token=None):
    headers = {"Origin": SITE_ORIGIN, "Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"error": raw[:200]}
        return err.code, payload


def _get_token(force_refresh=False):
    if not force_refresh and TOKEN_CACHE.exists():
        try:
            cached = json.loads(TOKEN_CACHE.read_text(encoding="utf-8"))
            if cached.get("token") and cached.get("expiresAt", 0) > time.time() * 1000 + 60_000:
                return cached["token"]
        except Exception:
            pass
    password = os.environ.get("QUARK_ADMIN_PASSWORD") or click.prompt("管理员密码", hide_input=True)
    pw_hash = hashlib.sha256(password.encode("utf-8")).hexdigest()
    status, payload = _request_json(
        f"{API_BASE}/api/admin?action=auth",
        method="POST",
        body={"passwordHash": pw_hash},
    )
    if status != 200 or not payload.get("token"):
        raise click.ClickException(f"管理员登录失败 ({status}): {payload.get('error', 'unknown')}")
    TOKEN_CACHE.write_text(
        json.dumps({"token": payload["token"], "expiresAt": payload["expiresAt"]}),
        encoding="utf-8",
    )
    try:
        os.chmod(TOKEN_CACHE, 0o600)
    except OSError:
        pass
    return payload["token"]


@click.group(invoke_without_command=True)
@click.argument("content", required=False)
@click.option("--title", default="", help="公告标题（默认：站点公告）")
@click.option("--kind", type=click.Choice(["announcement", "celebration", "system"]), default="announcement", help="公告类型")
@click.option("--href", default="", help="可选站内跳转链接（如 /posts/...）")
@click.pass_context
def cli(ctx, content, title, kind, href):
    """热更新站点公告：quark notice "公告内容" / list / delete <id>"""
    if ctx.invoked_subcommand is not None:
        return
    if not content:
        click.echo(ctx.get_help())
        return
    _publish(content=content, title=title, kind=kind, href=href)


def _publish(content, title="", kind="announcement", href=""):
    notice_id = f"srv-{int(time.time() * 1000)}"
    payload = {
        "id": notice_id,
        "title": title.strip() or ("站点公告" if kind == "announcement" else "节日庆祝" if kind == "celebration" else "站内提醒"),
        "content": content.strip(),
        "kind": kind,
        "createdAt": int(time.time() * 1000),
    }
    if href.strip():
        payload["href"] = href.strip()

    for attempt in range(2):
        token = _get_token(force_refresh=(attempt == 1))
        status, resp = _request_json(
            f"{API_BASE}/api/db",
            method="POST",
            body={"op": "set", "path": f"site_notices/{notice_id}", "value": payload},
            token=token,
        )
        if status == 401 and attempt == 0:
            continue
        if status != 200:
            raise click.ClickException(f"发布公告失败 ({status}): {resp.get('error', 'unknown')}")
        click.echo(f"已发布公告 {notice_id}: {payload['title']} - {payload['content']}")
        return


@cli.command("list")
def list_notices():
    """查看线上热更新公告列表"""
    status, resp = _request_json(f"{API_BASE}/api/db?path=site_notices")
    if status != 200:
        raise click.ClickException(f"读取失败 ({status}): {resp.get('error', 'unknown')}")
    data = resp.get("data") or {}
    if not data:
        click.echo("暂无热更新公告")
        return
    items = sorted(data.values(), key=lambda x: x.get("createdAt", 0), reverse=True)
    for item in items:
        ts = time.strftime("%Y-%m-%d %H:%M", time.localtime(item.get("createdAt", 0) / 1000))
        click.echo(f"[{item.get('id')}] ({ts}) {item.get('title')}: {item.get('content')}")


@cli.command("delete")
@click.argument("notice_id")
def delete_notice(notice_id):
    """删除一条线上公告"""
    for attempt in range(2):
        token = _get_token(force_refresh=(attempt == 1))
        status, resp = _request_json(
            f"{API_BASE}/api/db",
            method="POST",
            body={"op": "remove", "path": f"site_notices/{notice_id}"},
            token=token,
        )
        if status == 401 and attempt == 0:
            continue
        if status != 200:
            raise click.ClickException(f"删除失败 ({status}): {resp.get('error', 'unknown')}")
        click.echo(f"已删除公告 {notice_id}")
        return
