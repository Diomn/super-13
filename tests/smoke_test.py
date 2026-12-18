"""Сквозной автотест «Сверх-13» (Тринадцатая проверка 2.0, v1.17.1-STITCH-EXACT).

Запуск из корня проекта:
    python tests/smoke_test.py
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

HAS_RUNTIME_DEPS = (
    importlib.util.find_spec("fastapi") is not None
    and importlib.util.find_spec("httpx") is not None
)


def check_ast_and_static_contracts() -> None:
    py_files = ["server.py", "hands.py", "telegram_bridge.py", "auto_sync.py", "tests/smoke_test.py"]
    for rel in py_files:
        p = ROOT / rel
        assert p.exists(), f"Missing file: {rel}"
        ast.parse(p.read_text(encoding="utf-8"), filename=rel)

    srv_txt = (ROOT / "server.py").read_text(encoding="utf-8")
    assert 'APP_VERSION = "1.17.1-STITCH-EXACT"' in srv_txt
    assert "ZERO_SYNTH_IDLE_SEC = 2 * 60" in srv_txt
    assert "ZERO_RAM_WARN_LIMIT = 85" in srv_txt
    assert "get_shared_http_client" in srv_txt
    assert "from_telegram: bool = False" in srv_txt
    assert "not req.from_telegram" in srv_txt
    assert "unload_whisper_model()" in srv_txt
    assert "_is_llm_refusal" in srv_txt
    assert "need_unload = ram_now >= 82" in srv_txt

    tg_txt = (ROOT / "telegram_bridge.py").read_text(encoding="utf-8")
    assert "_flush_stale_updates" in tg_txt

    hands_txt = (ROOT / "hands.py").read_text(encoding="utf-8")
    assert "DETACHED_PROCESS" in hands_txt
    assert "SMTC спала" in hands_txt

    sync_txt = (ROOT / "auto_sync.py").read_text(encoding="utf-8")
    assert "SUPER13_BACKEND_SNAPSHOT.txt" in sync_txt
    assert "SUPER13_UI_SNAPSHOT.txt" in sync_txt
    assert (ROOT / "docs/DESIGN.md").exists(), "Missing docs/DESIGN.md"

    theme_txt = (ROOT / "static/theme.css").read_text(encoding="utf-8")
    assert 'data-theme="crysis"' in theme_txt and 'data-theme="cyberpunk"' in theme_txt and 'data-theme="newvegas"' in theme_txt

    js_txt = (ROOT / "static/app.js").read_text(encoding="utf-8")
    assert "applyUiTheme" in js_txt and "s13PhotoProgressFill" in js_txt
    assert "s13ModeDock" in js_txt
    assert "if (!document.hidden)" in js_txt
    assert "visibilitychange" in js_txt
    assert "shadowToggleBtn" in js_txt
    assert "shadow_mode: state.shadowMode" in js_txt

    html_txt = (ROOT / "static/index.html").read_text(encoding="utf-8")
    assert 'role-dock-wrap hidden' in html_txt

    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    assert "lm_studio" in cfg and "comfyui" in cfg
    print("[OK] 1. AST syntax + static contracts (server, telegram, app.js, index.html, config.json)")


def check_hands_security_and_features() -> None:
    import hands

    prop = hands.extract_hands_proposal('Открываю! [[HANDS: {"action": "run_command", "command": "Telegram"}] ]')
    assert prop and prop["action"] == "run_command" and prop["command"] == "Telegram"

    ok_bad1, _, _ = hands.validate_run_command({"command": "rm -rf /"})
    ok_bad2, _, _ = hands.validate_run_command({"command": "whoami && del C:\test.txt"})
    assert not ok_bad1 and not ok_bad2, "Dangerous commands must be blocked"

    ok_m, _, clean_m = hands.validate_window_input({"key": "media_play_pause"})
    assert ok_m and clean_m["key"] == "media_play_pause"
    ok_smtc, _, clean_smtc = hands.validate_media_control({"command": "play", "app": "музыка"}, {"music": "Яндекс Музыка"})
    assert ok_smtc and clean_smtc["app"] == "Яндекс Музыка"

    uwp = hands.find_uwp_windows_app("Яндекс Музыка", apps_override=[("Яндекс Музыка", "Yandex.Music_123!App")])
    assert uwp and uwp[1] == "uwp:Yandex.Music_123!App"
    print("[OK] 2. Hands security filter, parser, SMTC & UWP")


def check_runtime_modules() -> None:
    if not HAS_RUNTIME_DEPS:
        print("[SKIP] 3-5. Runtime FastAPI/httpx tests skipped (run inside .venv for full live HTTP checks)")
        return

    import server
    from telegram_bridge import TelegramBridge
    from fastapi.testclient import TestClient

    assert server.APP_VERSION == "1.17.1-STITCH-EXACT"
    assert server.ZERO_SYNTH_IDLE_SEC == 120
    assert server.ZERO_RAM_WARN_LIMIT == 85
    assert server.get_shared_http_client() is server.get_shared_http_client()
    assert server._is_llm_refusal("I'm sorry, I cannot fulfill this request.")
    assert not server._is_llm_refusal("cyberpunk neon city at night, 8k")

    with tempfile.TemporaryDirectory() as td:
        tb = TelegramBridge(Path(td))
        tb.update_config({"owner_user_id": "777888"})
        assert tb.is_owner(777888) and not tb.is_owner(123456)

        class _FakeResp:
            status_code = 200
            def json(self):
                return {"ok": True, "result": [{"update_id": 500, "message": {"text": "/photo old"}}]}

        class _FakeClient:
            async def post(self, *args, **kwargs):
                return _FakeResp()

        skipped = asyncio.run(tb._flush_stale_updates(_FakeClient()))
        assert skipped == 1 and tb._offset == 501

    client = TestClient(server.app)
    assert client.get("/api/config").json()["version"] == "1.17.1-STITCH-EXACT"
    assert "ram_high" in client.get("/api/system/memory").json()
    assert "sessions" in client.get("/api/history").json()
    assert client.get("/api/hands/status").json()["enabled"] is False
    assert "bot_configured" in client.get("/api/telegram/status").json()
    print("[OK] 3-5. Live Zero 2.5, TelegramBridge & FastAPI TestClient checks passed")


def main() -> None:
    check_ast_and_static_contracts()
    check_hands_security_and_features()
    check_runtime_modules()
    print("=== ALL SMOKE TESTS PASSED (Super-13 v1.17.1-STITCH-EXACT) ===")


if __name__ == "__main__":
    main()
