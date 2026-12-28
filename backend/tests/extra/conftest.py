# Tester's extra tests reuse the main fixtures (client, session_factory, seeded, db) and login().
# The main conftest is loaded under its own module name, so this file also works when the whole
# tests/ folder is run (both files are called conftest.py) and when tests/extra is run alone.
import importlib.util
import sys
from pathlib import Path

_main = Path(__file__).resolve().parents[1] / "conftest.py"
if "tests_main_conftest" not in sys.modules:
    _spec = importlib.util.spec_from_file_location("tests_main_conftest", _main)
    _mod = importlib.util.module_from_spec(_spec)
    sys.modules["tests_main_conftest"] = _mod
    _spec.loader.exec_module(_mod)
sys.path.insert(0, str(Path(__file__).resolve().parent))

from tests_main_conftest import client, db, login, seeded, session_factory  # noqa: E402,F401
