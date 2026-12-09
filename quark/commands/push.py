import subprocess

import click

from ..utils import get_blog_root
from .update import update_content


@click.command()
@click.argument("message")
@click.option("--remote", default="origin", help="Git 远程仓库名称")
@click.option("--branch", default="main", help="Git 分支名称")
@click.option("--force", is_flag=True, help="仅在远端分支未被他人更新时强制推送。")
@click.option("--no-update", is_flag=True, help="跳过文章数据和更新日志刷新。")
@click.option("--with-qq", is_flag=True, help="加入 QQ 空间导出。")
@click.option("--dry-run", "-n", is_flag=True, help="显示发布计划，跳过更新和 Git 操作。")
def cli(message, remote, branch, force, no_update, with_qq, dry_run):
    """刷新发布数据、提交更改并推送源码。"""
    if no_update and with_qq:
        raise click.UsageError("--no-update 和 --with-qq 不能同时使用。")
    if dry_run:
        if not no_update:
            command = "quark update --with-qq" if with_qq else "quark update"
            click.echo(f"刷新发布数据: {command}")
        click.echo(f"提交 {message!r} 并推送到 {remote}/{branch}")
        return

    blog_root = get_blog_root()
    try:
        current_branch = subprocess.run(
            ["git", "branch", "--show-current"], cwd=blog_root,
            check=True, capture_output=True, text=True,
        ).stdout.strip()
        if current_branch != branch:
            raise click.ClickException(f"请切换到 {branch} 再推送。当前分支：{current_branch or '游离 HEAD'}。")
        if not no_update:
            update_content(with_qq=with_qq)
        subprocess.run(["git", "add", "--all"], cwd=blog_root, check=True)
        diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=blog_root)
        if diff.returncode == 1:
            subprocess.run(["git", "commit", "-m", message], cwd=blog_root, check=True)
        else:
            diff.check_returncode()
            click.echo("没有新的更改可提交。")

        push_args = ["git", "push"]
        if force:
            push_args.append("--force-with-lease")
        subprocess.run([*push_args, "--", remote, branch], cwd=blog_root, check=True)
    except subprocess.CalledProcessError as e:
        raise click.ClickException(f"git {e.cmd[1]} 失败（退出码 {e.returncode}）。") from e
    except OSError as e:
        raise click.ClickException(f"无法运行 Git: {e}") from e
    click.echo("推送完成。")
