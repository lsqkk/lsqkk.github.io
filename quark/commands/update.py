import click

from ..utils import run_npm_script
from ._update_log import update_log


def update_content(target="all", *, with_qq=False, since=None, until=None):
    if target == "qq" or with_qq:
        try:
            from ..qqexport.core import run
            run()
        except Exception as error:
            raise click.ClickException(f"QQ 空间导出失败: {error}") from error
    if target in ("all", "log"):
        update_log(since, until)
    if target in ("all", "posts"):
        run_npm_script("gen:posts")


@click.command()
@click.argument("target", type=click.Choice(["all", "posts", "log", "qq"]), default="all")
@click.option("--with-qq", is_flag=True, help="在默认更新流程中加入 QQ 空间导出。")
@click.option("--since", type=click.DateTime(formats=["%Y-%m-%d"]), help="日志起始日期。")
@click.option("--until", type=click.DateTime(formats=["%Y-%m-%d"]), help="日志截止日期。")
def cli(target, with_qq, since, until):
    """刷新文章索引、摘要 RSS 与更新日志。可单独更新 posts、log 或 qq。"""
    if with_qq and target != "all":
        raise click.UsageError("--with-qq 仅用于更新全部数据。")
    if (since or until) and target not in ("all", "log"):
        raise click.UsageError("--since 和 --until 用于更新日志。")
    update_content(
        target, with_qq=with_qq,
        since=since.date().isoformat() if since else None,
        until=until.date().isoformat() if until else None,
    )
