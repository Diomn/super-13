"""Безопасный контур «Руки» (управление ПК по Правилу 1 минуты) для «Сверх-13».

Принципы безопасности:
1. По умолчанию при запуске пульта «Руки» ВЫКЛЮЧЕНЫ (enabled = False).
2. Ни одно действие не выполняется напрямую — только 2 фазы: propose -> confirm (TTL 60 сек).
3. Жёсткий фильтр опасных команд, метасимволов оболочки и системных/исполняемых файлов.
4. Работает на Windows без сторонних pip-пакетов (ctypes Win32 API + subprocess shell=False).
"""

from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes as wintypes
import io
import struct
import zlib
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
    "media_play_pause": 0xB3,
    "media_next": 0xB0,
    "media_prev": 0xB1,
    "volume_up": 0xAF,
    "volume_down": 0xAE,
    "volume_mute": 0xAD,
}

ALLOWED_MEDIA_COMMANDS = {"play", "pause", "toggle", "next", "prev"}

DEFAULT_APPS_FALLBACK: Dict[str, str] = {
    "music": "Яндекс Музыка",
    "browser": "Google Chrome",
    "messenger": "Telegram",
    "vpn": "RedShield VPN",
}

CATEGORY_ALIASES: Dict[str, str] = {
    "музыка": "music",
    "музыку": "music",
    "плеер": "music",
    "music": "music",
    "браузер": "browser",
    "browser": "browser",
    "интернет": "browser",
    "мессенджер": "messenger",
    "messenger": "messenger",
    "чат": "messenger",
    "впн": "vpn",
    "vpn": "vpn",
}


def load_default_apps(base_dir: Optional[Path] = None) -> Dict[str, str]:
    result = dict(DEFAULT_APPS_FALLBACK)
    if base_dir is not None:
        cfg_file = base_dir / "config.json"
        if cfg_file.exists():
            try:
                data = json.loads(cfg_file.read_text(encoding="utf-8"))
                custom = data.get("default_apps")
                if isinstance(custom, dict):
                    for k, v in custom.items():
                        ks = str(k).strip().lower()
                        vs = str(v).strip()
                        if ks and vs:
                            result[ks] = vs
            except Exception:
                pass
    return result


# Популярные приложения по русским и английским названиям (белый список стандартных путей Windows)
POPULAR_APP_ALIASES: Dict[str, Dict[str, Any]] = {
    "telegram": {
        "label": "Telegram Desktop",
        "candidates": [
            r"%APPDATA%\Telegram Desktop\Telegram.exe",
            r"%LOCALAPPDATA%\Telegram Desktop\Telegram.exe",
            r"C:\Program Files\Telegram Desktop\Telegram.exe",
            r"D:\Telegram Desktop\Telegram.exe",
            r"G:\Telegram Desktop\Telegram.exe",
        ],
        "uri": "tg://",
    },
    "телеграм": {"alias": "telegram"},
    "телеграмм": {"alias": "telegram"},
    "тг": {"alias": "telegram"},
    "chrome": {
        "label": "Google Chrome",
        "candidates": [
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe",
        ],
    },
    "хром": {"alias": "chrome"},
    "гугл хром": {"alias": "chrome"},
    "браузер": {"alias": "chrome"},
    "edge": {
        "label": "Microsoft Edge",
        "candidates": [
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ],
    },
    "эдж": {"alias": "edge"},
    "блокнот": {"gui": "notepad.exe", "label": "Блокнот"},
    "калькулятор": {"gui": "calc.exe", "label": "Калькулятор"},
    "проводник": {"gui": "explorer.exe", "label": "Проводник"},
    "пейнт": {"gui": "mspaint.exe", "label": "Paint"},
    "vscode": {
        "label": "Visual Studio Code",
        "candidates": [
            r"%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe",
            r"C:\Program Files\Microsoft VS Code\Code.exe",
        ],
    },
    "код": {"alias": "vscode"},
}


def resolve_popular_app(raw_name: str) -> Optional[Tuple[str, str]]:
    """Ищет популярное приложение по русскому/английскому названию в стандартных путях Windows.

    Возвращает (display_label, executable_or_cmd) или None.
    """
    key = (raw_name or "").strip().strip('"').strip("'").lower()
    if key not in POPULAR_APP_ALIASES:
        return None
    entry = POPULAR_APP_ALIASES[key]
    if "alias" in entry:
        entry = POPULAR_APP_ALIASES[entry["alias"]]
    if "gui" in entry:
        return entry["label"], entry["gui"]

    candidates = entry.get("candidates", [])
    for tpl in candidates:
        expanded = os.path.expandvars(tpl)
        if os.path.exists(expanded):
            return entry["label"], expanded
    if entry.get("uri"):
        return entry["label"], str(entry["uri"])
    # Если это "браузер" и Chrome не найден — пробуем Edge
    if key == "браузер":
        return resolve_popular_app("edge")
    return None



# Словарь транслитерации/синонимов для поиска любых программ в меню «Пуск» и на Рабочем столе
APP_TOKEN_SYNONYMS: Dict[str, List[str]] = {
    "яндекс": ["yandex", "яндекс"],
    "yandex": ["yandex", "яндекс"],
    "музыка": ["music", "музыка"],
    "music": ["music", "музыка"],
    "редшилд": ["redshield", "red shield", "редшилд"],
    "redshield": ["redshield", "red shield"],
    "впн": ["vpn", "впн"],
    "vpn": ["vpn", "впн"],
    "дискорд": ["discord", "дискорд"],
    "стим": ["steam", "стим"],
    "спотифай": ["spotify", "спотифай"],
    "обс": ["obs", "obs studio"],
    "фотошоп": ["photoshop", "adobe photoshop"],
    "ворд": ["word", "winword"],
    "эксель": ["excel"],
    "амнезия": ["amnezia", "amneziawg"],
    "телеграм": ["telegram", "телеграм"],
    "телеграмм": ["telegram", "телеграм"],
}


def _normalize_app_tokens(text: str) -> List[str]:
    clean = re.sub(r"[^a-zA-Zа-яА-ЯёЁ0-9]+", " ", (text or "").lower()).strip()
    return [t for t in clean.split() if len(t) >= 2]


def find_installed_windows_app(query: str) -> Optional[Tuple[str, str]]:
    """Ищет любую установленную программу среди ярлыков меню «Пуск» и Рабочего стола (.lnk/.url/.appref-ms).

    Работает без сторонних пакетов. Возвращает (display_name, shortcut_path) или None.
    """
    q_tokens = _normalize_app_tokens(query)
    if not q_tokens:
        return None

    token_groups: List[List[str]] = []
    for tok in q_tokens:
        syns = APP_TOKEN_SYNONYMS.get(tok, [tok])
        token_groups.append(list(dict.fromkeys([tok, *syns])))

    search_roots: List[str] = []
    for env_key, sub in (
        ("APPDATA", ("Microsoft", "Windows", "Start Menu", "Programs")),
        ("PROGRAMDATA", ("Microsoft", "Windows", "Start Menu", "Programs")),
        ("USERPROFILE", ("Desktop",)),
        ("PUBLIC", ("Desktop",)),
    ):
        base = os.environ.get(env_key)
        if base:
            search_roots.append(os.path.join(base, *sub))

    best_score = 0
    best_match: Optional[Tuple[str, str]] = None
    allowed_shortcut_exts = {".lnk", ".url", ".appref-ms"}

    for root in search_roots:
        if not root or not os.path.isdir(root):
            continue
        for dirpath, _dirnames, filenames in os.walk(root):
            for fname in filenames:
                ext = os.path.splitext(fname)[1].lower()
                if ext not in allowed_shortcut_exts:
                    continue
                stem = os.path.splitext(fname)[0]
                stem_low = stem.lower()
                if any(bad in stem_low for bad in ("uninstall", "удалить", "deinstall", "readme", "help")):
                    continue

                matched_groups = 0
                for grp in token_groups:
                    if any(variant in stem_low for variant in grp):
                        matched_groups += 1

                if matched_groups == len(token_groups):
                    score = 100 + matched_groups * 20 - min(40, abs(len(stem_low) - len(query.strip())))
                    if ext == ".lnk":
                        score += 5
                    if score > best_score:
                        best_score = score
                        best_match = (stem, os.path.join(dirpath, fname))

    return best_match



_uwp_cache_ts: float = 0.0
_uwp_cache_items: List[Tuple[str, str]] = []
_uwp_cache_lock = threading.Lock()


def _load_uwp_start_apps() -> List[Tuple[str, str]]:
    """Читает список приложений меню «Пуск» и Microsoft Store (UWP) через Get-StartApps с кэшем на 5 мин."""
    global _uwp_cache_ts, _uwp_cache_items
    if sys.platform != "win32":
        return []
    now = time.time()
    with _uwp_cache_lock:
        if _uwp_cache_items and (now - _uwp_cache_ts) < 300.0:
            return list(_uwp_cache_items)
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        res = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="ignore",
            timeout=6,
            creationflags=creationflags,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return []
        raw = json.loads(res.stdout.strip())
        if isinstance(raw, dict):
            raw = [raw]
        items: List[Tuple[str, str]] = []
        for it in raw:
            if not isinstance(it, dict):
                continue
            name = str(it.get("Name") or "").strip()
            app_id = str(it.get("AppID") or "").strip()
            if name and app_id:
                items.append((name, app_id))
        with _uwp_cache_lock:
            _uwp_cache_items = items
            _uwp_cache_ts = time.time()
        return items
    except Exception:
        return []


def find_uwp_windows_app(query: str, apps_override: Optional[List[Tuple[str, str]]] = None) -> Optional[Tuple[str, str]]:
    """Ищет UWP / Microsoft Store приложение (например, Яндекс.Музыка) по имени и синонимам.

    Возвращает (display_name, 'uwp:<AppID>') или None.
    """
    q_tokens = _normalize_app_tokens(query)
    if not q_tokens:
        return None

    token_groups: List[List[str]] = []
    for tok in q_tokens:
        syns = APP_TOKEN_SYNONYMS.get(tok, [tok])
        token_groups.append(list(dict.fromkeys([tok, *syns])))

    apps = apps_override if apps_override is not None else _load_uwp_start_apps()
    best_score = 0
    best_match: Optional[Tuple[str, str]] = None

    for name, app_id in apps:
        name_low = name.lower()
        if any(bad in name_low for bad in ("uninstall", "удалить", "deinstall", "readme", "help")):
            continue
        matched_groups = 0
        for grp in token_groups:
            if any(variant in name_low for variant in grp):
                matched_groups += 1
        if matched_groups == len(token_groups):
            score = 100 + matched_groups * 20 - min(40, abs(len(name_low) - len(query.strip())))
            if "!" in app_id:
                score += 6  # Приоритет нативным UWP / Store AppID
            if score > best_score:
                best_score = score
                best_match = (name, f"uwp:{app_id}")

    return best_match


def _encode_png_rgb(width: int, height: int, rgb_bytes: bytes) -> bytes:
    """Чистый Python-кодировщик RGB -> PNG без сторонних библиотек."""
    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)

    stride = width * 3
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # Filter type 0 (None)
        start = y * stride
        raw.extend(rgb_bytes[start : start + stride])

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=1)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


def capture_screen_data_url(max_width: int = 1024) -> Optional[str]:
    """Захватывает скриншот всего экрана Windows через ctypes GDI32/User32 (0 МБ VRAM).

    Уменьшает ширину до max_width (HALFTONE StretchBlt) и возвращает data:image/...;base64,...
    """
    if sys.platform != "win32":
        return None

    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32

    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

    src_w = int(user32.GetSystemMetrics(0))
    src_h = int(user32.GetSystemMetrics(1))
    if src_w <= 0 or src_h <= 0:
        return None

    if src_w > max_width:
        dst_w = int(max_width)
        dst_h = max(1, int(round(src_h * (dst_w / float(src_w)))))
    else:
        dst_w, dst_h = src_w, src_h

    hdc_screen = user32.GetDC(0)
    if not hdc_screen:
        return None
    hdc_mem = gdi32.CreateCompatibleDC(hdc_screen)
    hbmp = gdi32.CreateCompatibleBitmap(hdc_screen, dst_w, dst_h)
    old_obj = gdi32.SelectObject(hdc_mem, hbmp)

    try:
        HALFTONE = 4
        SRCCOPY = 0x00CC0020
        gdi32.SetStretchBltMode(hdc_mem, HALFTONE)
        gdi32.StretchBlt(
            hdc_mem, 0, 0, dst_w, dst_h,
            hdc_screen, 0, 0, src_w, src_h,
            SRCCOPY,
        )

        class BITMAPINFOHEADER(ctypes.Structure):
            _fields_ = [
                ("biSize", wintypes.DWORD),
                ("biWidth", wintypes.LONG),
                ("biHeight", wintypes.LONG),
                ("biPlanes", wintypes.WORD),
                ("biBitCount", wintypes.WORD),
                ("biCompression", wintypes.DWORD),
                ("biSizeImage", wintypes.DWORD),
                ("biXPelsPerMeter", wintypes.LONG),
                ("biYPelsPerMeter", wintypes.LONG),
                ("biClrUsed", wintypes.DWORD),
                ("biClrImportant", wintypes.DWORD),
            ]

        bmi = BITMAPINFOHEADER()
        bmi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.biWidth = dst_w
        bmi.biHeight = -dst_h  # top-down DIB
        bmi.biPlanes = 1
        bmi.biBitCount = 24
        bmi.biCompression = 0  # BI_RGB

        row_stride = ((dst_w * 3 + 3) // 4) * 4
        buf = ctypes.create_string_buffer(row_stride * dst_h)
        lines = gdi32.GetDIBits(hdc_mem, hbmp, 0, dst_h, buf, ctypes.byref(bmi), 0)
        if lines == 0:
            return None

        raw_bgr = buf.raw
        # Преобразуем BGR (с выравниванием строк) в плотный RGB
        rgb_out = bytearray(dst_w * dst_h * 3)
        for y in range(dst_h):
            row = raw_bgr[y * row_stride : y * row_stride + dst_w * 3]
            dst_off = y * dst_w * 3
            rgb_out[dst_off : dst_off + dst_w * 3 : 3] = row[2::3]
            rgb_out[dst_off + 1 : dst_off + dst_w * 3 : 3] = row[1::3]
            rgb_out[dst_off + 2 : dst_off + dst_w * 3 : 3] = row[0::3]

        # Если Pillow доступен в окружении — жмём в лёгкий JPEG (быстрее для VLM), иначе чистый PNG
        try:
            from PIL import Image  # type: ignore

            img = Image.frombytes("RGB", (dst_w, dst_h), bytes(rgb_out))
            out_buf = io.BytesIO()
            img.save(out_buf, format="JPEG", quality=72, optimize=True)
            b64 = base64.b64encode(out_buf.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{b64}"
        except Exception:
            png_bytes = _encode_png_rgb(dst_w, dst_h, bytes(rgb_out))
            b64 = base64.b64encode(png_bytes).decode("ascii")
            return f"data:image/png;base64,{b64}"
    finally:
        gdi32.SelectObject(hdc_mem, old_obj)
        gdi32.DeleteObject(hbmp)
        gdi32.DeleteDC(hdc_mem)
        user32.ReleaseDC(0, hdc_screen)

HANDS_TAG_RE = re.compile(r"\[\s*\[\s*HANDS\s*:\s*(\{[\s\S]*?\})\s*\]\s*\]", re.IGNORECASE)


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

    if raw_path.lower().startswith(("http://", "https://")):
        return True, f"Открыть сайт: {raw_path}", {"path": raw_path, "is_known_app": True, "label": raw_path}

    resolved = resolve_popular_app(raw_path) or find_installed_windows_app(raw_path) or find_uwp_windows_app(raw_path)
    if resolved:
        label, exe_path = resolved
        return True, f"Открыть приложение: {label}", {"path": exe_path, "is_known_app": True, "label": label}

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

    # Если модель написала "start ..." (как в Windows cmd), аккуратно снимаем префикс "start"
    if tokens[0].lower() == "start" and len(tokens) >= 2:
        tokens = tokens[1:]
        raw_cmd = " ".join(tokens)

    cmd_name = tokens[0].lower()
    args = tokens[1:]

    # Разрешаем безопасное открытие веб-ссылок (например, https://music.yandex.ru)
    if len(tokens) == 1 and cmd_name.startswith(("http://", "https://")):
        return True, f"Открыть сайт: {tokens[0]}", {
            "command": raw_cmd,
            "mode": "gui",
            "argv": [tokens[0]],
        }

    resolved_app = (
        resolve_popular_app(raw_cmd)
        or resolve_popular_app(cmd_name)
        or find_installed_windows_app(raw_cmd)
        or find_uwp_windows_app(raw_cmd)
    )
    if resolved_app:
        label, exe_path = resolved_app
        return True, f"Запустить приложение: {label}", {
            "command": raw_cmd,
            "mode": "gui",
            "argv": [exe_path],
        }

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


def validate_media_control(params: Dict[str, Any], default_apps: Optional[Dict[str, str]] = None) -> Tuple[bool, str, Dict[str, Any]]:
    cmd = str(params.get("command") or "toggle").strip().lower()
    if cmd not in ALLOWED_MEDIA_COMMANDS:
        return False, f"Неизвестная медиа-команда «{cmd}» (допустимо: {', '.join(sorted(ALLOWED_MEDIA_COMMANDS))}).", {}
    app_name = str(params.get("app") or "").strip()[:120]
    if not app_name and default_apps:
        app_name = default_apps.get("music", "Яндекс Музыка")
    elif app_name.lower() in CATEGORY_ALIASES and default_apps:
        app_name = default_apps.get(CATEGORY_ALIASES[app_name.lower()], app_name)

    cmd_labels = {
        "play": "Воспроизвести",
        "pause": "Пауза",
        "toggle": "Play / Пауза",
        "next": "Следующий трек",
        "prev": "Предыдущий трек",
    }
    target_lbl = f" в «{app_name}»" if app_name else " (активный плеер)"
    return True, f"Медиа (SMTC): {cmd_labels[cmd]}{target_lbl}", {
        "app": app_name,
        "command": cmd,
    }


def validate_ui_click(params: Dict[str, Any], default_apps: Optional[Dict[str, str]] = None) -> Tuple[bool, str, Dict[str, Any]]:
    window_title = str(params.get("window_title") or "").strip()[:120]
    button_name = str(params.get("button_name") or "").strip()[:120]
    if not window_title:
        return False, "Не указано окно (window_title) для UI Automation.", {}
    if not button_name:
        return False, "Не указано название кнопки/элемента (button_name).", {}
    if SHELL_META_RE.search(window_title) or SHELL_META_RE.search(button_name):
        return False, "Запрещённые спецсимволы в параметрах UI-клика.", {}
    if window_title.lower() in CATEGORY_ALIASES and default_apps:
        window_title = default_apps.get(CATEGORY_ALIASES[window_title.lower()], window_title)
    return True, f"UI-клик: окно «{window_title}» → кнопка «{button_name}»", {
        "window_title": window_title,
        "button_name": button_name,
    }


def validate_telegram_send(params: Dict[str, Any]) -> Tuple[bool, str, Dict[str, Any]]:
    recipient = str(params.get("recipient") or params.get("to") or "").strip()[:120]
    text = str(params.get("text") or params.get("message") or "").strip()[:1000]
    if not recipient:
        return False, "Не указан получатель сообщения в Telegram (recipient).", {}
    if not text:
        return False, "Не указан текст сообщения для Telegram (text).", {}
    short_t = text if len(text) <= 60 else text[:57] + "..."
    return True, f"Telegram → {recipient}: «{short_t}»", {
        "recipient": recipient,
        "text": text,
    }


def _ps_escape_single(text: str) -> str:
    return (text or "").replace("'", "''")


def _win_smtc_media_control(app_query: str, command: str) -> str:
    """Адресное управление плеером через Windows SMTC (GlobalSystemMediaTransportControls) без pip-пакетов."""
    if sys.platform != "win32":
        raise RuntimeError("Windows SMTC поддерживается только на Windows.")

    q_tokens = _normalize_app_tokens(app_query)
    variants: List[str] = []
    for tok in q_tokens:
        variants.extend(APP_TOKEN_SYNONYMS.get(tok, [tok]))
    if app_query.strip():
        variants.append(app_query.strip().lower())
    variants = list(dict.fromkeys(v.lower() for v in variants if v))
    variants_ps = ",".join(f"'{_ps_escape_single(v)}'" for v in variants)

    ps_script = f"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
}})[0]
function Await-WinRT($WinRtTask, $ResultType) {{
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(4000) | Out-Null
    return $netTask.Result
}}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgr = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$sessions = $mgr.GetSessions()
$targets = @({variants_ps})
$chosen = $null
$names = @()
foreach ($s in $sessions) {{
    $aid = [string]$s.SourceAppUserModelId
    $names += $aid
    $low = $aid.ToLower()
    foreach ($t in $targets) {{
        if ($t -and $low.Contains($t)) {{
            $chosen = $s
            break
        }}
    }}
    if ($chosen) {{ break }}
}}
if (-not $chosen) {{
    if ($targets.Count -eq 0 -and $sessions.Count -gt 0) {{
        $chosen = $mgr.GetCurrentSession()
    }}
}}
if (-not $chosen) {{
    Write-Output ("NOT_FOUND|" + ($names -join ", "))
    exit 0
}}
$cmd = '{_ps_escape_single(command)}'
switch ($cmd) {{
    'play'   {{ Await-WinRT ($chosen.TryPlayAsync()) ([bool]) | Out-Null }}
    'pause'  {{ Await-WinRT ($chosen.TryPauseAsync()) ([bool]) | Out-Null }}
    'toggle' {{ Await-WinRT ($chosen.TryTogglePlayPauseAsync()) ([bool]) | Out-Null }}
    'next'   {{ Await-WinRT ($chosen.TrySkipNextAsync()) ([bool]) | Out-Null }}
    'prev'   {{ Await-WinRT ($chosen.TrySkipPreviousAsync()) ([bool]) | Out-Null }}
}}
Write-Output ("OK|" + [string]$chosen.SourceAppUserModelId)
"""
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    res = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="ignore",
        timeout=8,
        creationflags=creationflags,
    )
    out = (res.stdout or "").strip()
    if out.startswith("OK|"):
        app_id = out.split("|", 1)[1]
        return f"SMTC [{command.upper()}] отправлено адресно в «{app_id}»"
    if out.startswith("NOT_FOUND|"):
        active = out.split("|", 1)[1].strip()
        # Умный фолбэк для Electron-плееров (например, Яндекс Музыка), которые не регистрируются в SMTC до первого Play
        focused = None
        for cand in [app_query, *variants]:
            if cand and len(cand) >= 3:
                focused = _win32_focus_window(cand)
                if focused:
                    break
        if focused:
            if command in ("play", "pause", "toggle"):
                _win32_press_vk(0x20)  # Space — универсальный Play/Pause в сфокусированном плеере
                return f"SMTC спала → фокус на «{focused[:45]}» + Space ({command.upper()})"
            if command == "next":
                _win32_press_vk(0xB0)
                return f"SMTC спала → фокус на «{focused[:45]}» + NEXT"
            if command == "prev":
                _win32_press_vk(0xB1)
                return f"SMTC спала → фокус на «{focused[:45]}» + PREV"
        raise RuntimeError(
            f"Плеер «{app_query}» не найден ни в SMTC (активные: {active or 'нет'}), ни среди открытых окон. Сначала открой приложение."
        )
    err = (res.stderr or out or "ошибка PowerShell SMTC").strip()[:220]
    raise RuntimeError(f"Сбой Windows SMTC: {err}")


def _win_uia_click_button(window_title: str, button_name: str) -> str:
    """Находит реальную кнопку в окне через Windows UI Automation и нажимает её (без координат x, y)."""
    if sys.platform != "win32":
        raise RuntimeError("Windows UI Automation поддерживается только на Windows.")

    _win32_focus_window(window_title)
    w_esc = _ps_escape_single(window_title.lower())
    b_esc = _ps_escape_single(button_name.lower())

    ps_script = f"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
$targetWin = $null
for ($i = 0; $i -lt $wins.Count; $i++) {{
    $w = $wins.Item($i)
    $name = [string]$w.Current.Name
    if ($name -and $name.ToLower().Contains('{w_esc}')) {{
        $targetWin = $w
        break
    }}
}}
if (-not $targetWin) {{
    Write-Output "NO_WINDOW"
    exit 0
}}
$all = $targetWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$found = $null
for ($i = 0; $i -lt $all.Count; $i++) {{
    $el = $all.Item($i)
    $nm = [string]$el.Current.Name
    if ($nm -and $nm.ToLower().Contains('{b_esc}')) {{
        $ct = $el.Current.ControlType.ProgrammaticName
        if ($ct -match 'Button|MenuItem|ListItem|TabItem|Hyperlink|CheckBox') {{
            $found = $el
            break
        }}
        if (-not $found) {{ $found = $el }}
    }}
}}
if (-not $found) {{
    Write-Output ("NO_BUTTON|" + $targetWin.Current.Name)
    exit 0
}}
$pat = $null
if ($found.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) {{
    $pat.Invoke()
    Write-Output ("INVOKED|" + $found.Current.Name)
    exit 0
}}
$rect = $found.Current.BoundingRectangle
if ($rect.Width -gt 0 -and $rect.Height -gt 0) {{
    $cx = [int]($rect.Left + $rect.Width / 2)
    $cy = [int]($rect.Top + $rect.Height / 2)
    Write-Output ("CLICK|" + $cx + "|" + $cy + "|" + $found.Current.Name)
    exit 0
}}
Write-Output ("NO_RECT|" + $found.Current.Name)
"""
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    res = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="ignore",
        timeout=10,
        creationflags=creationflags,
    )
    out = (res.stdout or "").strip()
    if out.startswith("INVOKED|"):
        return f"UI Automation: нажата кнопка «{out.split('|', 1)[1]}»"
    if out.startswith("CLICK|"):
        parts = out.split("|", 3)
        cx, cy = int(parts[1]), int(parts[2])
        _win32_click(cx, cy, "left")
        return f"UI Automation: клик по «{parts[3]}» ({cx}, {cy})"
    if out == "NO_WINDOW":
        raise RuntimeError(f"Окно «{window_title}» не найдено для UI Automation.")
    if out.startswith("NO_BUTTON|"):
        raise RuntimeError(f"Кнопка «{button_name}» не найдена в окне «{out.split('|', 1)[1]}».")
    err = (res.stderr or out or "ошибка UI Automation").strip()[:220]
    raise RuntimeError(f"Сбой UI Automation: {err}")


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
    SW_SHOW = 5
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    else:
        user32.ShowWindow(hwnd, SW_SHOW)

    # Надёжная передача фокуса в Windows (обход ограничения SetForegroundWindow)
    fg_hwnd = user32.GetForegroundWindow()
    cur_tid = ctypes.windll.kernel32.GetCurrentThreadId()
    fg_tid = user32.GetWindowThreadProcessId(fg_hwnd, None) if fg_hwnd else 0
    attached = False
    if fg_tid and fg_tid != cur_tid:
        attached = bool(user32.AttachThreadInput(fg_tid, cur_tid, True))
    try:
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
        user32.SetFocus(hwnd)
    finally:
        if attached:
            user32.AttachThreadInput(fg_tid, cur_tid, False)
    time.sleep(0.16)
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

    def __init__(self, base_dir: Path, telegram_sender=None) -> None:
        self.base_dir = base_dir
        self._telegram_sender = telegram_sender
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

            def_apps = load_default_apps(self.base_dir)
            if action_key == "open_path":
                ok, summary, clean = validate_open_path(params or {})
            elif action_key == "run_command":
                raw_c = str((params or {}).get("command") or "").strip()
                if raw_c.lower() in CATEGORY_ALIASES:
                    params = dict(params or {})
                    params["command"] = def_apps.get(CATEGORY_ALIASES[raw_c.lower()], raw_c)
                ok, summary, clean = validate_run_command(params or {})
            elif action_key == "window_input":
                ok, summary, clean = validate_window_input(params or {})
            elif action_key == "media_control":
                ok, summary, clean = validate_media_control(params or {}, default_apps=def_apps)
            elif action_key == "ui_click":
                ok, summary, clean = validate_ui_click(params or {}, default_apps=def_apps)
            elif action_key == "telegram_send":
                ok, summary, clean = validate_telegram_send(params or {})
            else:
                self._append_log_unlocked(
                    action=action_key or "unknown",
                    summary=f"Неизвестное действие: {action_key}",
                    status="blocked",
                    result="Разрешены: open_path, run_command, window_input, media_control, ui_click, telegram_send.",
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
            elif action == "media_control":
                res_msg = _win_smtc_media_control(params.get("app", ""), params.get("command", "toggle"))
            elif action == "ui_click":
                res_msg = _win_uia_click_button(params.get("window_title", ""), params.get("button_name", ""))
            elif action == "telegram_send":
                if not self._telegram_sender:
                    raise RuntimeError("Мост Telegram (Контур Б) не подключён.")
                res_msg = self._telegram_sender(params.get("recipient", ""), params.get("text", ""))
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
        if params.get("is_known_app"):
            if sys.platform != "win32":
                raise RuntimeError("Запуск приложений поддерживается на Windows.")
            low_t = target.lower()
            detach_flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            if target.startswith("uwp:"):
                app_id = target[4:]
                subprocess.Popen(
                    ["explorer.exe", f"shell:AppsFolder\\{app_id}"],
                    shell=False,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    close_fds=True,
                    creationflags=detach_flags,
                )
                return f"Запущено UWP-приложение: {params.get('label', app_id)}"
            if "://" in target or low_t.endswith((".lnk", ".url", ".appref-ms")):
                os.startfile(target)  # type: ignore[attr-defined]
                return f"Запущено приложение: {params.get('label', target)}"
            subprocess.Popen(
                [target],
                shell=False,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                close_fds=True,
                creationflags=detach_flags,
            )
            return f"Запущено приложение: {params.get('label', target)}"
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
            detach_flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            first_arg = str(argv[0]) if argv else ""
            if first_arg.startswith("uwp:"):
                if sys.platform != "win32":
                    raise RuntimeError("Запуск приложений поддерживается на Windows.")
                app_id = first_arg[4:]
                subprocess.Popen(
                    ["explorer.exe", f"shell:AppsFolder\\{app_id}"],
                    shell=False,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    close_fds=True,
                    creationflags=detach_flags,
                )
                return f"Запущено UWP-приложение: {params.get('command', app_id)}"
            if first_arg and ("://" in first_arg or first_arg.lower().endswith((".lnk", ".url", ".appref-ms"))):
                if sys.platform != "win32":
                    raise RuntimeError("Запуск приложений поддерживается на Windows.")
                os.startfile(first_arg)  # type: ignore[attr-defined]
                return f"Запущено приложение: {Path(first_arg).stem if '://' not in first_arg else first_arg}"
            subprocess.Popen(
                argv,
                shell=False,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                close_fds=True,
                creationflags=detach_flags,
            )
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





