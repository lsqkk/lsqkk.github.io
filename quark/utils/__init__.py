"""Quark 维护命令共用的工具。"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import click


def get_blog_root():
    """获取博客根目录。"""
    return str(Path(__file__).resolve().parents[2])


def run_npm_script(script):
    """在仓库根目录执行项目的 npm 脚本。"""
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if npm is None:
        raise click.ClickException("找不到 npm，请先安装 Node.js。")
    click.echo(f"执行命令: npm run {script}")
    try:
        subprocess.run([npm, "run", script], cwd=get_blog_root(), check=True)
    except subprocess.CalledProcessError as e:
        raise click.ClickException(f"npm run {script} 失败（退出码 {e.returncode}）。") from e
    except OSError as e:
        raise click.ClickException(f"无法运行 npm: {e}") from e


def run_python_script(script_name, *args):
    """运行 quark/scripts/ 中的维护脚本。"""
    root = Path(get_blog_root())
    script_path = root / "quark" / "scripts" / script_name
    return subprocess.run([sys.executable, script_path, *args], cwd=root, check=True)
