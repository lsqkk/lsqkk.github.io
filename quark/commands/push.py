import subprocess

import click

from ..utils import get_blog_root


@click.command()
@click.argument("message")
@click.option("--remote", default="origin", help="Git 远程仓库名称")
@click.option("--branch", default="main", help="Git 分支名称")
@click.option("--force", is_flag=True, help="强制推送")
def cli(message, remote, branch, force):
    """提交并推送源码更改。"""
    blog_root = get_blog_root()
    try:
        subprocess.run(["git", "add", "--all"], cwd=blog_root, check=True)
        diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=blog_root)
        if diff.returncode == 1:
            subprocess.run(["git", "commit", "-m", message], cwd=blog_root, check=True)
        else:
            diff.check_returncode()
            click.echo("没有新的更改可提交。")

        push_args = ["git", "push"]
        if force:
            push_args.append("--force")
        subprocess.run([*push_args, "--", remote, branch], cwd=blog_root, check=True)
    except subprocess.CalledProcessError as e:
        raise click.ClickException(f"git {e.cmd[1]} 失败（退出码 {e.returncode}）。") from e
    except OSError as e:
        raise click.ClickException(f"无法运行 Git: {e}") from e
    click.echo("推送完成。")
