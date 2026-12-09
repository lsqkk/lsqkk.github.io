import click

from ..utils import run_npm_script


@click.command()
@click.option("--port", default=4321, show_default=True, help="服务器端口。")
@click.option("--host", is_flag=True, help="监听局域网。")
@click.option("--dev", is_flag=True, help="启动支持热更新的开发服务器。")
def cli(port, host, dev):
    """构建并预览站点，或用 --dev 启动开发服务器。"""
    args = ["--port", str(port)]
    if host:
        args.append("--host")
    try:
        if not dev:
            run_npm_script("build")
        run_npm_script("dev" if dev else "preview", *args)
    except KeyboardInterrupt:
        click.echo("服务器已停止。")
