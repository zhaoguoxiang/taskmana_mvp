# AGENTS.md — TaskMana MVP

## How to run

```bash
# 1. Install dependencies (uses uv; Python 3.14+ required)
uv sync

# 2. Set the mandatory secret key (must happen BEFORE any Python import!)
export TASKMANA_SECRET_KEY=$(python -c "import secrets; print(secrets.token_urlsafe(32))")

# 3. Create the single admin user (interactive)
uv run python cli.py create-user

# 4. Start the dev server
uv run python main.py --reload
# → http://localhost:8000  |  API docs: http://localhost:8000/docs
```

## Gotcha: env var must be set before imports

`auth.py` calls `load_dotenv()` and raises `RuntimeError` at **import time** if `TASKMANA_SECRET_KEY` is not set. This means:

- `export TASKMANA_SECRET_KEY=...` before running _any_ project command (`main.py`, `cli.py`, or even `python -c "import auth"`)
- The `.env` file is auto-loaded by `python-dotenv`, but only if the working directory is the project root
- If you get `RuntimeError: TASKMANA_SECRET_KEY environment variable is required.`, it's an import-time failure — set the var and retry

## Architecture

Flat single-file project — no `src/` package, no namespace packages.

| Module | Role |
|--------|------|
| `main.py` | Entrypoint: env check, DB init, user check, uvicorn start |
| `api.py` | FastAPI app definition, all REST routes, MCP mount |
| `model.py` | SQLModel entities (`Task`, `Link`, `AuditLog`, `User`) + enums |
| `database.py` | Engine factory, `init_db()`, session dependency |
| `service.py` | Pure CRUD functions (no graph logic) |
| `auth.py` | JWT + bcrypt auth, `get_current_user` dependency |
| `audit.py` | Audit log serializers + SQLAlchemy event listeners |
| `mcp_serve.py` | MCP server tools (13 tools) + HTTP auth middleware |
| `cli.py` | Admin CLI (`create-user` only) |
| `static/` | Frontend SPA (vanilla HTML/CSS/JS, Cytoscape.js, Vditor) |

**Import chain to watch:** `main.py` → `database.py` → `model.py` (always safe). `cli.py` → `auth.py` (needs `TASKMANA_SECRET_KEY`). `api.py` → `auth.py` + `mcp_serve.py` + `service.py`.

## Database

- SQLite with `check_same_thread=False` (required for FastAPI async)
- Foreign keys enabled per-connection via `PRAGMA foreign_keys = ON` event listener
- `init_db()` in `database.py` handles schema migration for the `position` column with `ALTER TABLE` fallback
- Orphan links (links to deleted tasks) are cleaned up during `init_db()`
- Default DB path: `./taskmana.db` (set via `--db` flag or `TASKMANA_DB_PATH` env in Docker)
- `.gitignore` excludes `*.db`

## Single-user constraint

Only one `User` row may exist. `cli.py create-user` will reject if a user already exists. User management is CLI-only — there is no public registration endpoint.

## No tests, lint, or CI

This project has no test suite, no linter config, no formatter config, and no CI workflows. Do not try to run `pytest`, `ruff`, `mypy`, etc. — none are configured.

## Conventions

- Every `.py` file uses `from __future__ import annotations`
- List fields (`tags`, `people`) use `sa_type=JSON` via SQLAlchemy Column
- Enums are `str, Enum` (stored as strings in DB)
- Service functions accept `session: Session` as the first positional argument
- README.md and SKILL.md are the primary documentation — keep them in sync with code changes
