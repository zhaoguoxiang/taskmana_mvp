"""
TaskMana MVP — Task & Link CRUD with Kanban UI.

Start with:
    uv run python main.py              # default: http://0.0.0.0:8000
    uv run python main.py --port 9000  # custom port
    uv run python main.py --db ./mydb.db  # custom database path

Before first start, create a user:
    uv run python cli.py create-user

Required environment variables:
    TASKMANA_SECRET_KEY   — JWT signing key (required)
    TASKMANA_TOKEN_EXPIRE_MINUTES — token lifetime in minutes (default: 5256000 / 10 years)
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import uvicorn
from dotenv import load_dotenv

load_dotenv()


def main() -> None:
    parser = argparse.ArgumentParser(description="TaskMana MVP Server")
    parser.add_argument("--host", default="0.0.0.0", help="Bind address (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8000, help="Port (default: 8000)")
    parser.add_argument("--db", default=os.getenv("TASKMANA_DB_PATH"), help="SQLite database path (default: ./taskmana.db)")
    parser.add_argument("--reload", action="store_true", help="Enable auto-reload for development")
    args = parser.parse_args()

    # ── Security check ──
    if not os.getenv("TASKMANA_SECRET_KEY"):
        print("✗ TASKMANA_SECRET_KEY environment variable is required.")
        print("  Generate one:  python -c \"import secrets; print(secrets.token_urlsafe(32))\"")
        print("  Then add it to .env or export it.")
        sys.exit(1)

    # Initialize DB before starting server.
    from taskmana.database import init_db, get_engine
    from taskmana.paths import DEFAULT_DB_PATH
    from sqlmodel import Session, select
    from taskmana.model import User

    db_path = Path(args.db).resolve() if args.db else DEFAULT_DB_PATH
    os.environ["TASKMANA_DB_PATH"] = str(db_path)
    init_db(db_path)
    print(f"✓ Database initialized at {db_path}")

    # Check if a user exists.
    engine = get_engine()
    with Session(engine) as session:
        user = session.exec(select(User)).first()
        if user is None:
            print()
            print("⚠  No user found!  Create one with:")
            print("     uv run python cli.py create-user")
            print()

    print(f"✓ Starting TaskMana MVP on http://{args.host}:{args.port}")
    print(f"✓ API docs at http://{args.host}:{args.port}/docs")
    print()

    uvicorn.run(
        "taskmana.web.app:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
    )


if __name__ == "__main__":
    main()
