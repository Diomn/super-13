"""Автономная система памяти и бэкапов «Сверх-13» (Чёрный Ящик 2.0: Двойной снэпшот + Бэкапы + GitHub).

Запускается тихо в фоне при старте и закрытии пульта:
1. Читает актуальную APP_VERSION прямо из server.py.
2. Собирает ДВА лёгких профильных снимка (чтобы ничего не обрезалось в чатах ИИ):
   - SUPER13_BACKEND_SNAPSHOT.txt (документация, config.json, Python-ядро и тесты)
   - SUPER13_UI_SNAPSHOT.txt (docs/DESIGN.md и весь фронтенд static/*)
3. При изменениях кладёт локальный бэкап в backups/v{VERSION}_{DATE}/ (хранит последние 20).
4. Если настроен Git — тихо коммитит и пушит на GitHub (при офлайне не падает).
"""

import datetime
import hashlib
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

BACKEND_SNAPSHOT_FILES: List[str] = [
    "docs/ROADMAP.md",
    "docs/CHRONICLE.md",
    "docs/LESSONS.md",
    "config.json",
    "requirements.txt",
    "START_SUPER13.bat",
    "server.py",
    "hands.py",
    "telegram_bridge.py",
    "auto_sync.py",
    "tests/smoke_test.py",
]

UI_SNAPSHOT_FILES: List[str] = [
    "docs/DESIGN.md",
    "static/index.html",
    "static/app.js",
    "static/style.css",
    "static/theme.css",
]

SNAPSHOT_FILES: List[str] = BACKEND_SNAPSHOT_FILES + UI_SNAPSHOT_FILES

MAX_LOCAL_BACKUPS = 20
VERSION_RE = re.compile(r'^APP_VERSION\s*=\s*["\']([^"\']+)["\']', re.MULTILINE)


def _read_app_version(base_dir: Path) -> str:
    srv = base_dir / "server.py"
    if srv.exists():
        text = srv.read_text(encoding="utf-8", errors="replace")
        m = VERSION_RE.search(text)
        if m:
            ver = m.group(1).strip()
            return ver if ver.lower().startswith("v") else f"v{ver}"
    return "v0.0.0"


def _safe_dir_token(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", text).strip("_") or "v0"


def _compute_state_hash(base_dir: Path) -> str:
    h = hashlib.sha256()
    for rel in SNAPSHOT_FILES:
        p = base_dir / rel
        if p.exists() and p.is_file():
            h.update(rel.encode("utf-8"))
            h.update(p.read_bytes())
    return h.hexdigest()


def _format_session_summary(session_summary: Optional[Dict[str, Any]]) -> str:
    if not session_summary:
        return ""
    opened = session_summary.get("opened_at") or "—"
    closed = session_summary.get("closed_at") or datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    model = session_summary.get("active_model") or "не загружена"
    msg_cnt = int(session_summary.get("message_count") or 0)
    lines = [
        "# SESSION SUMMARY (последняя сессия)",
        f"# Открыто: {opened} | Закрыто: {closed}",
        f"# Активная модель: {model} | Сообщений за сессию: {msg_cnt}",
    ]
    hands_recent = session_summary.get("hands_recent") or []
    if hands_recent:
        lines.append("# Последние действия «Рук»:")
        for it in hands_recent[:5]:
            st = it.get("status", "?")
            act = it.get("action", "?")
            sm = str(it.get("summary") or "")[:90]
            lines.append(f"#   - [{st}] {act}: {sm}")
    else:
        lines.append("# Последние действия «Рук»: нет")
    return "\n".join(lines)


def _write_snapshot_file(
    base_dir: Path,
    filename: str,
    title: str,
    file_list: List[str],
    version: str,
    session_summary: Optional[Dict[str, Any]] = None,
) -> None:
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    parts = [f"# {title} | {version} | {now_str}"]
    summary_block = _format_session_summary(session_summary)
    if summary_block:
        parts.append(summary_block)
    for rel in file_list:
        p = base_dir / rel
        if p.exists() and p.is_file():
            text = p.read_text(encoding="utf-8", errors="replace")
            parts.append(f"\n===== FILE: {rel} =====\n{text}")
    (base_dir / filename).write_text("\n".join(parts), encoding="utf-8")


def _build_snapshot(
    base_dir: Path,
    version: str,
    session_summary: Optional[Dict[str, Any]] = None,
) -> None:
    _write_snapshot_file(
        base_dir,
        "SUPER13_BACKEND_SNAPSHOT.txt",
        "SUPER-13 BACKEND SNAPSHOT",
        BACKEND_SNAPSHOT_FILES,
        version,
        session_summary=session_summary,
    )
    _write_snapshot_file(
        base_dir,
        "SUPER13_UI_SNAPSHOT.txt",
        "SUPER-13 UI SNAPSHOT",
        UI_SNAPSHOT_FILES,
        version,
        session_summary=None,
    )
    legacy_snap = base_dir / "SUPER13_SNAPSHOT.txt"
    if legacy_snap.exists():
        try:
            legacy_snap.unlink()
        except OSError:
            pass


def _make_local_backup(base_dir: Path, version: str) -> Path:
    backups_root = base_dir / "backups"
    backups_root.mkdir(parents=True, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    safe_ver = _safe_dir_token(version)
    dst_dir = backups_root / f"{safe_ver}_{stamp}"
    dst_dir.mkdir(parents=True, exist_ok=True)

    for rel in SNAPSHOT_FILES:
        src = base_dir / rel
        if src.exists() and src.is_file():
            target = dst_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)

    hist = base_dir / "data" / "history.json"
    if hist.exists() and hist.stat().st_size < 10 * 1024 * 1024:
        target = dst_dir / "data" / "history.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(hist, target)

    backup_dirs = sorted(
        [d for d in backups_root.iterdir() if d.is_dir() and not d.name.startswith(".")],
        key=lambda d: d.stat().st_mtime,
    )
    while len(backup_dirs) > MAX_LOCAL_BACKUPS:
        old = backup_dirs.pop(0)
        shutil.rmtree(old, ignore_errors=True)

    return dst_dir


def _run_git(base_dir: Path, args: List[str], timeout: int = 15) -> subprocess.CompletedProcess:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.run(
        ["git", *args],
        cwd=str(base_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="ignore",
        timeout=timeout,
        creationflags=creationflags,
    )


def _sync_github(base_dir: Path, version: str) -> str:
    if not (base_dir / ".git").exists() or not shutil.which("git"):
        return "git_not_configured"
    try:
        st = _run_git(base_dir, ["status", "--porcelain"], timeout=10)
        if st.returncode != 0:
            return "git_status_error"
        if not st.stdout.strip():
            return "git_up_to_date"

        _run_git(base_dir, ["add", "."], timeout=10)
        stamp = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
        commit = _run_git(base_dir, ["commit", "-m", f"Super-13 {version} ({stamp})"], timeout=15)
        if commit.returncode != 0:
            return "git_commit_skipped"

        push = _run_git(base_dir, ["push"], timeout=20)
        return "git_pushed" if push.returncode == 0 else "git_push_offline"
    except Exception:
        return "git_error"


def run_auto_sync(
    base_dir: Path,
    force_snapshot: bool = False,
    session_summary: Optional[Dict[str, Any]] = None,
) -> None:
    try:
        version = _read_app_version(base_dir)
        state_file = base_dir / "backups" / ".last_sync_hash"
        current_hash = _compute_state_hash(base_dir)
        last_hash = state_file.read_text(encoding="utf-8").strip() if state_file.exists() else ""

        backend_snap = base_dir / "SUPER13_BACKEND_SNAPSHOT.txt"
        ui_snap = base_dir / "SUPER13_UI_SNAPSHOT.txt"
        changed = (current_hash != last_hash)

        if force_snapshot or changed or not backend_snap.exists() or not ui_snap.exists():
            _build_snapshot(base_dir, version, session_summary=session_summary)

        if changed:
            bdir = _make_local_backup(base_dir, version)
            state_file.parent.mkdir(parents=True, exist_ok=True)
            state_file.write_text(current_hash, encoding="utf-8")
            print(f"[Super-13] Auto-backup saved: {bdir.name}")

        git_res = _sync_github(base_dir, version)
        print(f"[Super-13] Auto-sync ({version}): {git_res}")
    except Exception as exc:
        print(f"[Super-13] Auto-sync warning: {exc}")
