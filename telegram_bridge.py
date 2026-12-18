"""Изолированный модуль «Связной» (Telegram-пульт + Аккаунт) для «Сверх-13».

Контур А (Bot API — 0 новых pip-пакетов, работает поверх httpx):
  - Фоновый long-polling (getUpdates) с жёстким фильтром строго по owner_user_id.
  - Приём текста и голосовых (расшифровка через локальный Whisper CPU) -> ответ локальной Gemma.
  - Отправка готовых фото/видео из «Синта» прямо в телефон.

Контур Б (Client API — опциональный telethon, с учётом Telegram Premium):
  - Чтение последних непрочитанных сообщений.
  - Расшифровка входящих голосовых через Premium-метод messages.TranscribeAudioRequest.
  - Отправка сообщения контакту строго через двухфазное подтверждение «Рук» (telegram_send).

Безопасность:
  - Секреты хранятся исключительно в data/telegram_secret.json (строго в .gitignore).
  - Сессии Telethon хранятся в data/super13_tg.session (строго в .gitignore).
"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

import httpx

try:
    from telethon import TelegramClient  # type: ignore
    from telethon.tl.functions.messages import TranscribeAudioRequest  # type: ignore
    TELETHON_AVAILABLE = True
except Exception:
    TelegramClient = None  # type: ignore
    TranscribeAudioRequest = None  # type: ignore
    TELETHON_AVAILABLE = False


DEFAULT_SECRET_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "bot_token": "",
    "owner_user_id": "",
    "auto_send_media": True,
    "api_id": "",
    "api_hash": "",
    "phone": "",
}


def mask_secret(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "*" * len(s)
    return s[:4] + "..." + s[-4:]


class TelegramBridge:
    """Мост Telegram для «Сверх-13» (Bot API + опциональный Client API)."""

    def __init__(
        self,
        base_dir: Path,
        chat_handler: Optional[Callable[[str], Awaitable[str]]] = None,
        stt_handler: Optional[Callable[[str], str]] = None,
        photo_handler: Optional[Callable[[str], Awaitable[Optional[Path]]]] = None,
        sleep_handler: Optional[Callable[[], Awaitable[str]]] = None,
        status_handler: Optional[Callable[[], Awaitable[str]]] = None,
    ) -> None:
        self.base_dir = base_dir
        self.secret_path = base_dir / "data" / "telegram_secret.json"
        self.session_path = base_dir / "data" / "super13_tg"
        self._lock = threading.Lock()
        self._cfg: Dict[str, Any] = self._load_config()

        self._chat_handler = chat_handler
        self._stt_handler = stt_handler
        self._photo_handler = photo_handler
        self._sleep_handler = sleep_handler
        self._status_handler = status_handler

        self._stop_event = threading.Event()
        self._poll_thread: Optional[threading.Thread] = None
        self._offset: int = 0
        self._bot_username: str = ""
        self._bot_connected: bool = False
        self._last_error: str = ""
        self._last_event_ts: int = 0
        self._recent_events: List[Dict[str, Any]] = []

    def _load_config(self) -> Dict[str, Any]:
        cfg = dict(DEFAULT_SECRET_CONFIG)
        if self.secret_path.exists():
            try:
                raw = json.loads(self.secret_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    cfg.update(raw)
            except Exception:
                pass
        if not cfg.get("bot_token") and os.environ.get("SUPER13_TG_BOT_TOKEN"):
            cfg["bot_token"] = os.environ["SUPER13_TG_BOT_TOKEN"].strip()
        if not cfg.get("owner_user_id") and os.environ.get("SUPER13_TG_OWNER_ID"):
            cfg["owner_user_id"] = os.environ["SUPER13_TG_OWNER_ID"].strip()
        return cfg

    def _save_config_unlocked(self) -> None:
        self.secret_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.secret_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.secret_path)

    def _log_event(self, kind: str, detail: str) -> None:
        with self._lock:
            self._last_event_ts = int(time.time())
            self._recent_events.insert(0, {
                "ts": self._last_event_ts,
                "kind": kind,
                "detail": detail[:180],
            })
            self._recent_events = self._recent_events[:20]

    @property
    def enabled(self) -> bool:
        with self._lock:
            return bool(self._cfg.get("enabled", False))

    @property
    def auto_send_media(self) -> bool:
        with self._lock:
            return bool(self._cfg.get("enabled") and self._cfg.get("auto_send_media", True))

    def _get_owner_id_int(self) -> Optional[int]:
        raw = str(self._cfg.get("owner_user_id") or "").strip()
        if not raw:
            return None
        try:
            return int(raw)
        except ValueError:
            return None

    def is_owner(self, user_id: Any) -> bool:
        owner = self._get_owner_id_int()
        if owner is None:
            return False
        try:
            return int(user_id) == owner
        except (TypeError, ValueError):
            return False

    def get_public_status(self) -> Dict[str, Any]:
        with self._lock:
            token = str(self._cfg.get("bot_token") or "").strip()
            owner_id = str(self._cfg.get("owner_user_id") or "").strip()
            api_id = str(self._cfg.get("api_id") or "").strip()
            api_hash = str(self._cfg.get("api_hash") or "").strip()
            phone = str(self._cfg.get("phone") or "").strip()
            return {
                "enabled": bool(self._cfg.get("enabled", False)),
                "bot_configured": bool(token and owner_id),
                "bot_token_masked": mask_secret(token),
                "owner_user_id": owner_id,
                "auto_send_media": bool(self._cfg.get("auto_send_media", True)),
                "bot_connected": self._bot_connected,
                "bot_username": self._bot_username,
                "client_available": TELETHON_AVAILABLE,
                "client_configured": bool(api_id and api_hash),
                "api_id": api_id,
                "api_hash_masked": mask_secret(api_hash),
                "phone": phone,
                "last_error": self._last_error,
                "last_event_ts": self._last_event_ts,
                "recent_events": list(self._recent_events[:8]),
            }

    def update_config(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        with self._lock:
            for key in ("bot_token", "owner_user_id", "api_id", "api_hash", "phone"):
                if key in updates and updates[key] is not None:
                    val = str(updates[key]).strip()
                    if key in ("bot_token", "api_hash") and ("..." in val or set(val) == {"*"}):
                        continue
                    self._cfg[key] = val
            if "auto_send_media" in updates and updates["auto_send_media"] is not None:
                self._cfg["auto_send_media"] = bool(updates["auto_send_media"])
            self._save_config_unlocked()
        if self.enabled:
            self.restart_polling()
        return self.get_public_status()

    def set_enabled(self, flag: bool) -> Dict[str, Any]:
        with self._lock:
            self._cfg["enabled"] = bool(flag)
            self._last_error = ""
            self._save_config_unlocked()
        if flag:
            self.start_polling()
        else:
            self.stop_polling()
        return self.get_public_status()

    # === Контур А: Bot API (httpx) ===
    def _bot_api_url(self, method: str) -> str:
        token = str(self._cfg.get("bot_token") or "").strip()
        return f"https://api.telegram.org/bot{token}/{method}"

    async def test_bot_connection(self) -> Tuple[bool, str]:
        token = str(self._cfg.get("bot_token") or "").strip()
        owner_id = self._get_owner_id_int()
        if not token:
            return False, "Не указан токен бота (@BotFather)."
        if owner_id is None:
            return False, "Не указан числовой owner_user_id."
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(self._bot_api_url("getMe"))
                data = r.json()
                if not data.get("ok"):
                    err = data.get("description", "Неверный токен бота")
                    self._last_error = err
                    return False, f"Ошибка Bot API: {err}"
                uname = data.get("result", {}).get("username", "")
                self._bot_username = uname
                self._bot_connected = True
                self._last_error = ""
                await self.register_bot_commands(client)
                await client.post(
                    self._bot_api_url("sendMessage"),
                    json={
                        "chat_id": owner_id,
                        "text": "✈ Сверх-13 («Связной») на связи! Канал с ПК проверен.",
                    },
                )
            self._log_event("test", f"Связь с @{uname} подтверждена")
            return True, f"Бот @{uname} на связи, тестовое сообщение отправлено!"
        except Exception as exc:
            self._bot_connected = False
            self._last_error = str(exc)
            return False, f"Сбой сети: {exc}"

    async def register_bot_commands(self, client: Optional[httpx.AsyncClient] = None) -> None:
        """Регистрирует подсказки команд при вводе «/» в Telegram."""
        commands = [
            {"command": "photo", "description": "Нарисовать картинку: /photo описание"},
            {"command": "status", "description": "Статус ПК, модели LLM и памяти RAM"},
            {"command": "sleep", "description": "Усыпить LLM, ComfyUI и Whisper (Зеро 2.0)"},
            {"command": "help", "description": "Список команд Сверх-13"},
        ]
        try:
            if client is not None:
                await client.post(self._bot_api_url("setMyCommands"), json={"commands": commands}, timeout=10.0)
            else:
                async with httpx.AsyncClient(timeout=10.0) as c:
                    await c.post(self._bot_api_url("setMyCommands"), json={"commands": commands})
        except Exception:
            pass

    async def send_text_and_get_id(self, text: str) -> Optional[int]:
        token = str(self._cfg.get("bot_token") or "").strip()
        owner_id = self._get_owner_id_int()
        if not token or owner_id is None or not text:
            return None
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                r = await client.post(
                    self._bot_api_url("sendMessage"),
                    json={"chat_id": owner_id, "text": text[:3900]},
                )
                data = r.json()
                if data.get("ok"):
                    return data.get("result", {}).get("message_id")
        except Exception:
            pass
        return None

    async def edit_owner_message(self, message_id: Optional[int], text: str) -> None:
        token = str(self._cfg.get("bot_token") or "").strip()
        owner_id = self._get_owner_id_int()
        if not token or owner_id is None or not message_id or not text:
            return
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                await client.post(
                    self._bot_api_url("editMessageText"),
                    json={"chat_id": owner_id, "message_id": int(message_id), "text": text[:3900]},
                )
        except Exception:
            pass

    async def send_text_to_owner(self, text: str) -> bool:
        token = str(self._cfg.get("bot_token") or "").strip()
        owner_id = self._get_owner_id_int()
        if not token or owner_id is None or not text:
            return False
        chunks = [text[i : i + 3900] for i in range(0, len(text), 3900)]
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                for ch in chunks:
                    await client.post(
                        self._bot_api_url("sendMessage"),
                        json={"chat_id": owner_id, "text": ch},
                    )
            return True
        except Exception:
            return False

    async def send_photo_to_owner(self, photo_path: Path, caption: str = "") -> bool:
        token = str(self._cfg.get("bot_token") or "").strip()
        owner_id = self._get_owner_id_int()
        if not token or owner_id is None or not photo_path.exists():
            return False
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                with open(photo_path, "rb") as f:
                    files = {"photo": (photo_path.name, f, "image/png")}
                    data = {"chat_id": str(owner_id), "caption": (caption or "")[:950]}
                    r = await client.post(self._bot_api_url("sendPhoto"), data=data, files=files)
                    ok = r.status_code == 200 and r.json().get("ok")
                    if ok:
                        self._log_event("media", f"Фото отправлено в Telegram: {photo_path.name}")
                    return bool(ok)
        except Exception as exc:
            self._last_error = f"sendPhoto: {exc}"
            return False

    async def send_video_to_owner(self, video_path: Path, caption: str = "") -> bool:
        token = str(self._cfg.get("bot_token") or "").strip()
        owner_id = self._get_owner_id_int()
        if not token or owner_id is None or not video_path.exists():
            return False
        try:
            method = "sendVideo" if video_path.suffix.lower() in (".mp4", ".mov", ".webm") else "sendDocument"
            field = "video" if method == "sendVideo" else "document"
            async with httpx.AsyncClient(timeout=60.0) as client:
                with open(video_path, "rb") as f:
                    files = {field: (video_path.name, f)}
                    data = {"chat_id": str(owner_id), "caption": (caption or "")[:950]}
                    r = await client.post(self._bot_api_url(method), data=data, files=files)
                    ok = r.status_code == 200 and r.json().get("ok")
                    if ok:
                        self._log_event("media", f"Видео отправлено в Telegram: {video_path.name}")
                    return bool(ok)
        except Exception as exc:
            self._last_error = f"sendVideo: {exc}"
            return False

    def start_polling(self) -> None:
        if self._poll_thread and self._poll_thread.is_alive():
            return
        token = str(self._cfg.get("bot_token") or "").strip()
        if not token or self._get_owner_id_int() is None:
            self._last_error = "Укажи токен бота и owner_user_id в настройках."
            return
        self._stop_event.clear()
        self._poll_thread = threading.Thread(target=self._poll_thread_entry, daemon=True)
        self._poll_thread.start()

    def stop_polling(self) -> None:
        self._stop_event.set()
        self._bot_connected = False

    def restart_polling(self) -> None:
        self.stop_polling()
        time.sleep(0.2)
        self.start_polling()

    def _poll_thread_entry(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            loop.run_until_complete(self._poll_loop())
        finally:
            loop.close()

    async def _flush_stale_updates(self, client: httpx.AsyncClient) -> int:
        """Сбрасывает старые накопившиеся апдейты при старте, чтобы бот не рендерил вчерашние команды."""
        skipped = 0
        try:
            r = await client.post(
                self._bot_api_url("getUpdates"),
                json={"offset": -1, "timeout": 0, "allowed_updates": ["message"]},
                timeout=10.0,
            )
            if r.status_code == 200:
                payload = r.json()
                if payload.get("ok"):
                    items = payload.get("result") or []
                    for upd in items:
                        uid = int(upd.get("update_id", 0))
                        if uid + 1 > self._offset:
                            self._offset = uid + 1
                            skipped += 1
                    if skipped:
                        self._log_event("system", f"Пропущена старая очередь команд при старте (offset={self._offset})")
        except Exception:
            pass
        return skipped

    async def _poll_loop(self) -> None:
        self._log_event("system", "Запуск фонового канала Bot API...")
        async with httpx.AsyncClient(timeout=35.0) as client:
            try:
                r_me = await client.get(self._bot_api_url("getMe"), timeout=10.0)
                j_me = r_me.json()
                if j_me.get("ok"):
                    self._bot_username = j_me.get("result", {}).get("username", "")
                    self._bot_connected = True
                    self._last_error = ""
                    await self.register_bot_commands(client)
                else:
                    self._last_error = j_me.get("description", "Ошибка getMe")
                    self._bot_connected = False
                    return
            except Exception as exc:
                self._last_error = f"getMe: {exc}"
                self._bot_connected = False
                return

            # Пропускаем старую накопившуюся очередь команд при старте ПК
            await self._flush_stale_updates(client)

            while not self._stop_event.is_set() and self.enabled:
                try:
                    r = await client.post(
                        self._bot_api_url("getUpdates"),
                        json={"offset": self._offset, "timeout": 20, "allowed_updates": ["message"]},
                        timeout=30.0,
                    )
                    if r.status_code != 200:
                        self._last_error = f"getUpdates HTTP {r.status_code}: {r.text[:100]}"
                        await asyncio.sleep(3.0)
                        continue
                    payload = r.json()
                    if not payload.get("ok"):
                        self._last_error = str(payload.get("description", "getUpdates error"))[:120]
                        await asyncio.sleep(3.0)
                        continue
                    self._bot_connected = True
                    self._last_error = ""
                    for upd in payload.get("result", []):
                        self._offset = max(self._offset, int(upd.get("update_id", 0)) + 1)
                        msg = upd.get("message")
                        if msg:
                            await self._handle_bot_message(client, msg)
                except Exception as exc:
                    self._last_error = str(exc)[:140]
                    await asyncio.sleep(4.0)

    async def _handle_bot_message(self, client: httpx.AsyncClient, msg: Dict[str, Any]) -> None:
        sender = msg.get("from") or {}
        uid = sender.get("id")
        chat_id = (msg.get("chat") or {}).get("id")
        if not self.is_owner(uid):
            self._log_event("blocked", f"Игнор чужого ID: {uid}")
            return

        text = (msg.get("text") or "").strip()

        voice_obj = msg.get("voice") or msg.get("audio")
        if not text and voice_obj and self._stt_handler:
            file_id = voice_obj.get("file_id")
            if file_id:
                await client.post(
                    self._bot_api_url("sendChatAction"),
                    json={"chat_id": chat_id, "action": "typing"},
                )
                tmp_path = None
                try:
                    rf = await client.get(self._bot_api_url("getFile"), params={"file_id": file_id})
                    fpath = rf.json().get("result", {}).get("file_path")
                    if fpath:
                        token = str(self._cfg.get("bot_token") or "").strip()
                        dl_url = f"https://api.telegram.org/file/bot{token}/{fpath}"
                        audio_resp = await client.get(dl_url, timeout=30.0)
                        suffix = Path(fpath).suffix or ".ogg"
                        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                            tmp.write(audio_resp.content)
                            tmp_path = tmp.name
                        text = await asyncio.to_thread(self._stt_handler, tmp_path)
                        if text:
                            self._log_event("voice", f"Голосовое: {text[:80]}")
                except Exception as exc:
                    await self.send_text_to_owner(f"⚠ Не удалось расшифровать голосовое: {exc}")
                    return
                finally:
                    if tmp_path and os.path.exists(tmp_path):
                        try:
                            os.remove(tmp_path)
                        except OSError:
                            pass

        if not text:
            return

        low = text.lower()
        if low in ("/start", "/help"):
            await self.send_text_to_owner(
                "✈ Сверх-13 на связи!\n\n"
                "Доступные команды:\n"
                "• /photo <описание> — нарисовать картинку в «Синте» (~30–45 сек) и прислать сюда\n"
                "• /status — проверить статус ПК, модели и RAM\n"
                "• /sleep — усыпить LLM, ComfyUI и Whisper на ПК (Зеро 2.0)\n"
                "• Любой текст или голосовое — быстрый ответ локальной Gemma."
            )
            return

        if low == "/status" and self._status_handler:
            st_txt = await self._status_handler()
            await self.send_text_to_owner(st_txt)
            return

        if low == "/sleep" and self._sleep_handler:
            await self.send_text_to_owner("⏳ Усыпляю модули на ПК (Зеро 2.0)...")
            res = await self._sleep_handler()
            await self.send_text_to_owner(f"💤 {res}")
            return

        if low == "/photo" or low.startswith("/photo "):
            prompt = text[6:].strip()
            if not prompt:
                await self.send_text_to_owner(
                    "🎨 Укажи описание после команды, например:\n/photo Тимур на яхте в стиле Мадагаскара"
                )
                return
            if not self._photo_handler:
                await self.send_text_to_owner("⚠ Модуль «Синт» не подключён.")
                return
            t0 = time.monotonic()
            status_msg_id = await self.send_text_and_get_id(
                f"🎨 Принял в работу: «{prompt[:140]}»\n"
                "⏳ Запускаю «Синт» на ПК (выгрузка LLM + ComfyUI), обычно ~30–45 сек..."
            )
            await client.post(
                self._bot_api_url("sendChatAction"),
                json={"chat_id": chat_id, "action": "upload_photo"},
            )
            out_path = await self._photo_handler(prompt)
            elapsed = max(1, int(round(time.monotonic() - t0)))
            if out_path and out_path.exists():
                await self.edit_owner_message(
                    status_msg_id,
                    f"✅ Готово за {elapsed} сек! Отправляю картинку...",
                )
                await self.send_photo_to_owner(out_path, caption=f"🎨 {prompt[:180]} ({elapsed} сек)")
            else:
                await self.edit_owner_message(
                    status_msg_id,
                    f"⚠ Не удалось сгенерировать фото ({elapsed} сек). Проверь ComfyUI на ПК.",
                )
            return

        if self._chat_handler:
            self._log_event("chat", f"Запрос с телефона: {text[:80]}")
            await client.post(
                self._bot_api_url("sendChatAction"),
                json={"chat_id": chat_id, "action": "typing"},
            )
            try:
                reply = await self._chat_handler(text)
                await self.send_text_to_owner(reply or "Борт на связи, но ответ пуст.")
            except Exception as exc:
                await self.send_text_to_owner(f"⚠ Ошибка локального ядра: {exc}")

    # === Контур Б: Client API (опциональный Telethon + Telegram Premium transcribeAudio) ===
    async def _open_telethon_client(self):
        if not TELETHON_AVAILABLE or TelegramClient is None:
            raise RuntimeError("Пакет telethon не установлен. Установи в .venv: pip install telethon")
        api_id_raw = str(self._cfg.get("api_id") or "").strip()
        api_hash = str(self._cfg.get("api_hash") or "").strip()
        if not api_id_raw or not api_hash:
            raise RuntimeError("Укажи api_id и api_hash (с my.telegram.org) в ⚙ Настройки → 04 // Telegram.")
        client = TelegramClient(str(self.session_path), int(api_id_raw), api_hash)
        await client.connect()
        if not await client.is_user_authorized():
            await client.disconnect()
            raise RuntimeError("Сессия Telethon не авторизована. Пройди разовый вход по коду из Telegram.")
        return client

    async def get_unread_messages(self, limit: int = 5, transcribe_voice: bool = True) -> List[Dict[str, Any]]:
        """Читает последние непрочитанные сообщения из аккаунта (Контур Б).

        При наличии Telegram Premium расшифровывает входящие голосовые через TranscribeAudioRequest.
        """
        client = await self._open_telethon_client()
        results: List[Dict[str, Any]] = []
        try:
            async for dialog in client.iter_dialogs(limit=25):
                if dialog.unread_count <= 0:
                    continue
                msg = dialog.message
                if not msg:
                    continue
                text = (msg.message or "").strip()
                is_voice = bool(getattr(msg, "voice", None))
                if is_voice and not text and transcribe_voice and TranscribeAudioRequest is not None:
                    try:
                        tr = await client(TranscribeAudioRequest(peer=dialog.input_entity, msg_id=msg.id))
                        text = f"[Голосовое Premium]: {getattr(tr, 'text', '').strip()}"
                    except Exception:
                        text = "[Голосовое сообщение]"
                results.append({
                    "chat": dialog.name or "Без имени",
                    "unread_count": int(dialog.unread_count),
                    "text": text or "[Медиа]",
                    "is_voice": is_voice,
                })
                if len(results) >= limit:
                    break
        finally:
            await client.disconnect()
        return results

    async def send_message_to_contact(self, recipient: str, text: str) -> str:
        """Отправляет сообщение контакту от имени аккаунта (вызывается СТРОГО после подтверждения «Рук»)."""
        target = (recipient or "").strip()
        body = (text or "").strip()
        if not target or not body:
            raise RuntimeError("Нужно указать получателя (recipient) и текст сообщения.")
        client = await self._open_telethon_client()
        try:
            entity = None
            if target.startswith("@") or target.startswith("+"):
                entity = await client.get_entity(target)
            else:
                low = target.lower()
                async for dialog in client.iter_dialogs(limit=60):
                    if low in (dialog.name or "").lower():
                        entity = dialog.entity
                        break
            if entity is None:
                raise RuntimeError(f"Контакт «{target}» не найден среди недавних диалогов Telegram.")
            await client.send_message(entity, body)
            self._log_event("client_send", f"Отправлено «{target}»: {body[:60]}")
            return f"Сообщение отправлено в Telegram контакту «{target}»."
        finally:
            await client.disconnect()
