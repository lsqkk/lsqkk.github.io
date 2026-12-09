import threading
import webbrowser
from pathlib import Path

import click

from ..utils import get_blog_root


@click.command()
@click.option("--port", "-p", default=5050, show_default=True, help="本地服务器端口。")
@click.option("--no-browser", "-n", is_flag=True, help="跳过自动打开浏览器。")
@click.option("--host", "-h", default="127.0.0.1", show_default=True, help="本地服务器地址。")
@click.option("--debug", "-d", is_flag=True, help="启用 Flask 调试模式。")
def cli(port, no_browser, host, debug):
    """启动 Quark 本地管理面板。"""
    try:
        from ..config_editor.app import run_server
    except ImportError as error:
        raise click.ClickException("请先安装 Flask。") from error

    json_dir = Path(get_blog_root()) / "src" / "config" / "json"
    if not json_dir.is_dir():
        raise click.ClickException(f"找不到配置目录：{json_dir}")

    url = f"http://{host}:{port}"
    click.echo(f"Quark 管理面板：{url}")
    if no_browser:
        run_server(host=host, port=port, debug=debug, json_dir=json_dir)
        return

    browser_timer = threading.Timer(1, webbrowser.open, args=(url,))
    browser_timer.daemon = True
    browser_timer.start()
    try:
        run_server(host=host, port=port, debug=debug, json_dir=json_dir)
    finally:
        browser_timer.cancel()
