"""Безопасный контур «Руки» (управление ПК по Правилу 1 минуты) для «Сверх-13».

Принципы безопасности:
1. По умолчанию при запуске пульта «Руки» ВЫКЛЮЧЕНЫ (enabled = False).
2. Ни одно действие не выполняется напрямую — только 2 фазы: propose -> confirm (TTL 60 сек).
3. Жёсткий фильтр опасных команд, метасимволов оболочки и системных/исполняемых файлов.
4. Работает на Windows без сторонних pip-пакетов (ctypes Win32 API + subprocess shell=False).
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

PENDING_TTL_SEC = 60
MAX_LOG_ITEMS = 50

# Строгий белый список команд
ALLOWED_GUI_APPS = {
    "notepad": "notepad.exe",
    "notepad.exe": "notepad.exe",
    "calc": "calc.exe",
    "calc.exe": "calc.exe",
    "mspaint": "mspaint.exe",
    "mspaint.exe": "mspaint.exe",
    "explorer": "explorer.exe",
    "explorer.exe": "explorer.exe",
    "code": "code",
}

ALLOWED_CLI_COMMANDS: Dict[str, Optional[List[str]]] = {
    "whoami": None,
    "hostname": None,
    "ipconfig": None,
    "tasklist": None,
    "ping": None,
    "git": ["status", "log", "branch", "diff", "remote"],
    "lms": ["status", "ps", "ls"],
}

# Запрещённые метасимволы и опасные паттерны
SHELL_META_RE = re.compile(r"[;&|`$><\r\n]")
DANGEROUS_PATTERNS = [
    r"\brm\b",
    r"\bdel\b",
    r"\berase\b",
    r"\brmdir\b",
    r"\brd\b",
    r"\bformat\b",
    r"\bdiskpart\b",
    r"\bshutdown\b",
    r"\brestart-computer\b",
    r"\breg\b",
    r"\bregedit\b",
    r"\bbcdedit\b",
    r"\bcipher\b",
    r"\btakeown\b",
    r"\bicacls\b",
    r"\bschtasks\b",
    r"\bnet\s+(user|localgroup)\b",
    r"\bpowershell\b",
    r"\bpwsh\b",
    r"\bcmd(\.exe)?\b",
    r"\bwscript\b",
    r"\bcscript\b",
    r"\bmshta\b",
    r"\brundll32\b",
    r"\bcertutil\b",
    r"\bbitsadmin\b",
    r"\bcurl\b",
    r"\bwget\b",
    r"\biex\b",
    r"\binvoke-expression\b",
]
DANGEROUS_RE = re.compile("|".join(DANGEROUS_PATTERNS), re.IGNORECASE)

BLOCKED_PATH_EXTS = {
    ".exe", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".jse",
    ".wsf", ".msi", ".msp", ".reg", ".scr", ".pif", ".com", ".hta", ".lnk",
}

BLOCKED_PATH_PREFIXES = (
    "c:\\windows\\system32",
    "c:\\windows\\syswow64",
    "/etc",
    "/bin",
    "/sbin",
    "/usr/bin",
)

ALLOWED_KEYS = {
    "enter": 0x0D,
    "tab": 0x09,
    "esc": 0x1B,
    "space": 0x20,
    "backspace": 0x08,
    "up": 0x26,
    "down": 0x28,
    "left": 0x25,
    "right": 0x27,
}

HANDS_TAG_RE = re.compile(r"\[\[HANDS:\s*(\{[\s\S]*?\})\s*\]\]")


def extract_hands_proposal(text: str) -> Optional[Dict[str, Any]]:
    """Извлекает JSON-предложение действия [[HANDS: {...}]] из ответа LLM."""
    if not text:
        return None
    m = HANDS_TAG_RE.search(text)
    if not m:
        return None
    try:
        obj = json.loads(m.group(1))
        if isinstance(obj, dict) and obj.get("action"):
            return obj
    except Exception:
        return None
    return None


def strip_hands_tag(text: str) -> str:
    if not text:
        return ""
    return HANDS_TAG_RE.sub("", text).strip()


def validate_open_path(params: Dict[str, Any]) -> Tuple[bool, str, Dict[str, Any]]:
    raw_path = str(params.get("path") or "").strip().strip('"').strip("'")
    if not raw_path:
        return False, "Не указан путь к папке или файлу.", {}
    if len(raw_path) > 400:
        return False, "Слишком длинный путь.", {}
    if SHELL_META_RE.search(raw_path):
        return False, "Запрещённые спецсимволы в пути.", {}

    low = raw_path.lower().replace("/", "\\")
    for pref in BLOCKED_PATH_PREFIXES:
        if low.startswith(pref.replace("/", "\\")):
            return False, f"Доступ к системной папке заблокирован: {raw_path}", {}

    ext = Path(raw_path).suffix.lower()
    if ext in BLOCKED_PATH_EXTS:
        return False, f"Прямой запуск исполняемого/скриптового файла ({ext}) заблокирован политикой безопасности.", {}

    return True, f"Открыть путь: {raw_path}", {"path": raw_path}


def validate_run_command(params: Dict[str, Any]) -> Tuple[bool, str, Dict[str, Any]]:
    raw_cmd = str(params.get("command") or "").strip()
    if not raw_cmd:
        return False, "Пустая команда.", {}
    if len(raw_cmd) > 220:
        return False, "Команда слишком длинная (лимит 220 символов).", {}
    if SHELL_META_RE.search(raw_cmd):
        return False, "Заблокировано: обнаружены метасимволы оболочки (;, &, |, >, <, $, `).", {}
    if DANGEROUS_RE.search(raw_cmd):
        return False, "Заблокировано фильтром опасных команд.", {}

    try:
        tokens = shlex.split(raw_cmd, posix=(os.name != "nt"))
    except ValueError:
        return False, "Некорректные кавычки в команде.", {}
    if not tokens:
        return False, "Пустая команда.", {}

    cmd_name = tokens[0].lower()
    args = tokens[1:]

    if cmd_name in ALLOWED_GUI_APPS:
        if len(args) > 1:
            return False, f"Для {cmd_name} разрешён максимум 1 аргумент (путь).", {}
        if args:
            ok, msg, _ = validate_open_path({"path": args[0]})
            if not ok:
                return False, msg, {}
        return True, f"Запустить приложение: {raw_cmd}", {
            "command": raw_cmd,
            "mode": "gui",
            "argv": [ALLOWED_GUI_APPS[cmd_name], *args],
        }

    if cmd_name in ALLOWED_CLI_COMMANDS:
        sub_allowed = ALLOWED_CLI_COMMANDS[cmd_name]
        if sub_allowed is not None:
            if not args or args[0].lower() not in sub_allowed:
                return (
                    False,
                    f"Для «{cmd_name}» разрешены только подкоманды: {', '.join(sub_allowed)}.",
                    {},
                )
        if cmd_name == "ping" and len(args) > 4:
            return False, "Слишком много аргументов для ping.", {}
        return True, f"Выполнить команду: {raw_cmd}", {
            "command": raw_cmd,
            "mode": "cli",
            "argv": [cmd_name, *args],
        }

    allowed_list = sorted(set(list(ALLOWED_GUI_APPS.keys()) + list(ALLOWED_CLI_COMMANDS.keys())))
    return (
        False,
        f"Команда «{cmd_name}» не входит в белый список ({', '.join(allowed_list)}).",
        {},
    )


def validate_window_input(params: Dict[str, Any]) -> Tuple[bool, str, Dict[str, Any]]:
    window_title = str(params.get("window_title") or "").strip()[:120]
    text = str(params.get("text") or "")[:300]
    key = str(params.get("key") or "").strip().lower()
    click_type = str(params.get("click_type") or "none").strip().lower()

    x = params.get("x")
    y = params.get("y")
    clean_x: Optional[int] = None
    clean_y: Optional[int] = None
    if x is not None and str(x).strip() != "":
        try:
            clean_x = int(x)
            if not (0 <= clean_x <= 7680):
                return False, "Координата X вне допустимых границ (0..7680).", {}
        except ValueError:
            return False, "Координата X должна быть целым числом.", {}
    if y is not None and str(y).strip() != "":
        try:
            clean_y = int(y)
            if not (0 <= clean_y <= 4320):
                return False, "Координата Y вне допустимых границ (0..4320).", {}
        except ValueError:
            return False, "Координата Y должна быть целым числом.", {}

    if (clean_x is None) != (clean_y is None):
        return False, "Нужно указать обе координаты X и Y либо оставить обе пустыми.", {}

    if click_type not in ("none", "left", "double", "right"):
        return False, "Неизвестный тип клика (допустимо: none, left, double, right).", {}
    if clean_x is not None and click_type == "none":
        click_type = "left"

    if key and key not in ALLOWED_KEYS:
        return False, f"Клавиша «{key}» не в списке разрешённых ({', '.join(ALLOWED_KEYS.keys())}).", {}

    if not window_title and clean_x is None and not text and not key:
        return False, "Укажи хотя бы окно, координаты клика, текст или клавишу.", {}

    parts: List[str] = []
    if window_title:
        parts.append(f"окно «{window_title}»")
    if clean_x is not None and clean_y is not None:
        parts.append(f"клик ({click_type}) в ({clean_x}, {clean_y})")
    if text:
        short_t = text if len(text) <= 40 else text[:37] + "..."
        parts.append(f"ввод «{short_t}»")
    if key:
        parts.append(f"клавиша [{key.upper()}]")

    clean_params = {
        "window_title": window_title,
        "x": clean_x,
        "y": clean_y,
        "click_type": click_type,
        "text": text,
        "key": key,
    }
    return True, "Ввод в окно: " + " → ".join(parts), clean_params


# === Win32-исполнитель для клика и Unicode-ввода (без внешних библиотек) ===
def _win32_focus_window(title_substr: str) -> Optional[str]:
    if sys.platform != "win32" or not title_substr:
        return None
    user32 = ctypes.windll.user32
    target_low = title_substr.lower()
    matched: List[Tuple[int, str]] = []

    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _enum_cb(hwnd, lparam):
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                title = buf.value
                if target_low in title.lower():
                    matched.append((hwnd, title))
                    return False
        return True

    user32.EnumWindows(WNDENUMPROC(_enum_cb), 0)
    if not matched:
        return None
    hwnd, found_title = matched[0]
    SW_RESTORE = 9
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    user32.SetForegroundWindow(hwnd)
    time.sleep(0.12)
    return found_title


def _win32_click(x: int, y: int, click_type: str) -> None:
    user32 = ctypes.windll.user32
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.05)
    MOUSEEVENTF_LEFTDOWN = 0x0002
    MOUSEEVENTF_LEFTUP = 0x0004
    MOUSEEVENTF_RIGHTDOWN = 0x0008
    MOUSEEVENTF_RIGHTUP = 0x0010

    if click_type == "right":
        user32.mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0)
        user32.mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0)
    elif click_type == "double":
        for _ in range(2):
            user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
            user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
            time.sleep(0.06)
    else:
        user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    time.sleep(0.06)


def _win32_send_unicode_text(text: str) -> None:
    if not text:
        return
    user32 = ctypes.windll.user32
    INPUT_KEYBOARD = 1
    KEYEVENTF_UNICODE = 0x0004
    KEYEVENTF_KEYUP = 0x0002

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wintypes.WORD),
            ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.c_size_t),
        ]

    class _INPUTunion(ctypes.Union):
        _fields_ = [("ki", KEYBDINPUT), ("_pad", ctypes.c_ubyte * 32)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("u", _INPUTunion)]

    for ch in text:
        code = ord(ch)
        if code == 10:
            _win32_press_vk(0x0D)
            continue
        down = INPUT(type=INPUT_KEYBOARD)
        down.u.ki = KEYBDINPUT(0, code, KEYEVENTF_UNICODE, 0, 0)
        up = INPUT(type=INPUT_KEYBOARD)
        up.u.ki = KEYBDINPUT(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, 0)
        arr = (INPUT * 2)(down, up)
        user32.SendInput(2, ctypes.byref(arr), ctypes.sizeof(INPUT))
        time.sleep(0.008)


def _win32_press_vk(vk_code: int) -> None:
    user32 = ctypes.windll.user32
    KEYEVENTF_KEYUP = 0x0002
    user32.keybd_event(vk_code, 0, 0, 0)
    time.sleep(0.02)
    user32.keybd_event(vk_code, 0, KEYEVENTF_KEYUP, 0)


class HandsController:
    """Контроллер безопасных действий «Руки» с обязательным подтверждением."""

    def __init__(self, base_dir: Path) -> None:
        self.base_dir = base_dir
        self.log_path = base_dir / "data" / "hands_log.json"
        self._lock = threading.Lock()
        self.enabled: bool = False  # Всегда ВЫКЛ при старте
        self._pending: Dict[str, Dict[str, Any]] = {}
        self._log: List[Dict[str, Any]] = self._load_log()

    def _load_log(self) -> List[Dict[str, Any]]:
        try:
            if self.log_path.exists():
                data = json.loads(self.log_path.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    return data[:MAX_LOG_ITEMS]
        except Exception:
            pass
        return []

    def _save_log_unlocked(self) -> None:
        try:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.log_path.with_suffix(".tmp")
            tmp.write_text(
                json.dumps(self._log[:MAX_LOG_ITEMS], ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            os.replace(tmp, self.log_path)
        except Exception:
            pass

    def _append_log_unlocked(
        self,
        action: str,
        summary: str,
        status: str,
        result: str = "",
        source: str = "ui",
    ) -> Dict[str, Any]:
        entry = {
            "id": uuid.uuid4().hex[:8],
            "ts": int(time.time()),
            "action": action,
            "summary": summary,
            "status": status,
            "result": result[:400],
            "source": source,
        }
        self._log.insert(0, entry)
        self._log = self._log[:MAX_LOG_ITEMS]
        self._save_log_unlocked()
        return entry

    def _prune_expired_unlocked(self) -> None:
        now = time.time()
        expired_ids = [
            aid for aid, item in self._pending.items() if now >= item.get("expires_at", 0)
        ]
        for aid in expired_ids:
            item = self._pending.pop(aid)
            self._append_log_unlocked(
                action=item["action"],
                summary=item["summary"],
                status="expired",
                result="Истекло время подтверждения (60 сек).",
                source=item.get("source", "ui"),
            )

    def get_allowed_summary(self) -> Dict[str, Any]:
        return {
            "gui_apps": sorted(set(k.replace(".exe", "") for k in ALLOWED_GUI_APPS.keys())),
            "cli_commands": {
                k: (v if v is not None else ["*"]) for k, v in ALLOWED_CLI_COMMANDS.items()
            },
            "keys": list(ALLOWED_KEYS.keys()),
        }

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            self._prune_expired_unlocked()
            now = time.time()
            pending_list = []
            for item in self._pending.values():
                copy_item = dict(item)
                copy_item["remaining_sec"] = max(0, int(item["expires_at"] - now))
                pending_list.append(copy_item)
            return {
                "enabled": self.enabled,
                "pending": pending_list,
                "log": list(self._log[:25]),
                "allowed": self.get_allowed_summary(),
            }

    def set_enabled(self, flag: bool) -> Dict[str, Any]:
        with self._lock:
            self.enabled = bool(flag)
            if not self.enabled and self._pending:
                for item in list(self._pending.values()):
                    self._append_log_unlocked(
                        action=item["action"],
                        summary=item["summary"],
                        status="cancelled",
                        result="Отменено при выключении тумблера «Руки».",
                        source=item.get("source", "ui"),
                    )
                self._pending.clear()
        return self.get_status()

    def clear_log(self) -> Dict[str, Any]:
        with self._lock:
            self._log = []
            self._save_log_unlocked()
        return self.get_status()

    def propose(
        self,
        action: str,
        params: Dict[str, Any],
        reason: str = "",
        source: str = "ui",
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        action_key = (action or "").strip().lower()
        with self._lock:
            self._prune_expired_unlocked()
            if not self.enabled:
                return False, "Контур «Руки» выключен. Включи тумблер [ РУКИ: ВКЛ ] в шапке.", None

            if action_key == "open_path":
                ok, summary, clean = validate_open_path(params or {})
            elif action_key == "run_command":
                ok, summary, clean = validate_run_command(params or {})
            elif action_key == "window_input":
                ok, summary, clean = validate_window_input(params or {})
            else:
                self._append_log_unlocked(
                    action=action_key or "unknown",
                    summary=f"Неизвестное действие: {action_key}",
                    status="blocked",
                    result="Разрешены только open_path, window_input, run_command.",
                    source=source,
                )
                return False, f"Неизвестный тип действия: {action_key}", None

            if not ok:
                self._append_log_unlocked(
                    action=action_key,
                    summary=str(params)[:120],
                    status="blocked",
                    result=summary,
                    source=source,
                )
                return False, summary, None

            action_id = uuid.uuid4().hex[:10]
            now = time.time()
            proposal = {
                "id": action_id,
                "action": action_key,
                "summary": summary,
                "reason": (reason or "").strip()[:200],
                "params": clean,
                "source": source,
                "created_at": int(now),
                "expires_at": now + PENDING_TTL_SEC,
                "remaining_sec": PENDING_TTL_SEC,
            }
            self._pending[action_id] = proposal
            return True, summary, dict(proposal)

    def cancel(self, action_id: str) -> Tuple[bool, str]:
        with self._lock:
            self._prune_expired_unlocked()
            item = self._pending.pop(action_id, None)
            if not item:
                return False, "Действие уже отменено или истекло."
            self._append_log_unlocked(
                action=item["action"],
                summary=item["summary"],
                status="cancelled",
                result="Отменено пользователем.",
                source=item.get("source", "ui"),
            )
            return True, "Действие отменено."

    def confirm_and_execute(self, action_id: str) -> Tuple[bool, str]:
        with self._lock:
            self._prune_expired_unlocked()
            if not self.enabled:
                return False, "Контур «Руки» выключен."
            item = self._pending.pop(action_id, None)
            if not item:
                return False, "Действие не найдено или истекло время подтверждения (60 сек)."

        action = item["action"]
        params = item["params"]
        try:
            if action == "open_path":
                res_msg = self._exec_open_path(params)
            elif action == "run_command":
                res_msg = self._exec_run_command(params)
            elif action == "window_input":
                res_msg = self._exec_window_input(params)
            else:
                raise RuntimeError("Неподдерживаемое действие")

            with self._lock:
                self._append_log_unlocked(
                    action=action,
                    summary=item["summary"],
                    status="executed",
                    result=res_msg,
                    source=item.get("source", "ui"),
                )
            return True, res_msg
        except Exception as exc:
            err_text = str(exc)
            with self._lock:
                self._append_log_unlocked(
                    action=action,
                    summary=item["summary"],
                    status="error",
                    result=err_text,
                    source=item.get("source", "ui"),
                )
            return False, err_text

    def _exec_open_path(self, params: Dict[str, Any]) -> str:
        target = params["path"]
        p = Path(target)
        if not p.exists():
            raise RuntimeError(f"Путь не найден на диске: {target}")
        if sys.platform == "win32":
            os.startfile(str(p))  # type: ignore[attr-defined]
            return f"Открыто в Windows: {target}"
        raise RuntimeError("Открытие путей поддерживается на Windows.")

    def _exec_run_command(self, params: Dict[str, Any]) -> str:
        argv = params["argv"]
        mode = params.get("mode", "cli")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if mode == "gui":
            subprocess.Popen(argv, shell=False)
            return f"Запущено приложение: {' '.join(argv)}"
        res = subprocess.run(
            argv,
            cwd=str(self.base_dir),
            shell=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            creationflags=creationflags,
        )
        out = (res.stdout or res.stderr or "").strip()
        if not out:
            out = f"Команда завершилась с кодом {res.returncode}."
        return out[:600]

    def _exec_window_input(self, params: Dict[str, Any]) -> str:
        if sys.platform != "win32":
            raise RuntimeError("Клик/ввод в окно поддерживается на Windows.")
        done_steps: List[str] = []
        win_title = params.get("window_title") or ""
        if win_title:
            found = _win32_focus_window(win_title)
            if not found:
                raise RuntimeError(f"Окно с заголовком «{win_title}» не найдено.")
            done_steps.append(f"фокус: {found[:45]}")

        if params.get("x") is not None and params.get("y") is not None:
            _win32_click(params["x"], params["y"], params.get("click_type", "left"))
            done_steps.append(f"клик ({params['x']},{params['y']})")

        if params.get("text"):
            _win32_send_unicode_text(params["text"])
            done_steps.append(f"введено {len(params['text'])} симв.")

        if params.get("key"):
            vk = ALLOWED_KEYS[params["key"]]
            _win32_press_vk(vk)
            done_steps.append(f"клавиша {params['key'].upper()}")

        return "Выполнено: " + ", ".join(done_steps)
