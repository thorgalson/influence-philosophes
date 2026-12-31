#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Pipeline complet : extraction Wikidata (si nécessaire) + génération de tous les graphes et exports."""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def main() -> int:
    extra_args = sys.argv[1:]
    fetch_cmd = [sys.executable, str(ROOT / "scripts" / "fetch_wikidata.py"), "--include-students", *extra_args]
    res = subprocess.run(fetch_cmd)
    if res.returncode != 0:
        return res.returncode

    build_cmd = [sys.executable, str(ROOT / "scripts" / "build_graphs.py")]
    return subprocess.run(build_cmd).returncode


if __name__ == "__main__":
    sys.exit(main())
