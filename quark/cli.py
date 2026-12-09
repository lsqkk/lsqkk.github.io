from importlib import import_module
from pathlib import Path

import click


@click.group()
def cli():
    """奇夸克博客维护工具。"""


for command_file in sorted(Path(__file__).with_name("commands").glob("*.py")):
    name = command_file.stem
    if not name.startswith("_"):
        module = import_module(f".commands.{name}", package=__package__ or "quark")
        cli.add_command(module.cli, name=name)


if __name__ == "__main__":
    cli()
