"""Vercel serverless Python entrypoint wrapping PARTY BY AKSHIT HTTP APIs."""
import os
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

os.environ.setdefault("VERCEL", "1")
import server  # noqa: E402


class handler(server.Handler):
    """Handles all /api/* requests on Vercel using Python stdlib HTTP handler."""
    pass
