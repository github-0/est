"""
Reads Firebase credentials from project files (single source of truth).
Import this module instead of hardcoding credentials in maintenance scripts.
"""

import json
from pathlib import Path

_HERE = Path(__file__).parent

SERVICE_ACCOUNT_KEY = _HERE / "service_account.json"
PROJECT_ID          = json.loads(SERVICE_ACCOUNT_KEY.read_text())["project_id"]
