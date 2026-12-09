import click

from .build import cli as build


@click.command()
@click.pass_context
def cli(ctx):
    """兼容命令，执行 `quark build`。"""
    ctx.invoke(build)
