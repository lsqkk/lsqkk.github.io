import click

@click.command()
def cli():
    """显示帮助信息"""
    click.echo("""
Quark 博客管理工具 - 帮助

基本命令:
  quark serve [--port PORT] [--host] [--dev]
                               构建后预览，或用 --dev 启动开发服务器
  quark build [--mode MODE]      构建站点（默认 source，仅生成 dist）
                               artifact 模式导出到独立目录（默认 .quark-artifact）
  quark updatelog [--since DATE] [--until DATE]
                               根据 Git 提交记录更新 assets/data/log.json
  quark updateposts              刷新 posts/posts.json 和 posts/rss.xml
  quark checkassets              检查未被 HTML 引用的 CSS/JS
  quark map                      兼容命令（已弃用；sitemap 随 build 自动生成）
  quark ppush [MESSAGE]          刷新文章数据并推送源码，由 GitHub Actions 构建
  quark push MESSAGE [--remote REMOTE] [--branch BRANCH]
  quark qqexport                 从 QQ 空间导出说说并更新 assets/data/dt.json
""")
