import click

from .push import cli as push
from .updateposts import cli as updateposts


@click.command()
@click.argument("message", required=False, default="更新 - 更新了文章")
@click.option("--no-update", is_flag=True, help="跳过刷新文章元数据和 RSS")
@click.option("--no-map", is_flag=True, expose_value=False, help="兼容旧命令，网站地图由构建自动生成")
@click.option("--no-push", is_flag=True, help="跳过 Git 推送")
@click.option("--dry-run", "-n", is_flag=True, help="只显示将要执行的命令")
@click.option("--force", "-f", is_flag=True, help="强制推送")
@click.pass_context
def cli(ctx, message, no_update, no_push, dry_run, force):
    """刷新文章数据并推送源码，由 GitHub Actions 构建。"""
    if no_update and no_push:
        click.echo("已跳过所有步骤。")
        return

    if not no_update:
        click.echo("刷新文章数据: quark updateposts")
    if not no_push:
        force_flag = " --force" if force else ""
        click.echo(f"推送源码: quark push {message!r}{force_flag}")
    if dry_run or not click.confirm("确定执行以上操作吗？"):
        return

    if not no_update:
        ctx.invoke(updateposts)
    if not no_push:
        ctx.invoke(push, message=message, force=force)
