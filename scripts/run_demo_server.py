"""Demo 用启动脚本：起本地控制台（读取项目 .env）。"""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.chdir(ROOT)

from playranger.cli import main  # noqa: E402

if __name__ == "__main__":
    port = os.environ.get("DEMO_PORT", "7860")
    main(["server", "--host", "127.0.0.1", "--port", port])
