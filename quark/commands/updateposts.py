import click

from ..utils import run_npm_script


@click.command()
def cli():
    """刷新文章元数据和 RSS。"""
    run_npm_script("gen:posts")
