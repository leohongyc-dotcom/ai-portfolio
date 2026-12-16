import sys
from pathlib import Path

# 让 `pytest` 直接 import main / config / llm
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))