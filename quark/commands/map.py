import click


@click.command()
def cli():
    """兼容命令：Astro 构建会自动生成网站地图"""
    click.echo("网站地图由 `quark build` 和 GitHub Pages 构建自动生成。")
