const DEFAULT_TTS_VOICE = "silero:kseniya";
const DEFAULT_TTS_PRESET = "original";
const DEFAULT_STT_VOCAB =
  "Сверх-13, Борт, Кварц, Тень, LM Studio, батник, промпт, ComfyUI, Silero, Whisper, VRAM, RX 7900 XT";

const SpeechRecognitionAPI =
  window.SpeechRecognition || window.webkitSpeechRecognition || null;

if (!localStorage.getItem("super13_voice_default_v158")) {
  localStorage.setItem("super13_tts_voice", DEFAULT_TTS_VOICE);
  localStorage.setItem("super13_voice_default_v158", "1");
}
if (!localStorage.getItem("super13_preset_default_v159")) {
  localStorage.setItem("super13_tts_preset", DEFAULT_TTS_PRESET);
  localStorage.setItem("super13_preset_default_v159", "1");
}

const MIXER_PRESETS = {
  original: { label: "Оригинал", rate: 0.98, detune: 0, clarity: 0, metal: 0 },
  nanosuit: { label: "Нанокостюм", rate: 0.98, detune: -95, clarity: 4.5, metal: 65 },
  soft:     { label: "Мягкий борт", rate: 0.96, detune: -30, clarity: -2.6, metal: 0 },
  jarvis:   { label: "Джарвис", rate: 1.02, detune: -55, clarity: 3.2, metal: 25 },
  alice:    { label: "Алиса", rate: 1.05, detune: 35, clarity: 2.0, metal: 0 },
};

function loadMixerState() {
  try {
    const raw = localStorage.getItem("super13_audio_mixer");
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        rate: Number.isFinite(parsed.rate) ? parsed.rate : MIXER_PRESETS.original.rate,
        detune: Number.isFinite(parsed.detune) ? parsed.detune : MIXER_PRESETS.original.detune,
        clarity: Number.isFinite(parsed.clarity) ? parsed.clarity : MIXER_PRESETS.original.clarity,
        metal: Number.isFinite(parsed.metal) ? parsed.metal : MIXER_PRESETS.original.metal,
      };
    }
  } catch {}
  return { ...MIXER_PRESETS.original };
}

if (!localStorage.getItem("super13_stt_default_v165")) {
  localStorage.setItem("super13_stt_mode", "local");
  localStorage.setItem("super13_stt_default_v165", "1");
}

function getInitialSttMode() {
  const saved = localStorage.getItem("super13_stt_mode");
  if (saved === "google" && SpeechRecognitionAPI) return "google";
  return "local";
}

const state = {
  config: null,
  activeRole: "bort",
  sessionId: null,
  inspectImageDataUrl: null,
  isStreaming: false,
  chatAbortController: null,
  isRecording: false,
  isTranscribing: false,
  cancelRecording: false,
  mediaRecorder: null,
  mediaStream: null,
  audioChunks: [],
  audioCtx: null,
  analyser: null,
  waveRafId: null,
  recStartTs: 0,
  timerInterval: null,

  // Локальная диктовка в поля промпта (Фото / Видео)
  promptRecActive: false,
  promptRecTargetId: null,
  promptRecBtnId: null,
  promptRecRecorder: null,
  promptRecStream: null,
  promptRecChunks: [],
  promptRecTimer: null,
  promptRecStartTs: 0,

  // STT («Уши»)
  sttMode: getInitialSttMode(),
  sttAutoFallback: localStorage.getItem("super13_stt_fallback") !== "0",
  sttVocab: localStorage.getItem("super13_stt_vocab") || DEFAULT_STT_VOCAB,
  sttModelName: "large-v3-turbo",
  speechRec: null,
  speechFinalText: "",
  speechInterimText: "",
  speechError: null,
  speechEndedPromise: null,
  speechEndedResolve: null,

  // TTS («Голос» + микшер)
  ttsEnabled: localStorage.getItem("super13_tts_enabled") !== "0",
  ttsVoice: localStorage.getItem("super13_tts_voice") || DEFAULT_TTS_VOICE,
  ttsPreset: localStorage.getItem("super13_tts_preset") || DEFAULT_TTS_PRESET,
  mixer: loadMixerState(),
  ttsGen: 0,
  ttsQueue: [],
  ttsPlaying: false,
  ttsAudio: null,
  ttsAudioUrl: null,
  ttsAudioCtx: null,
  ttsSourceNode: null,
  ttsControllers: [],

  settingsTab: "interface",
  uiTheme: localStorage.getItem("super13_ui_theme") || "crysis",
  hexBgEnabled: localStorage.getItem("super13_hex_bg") !== "0",
  coreAnimEnabled: localStorage.getItem("super13_core_anim") !== "0",
  shadowDefault: localStorage.getItem("super13_shadow_default") === "1",

  // Режим «Свободные руки» (Wake Word + Barge-in, 0 МБ VRAM)
  handsFreeEnabled: localStorage.getItem("super13_hands_free") === "1",
  handsFreeRec: null,
  handsFreeRestartTimer: null,
  handsFreeLastTriggerTs: 0,
  handsFreeLastPhrase: "",

  // Модуль «Связной» (Telegram)
  telegramEnabled: false,

  // Единый Борт: тумблер режима «Тень» (без цензуры + анти-фильтр Синта)
  shadowMode: localStorage.getItem("super13_shadow_mode") === "1",

  // Контур «Руки» (безопасные действия на ПК)
  handsEnabled: false,
  handsPending: [],
  handsLog: [],
  handsAllowed: null,
};

const el = (id) => document.getElementById(id);

function setComposerHint(text) {
  const hint = document.querySelector(".composer-hint");
  if (hint) hint.textContent = text;
}

function defaultIdleHint() {
  const earsLabel = state.sttMode === "google" ? "СЛУХ: ОНЛАЙН (GOOGLE)" : "СЛУХ: ЛОКАЛЬНЫЙ (WHISPER)";
  return `${earsLabel} • ENTER — ОТПРАВИТЬ`;
}

function injectUiStyles() {
  if (el("super13-ui-styles")) return;
  const style = document.createElement("style");
  style.id = "super13-ui-styles";
  style.textContent = `
    :root {
      --s13-zoom: 1.35;
    }
    html {
      zoom: var(--s13-zoom);
    }
    body, .app-shell {
      height: calc(100vh / var(--s13-zoom)) !important;
      width: calc(100vw / var(--s13-zoom)) !important;
    }
    .s13-modal-backdrop, .modal, .s13-lightbox {
      width: calc(100vw / var(--s13-zoom)) !important;
      height: calc(100vh / var(--s13-zoom)) !important;
      inset: 0 !important;
      padding: 12px !important;
    }
    .s13-modal, .modal-card {
      max-width: min(720px, calc(94vw / var(--s13-zoom))) !important;
      max-height: calc(90vh / var(--s13-zoom)) !important;
    }
    .s13-modal-head, .modal-head {
      flex-shrink: 0;
    }
    .s13-modal-body {
      min-height: 0 !important;
      flex: 1;
    }
    .s13-header-controls {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-right: 6px;
    }
    .s13-mode-dock {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 6px;
      margin-bottom: 7px;
      padding: 5px 8px;
      border-radius: 9px;
      background: rgba(11, 16, 26, 0.78);
      border: 1px solid rgba(46, 230, 197, 0.16);
      backdrop-filter: blur(10px);
    }
    .s13-dock-sep {
      width: 1px;
      height: 16px;
      background: rgba(180, 225, 220, 0.16);
      margin: 0 2px;
    }
    .voice-pulse-btn {
      box-shadow: 0 0 18px rgba(46, 230, 197, 0.48), inset 0 0 10px rgba(86, 240, 255, 0.25) !important;
    }
    .voice-pulse-btn:hover {
      box-shadow: 0 0 26px rgba(46, 230, 197, 0.78), inset 0 0 14px rgba(86, 240, 255, 0.4) !important;
    }
    .s13-pill-btn {
      background: rgba(13, 18, 28, 0.85);
      border: 1px solid rgba(46, 230, 197, 0.28);
      color: #a8c7d4;
      border-radius: 6px;
      padding: 5px 9px;
      font-size: 11px;
      font-family: inherit;
      letter-spacing: 0.04em;
      cursor: pointer;
      transition: all 0.16s ease;
      white-space: nowrap;
    }
    .s13-pill-btn:hover {
      border-color: rgba(46, 230, 197, 0.75);
      color: #e8fcff;
      box-shadow: 0 0 10px rgba(46, 230, 197, 0.16);
    }
    .s13-pill-btn.ears-google {
      border-color: rgba(0, 240, 255, 0.45);
      color: #56f0ff;
    }
    .s13-pill-btn.ears-local {
      border-color: rgba(138, 92, 246, 0.55);
      color: #c9b3ff;
    }
    .s13-mic-inline-btn {
      background: rgba(138, 92, 246, 0.14);
      border: 1px solid rgba(138, 92, 246, 0.48);
      color: #d6c4ff;
      border-radius: 5px;
      padding: 2px 8px;
      font-size: 10.5px;
      font-family: inherit;
      cursor: pointer;
      transition: all 0.15s ease;
      text-transform: none;
      letter-spacing: 0;
    }
    .s13-mic-inline-btn:hover {
      border-color: #c9b3ff;
      background: rgba(138, 92, 246, 0.26);
      color: #ffffff;
    }
    .s13-mic-inline-btn.recording {
      background: rgba(239, 68, 68, 0.22);
      border-color: #ef4444;
      color: #fca5a5;
      box-shadow: 0 0 10px rgba(239, 68, 68, 0.35);
    }
    .s13-mic-inline-btn.decoding {
      background: rgba(56, 189, 248, 0.18);
      border-color: #38bdf8;
      color: #bae6fd;
    }
    .s13-progress-toast {
      position: fixed;
      right: 18px;
      bottom: 84px;
      z-index: 9500;
      width: min(370px, 90vw);
      background: rgba(11, 16, 27, 0.96);
      border: 1px solid rgba(0, 240, 255, 0.42);
      border-radius: 10px;
      padding: 11px 14px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65), 0 0 18px rgba(0, 240, 255, 0.12);
      color: #dce9f2;
      font-size: 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .s13-progress-toast.hidden { display: none !important; }
    .s13-prog-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: 600;
      color: #56f0ff;
      font-size: 11.5px;
      letter-spacing: 0.04em;
    }
    .s13-prog-detail { color: #b4cbe0; line-height: 1.35; }
    .s13-prog-track {
      width: 100%;
      height: 6px;
      background: rgba(255, 255, 255, 0.08);
      border-radius: 99px;
      overflow: hidden;
    }
    .s13-prog-fill {
      height: 100%;
      background: linear-gradient(90deg, #00f0ff, #2ee6c5);
      border-radius: 99px;
      transition: width 0.25s ease;
    }
    .s13-prog-fill.indeterminate {
      width: 42% !important;
      animation: s13Slide 1.3s infinite ease-in-out;
    }
    @keyframes s13Slide {
      0% { transform: translateX(-110%); }
      100% { transform: translateX(260%); }
    }
    .s13-prog-meta {
      font-size: 11px;
      color: #7d9ab3;
      display: flex;
      justify-content: space-between;
    }
    .s13-modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9999;
      background: rgba(4, 7, 14, 0.76);
      backdrop-filter: blur(6px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .s13-modal-backdrop.hidden { display: none !important; }
    .s13-modal {
      width: min(760px, 95vw);
      max-height: 86vh;
      background: #0b101b;
      border: 1px solid rgba(46, 230, 197, 0.32);
      border-radius: 12px;
      box-shadow: 0 18px 50px rgba(0, 0, 0, 0.65), 0 0 24px rgba(0, 240, 255, 0.08);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: #dce9f2;
    }
    .s13-modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      border-bottom: 1px solid rgba(46, 230, 197, 0.18);
      background: rgba(16, 23, 38, 0.9);
    }
    .s13-modal-title {
      font-size: 13px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #56f0ff;
      font-weight: 600;
    }
    .s13-modal-close {
      background: transparent;
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #9fb3c8;
      border-radius: 6px;
      padding: 3px 9px;
      cursor: pointer;
    }
    .s13-modal-close:hover { border-color: #ff2a85; color: #fff; }
    .s13-modal-body {
      display: grid;
      grid-template-columns: 185px 1fr;
      min-height: 360px;
      overflow: hidden;
    }
    .s13-modal-nav {
      border-right: 1px solid rgba(46, 230, 197, 0.15);
      background: rgba(8, 12, 22, 0.85);
      padding: 10px 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .s13-nav-btn {
      text-align: left;
      background: transparent;
      border: 1px solid transparent;
      color: #8ea5ba;
      border-radius: 7px;
      padding: 9px 10px;
      font-size: 12px;
      font-family: inherit;
      cursor: pointer;
      transition: all 0.14s ease;
    }
    .s13-nav-btn:hover { color: #e8fcff; background: rgba(46, 230, 197, 0.06); }
    .s13-nav-btn.active {
      color: #2ee6c5;
      background: rgba(46, 230, 197, 0.12);
      border-color: rgba(46, 230, 197, 0.35);
    }
    .s13-modal-pane {
      padding: 16px 18px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .s13-field { display: flex; flex-direction: column; gap: 6px; }
    .s13-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #82a0b8;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .s13-select, .s13-textarea {
      width: 100%;
      box-sizing: border-box;
      background: #0f1726;
      border: 1px solid rgba(46, 230, 197, 0.28);
      color: #e6f4ff;
      border-radius: 7px;
      padding: 8px 10px;
      font-size: 12.5px;
      font-family: inherit;
      outline: none;
    }
    .s13-textarea { min-height: 76px; resize: vertical; line-height: 1.45; }
    .s13-select:focus, .s13-textarea:focus { border-color: #2ee6c5; }
    .s13-slider-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      background: rgba(15, 23, 38, 0.65);
      border: 1px solid rgba(46, 230, 197, 0.14);
      border-radius: 8px;
      padding: 12px;
    }
    .s13-slider-row { display: flex; flex-direction: column; gap: 4px; }
    .s13-slider-row input[type="range"] {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 6px;
      border-radius: 999px;
      background: linear-gradient(90deg, rgba(46, 230, 197, 0.45), rgba(86, 240, 255, 0.2));
      outline: none;
      cursor: pointer;
    }
    .s13-slider-row input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 15px;
      height: 15px;
      border-radius: 50%;
      background: #2ee6c5;
      border: 2px solid #e6fffa;
      box-shadow: 0 0 12px rgba(46, 230, 197, 0.85);
      cursor: pointer;
    }
    .s13-mode-dock .s13-pill-btn, .s13-mode-dock .tts-toggle-btn {
      border-radius: 999px;
      padding: 5px 11px;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
    }
    .s13-mode-dock .s13-pill-btn.hands-on,
    .s13-mode-dock .s13-pill-btn.hands-free-on,
    .s13-mode-dock .s13-pill-btn.tg-on,
    .s13-mode-dock .tts-toggle-btn.active {
      border-color: rgba(46, 230, 197, 0.85);
      background: linear-gradient(135deg, rgba(46, 230, 197, 0.24), rgba(0, 240, 255, 0.14));
      color: #c8fff4;
      box-shadow: 0 0 14px rgba(46, 230, 197, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    }
    .s13-mode-dock .s13-pill-btn.shadow-on {
      border-color: rgba(168, 85, 247, 0.92);
      background: linear-gradient(135deg, rgba(168, 85, 247, 0.34), rgba(139, 92, 246, 0.18));
      color: #f3e8ff;
      box-shadow: 0 0 16px rgba(168, 85, 247, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    }
    .s13-prog-fill {
      box-shadow: 0 0 12px rgba(46, 230, 197, 0.65);
    }
    .s13-val { color: #56f0ff; font-variant-numeric: tabular-nums; }
    .s13-btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
    .s13-action-btn {
      background: rgba(46, 230, 197, 0.12);
      border: 1px solid rgba(46, 230, 197, 0.4);
      color: #2ee6c5;
      border-radius: 6px;
      padding: 7px 12px;
      font-size: 12px;
      font-family: inherit;
      cursor: pointer;
    }
    .s13-action-btn:hover { background: rgba(46, 230, 197, 0.22); }
    .s13-action-btn.ghost {
      background: transparent;
      border-color: rgba(160, 190, 215, 0.28);
      color: #b5cbe0;
    }
    .s13-check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      color: #cde0f0;
      cursor: pointer;
      user-select: none;
    }
    .s13-check-row input { accent-color: #2ee6c5; }
    .s13-info-box {
      background: rgba(15, 23, 38, 0.72);
      border: 1px solid rgba(86, 240, 255, 0.2);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 12px;
      line-height: 1.5;
      color: #9cb8cf;
    }
    .s13-info-box strong { color: #56f0ff; }

    /* === Вкладки «Фото» и «Видео» (Модуль «Синт») === */
    .s13-photo-wrap {
      display: grid;
      grid-template-columns: minmax(240px, 300px) 1fr;
      gap: 12px;
      height: 100%;
      min-height: 0;
      padding-top: 6px;
    }
    @media (max-width: 780px) {
      .s13-photo-wrap { grid-template-columns: 1fr; }
      .telemetry-meta { display: none; }
    }
    .s13-photo-controls, .s13-photo-gallery-panel {
      background: rgba(12, 16, 22, 0.78);
      border: 1px solid rgba(180, 225, 220, 0.16);
      border-radius: 10px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 0;
      overflow-y: auto;
    }
    .s13-comfy-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      padding: 6px 8px;
      border-radius: 6px;
      background: rgba(8, 12, 20, 0.85);
      border: 1px solid rgba(46, 230, 197, 0.22);
    }
    .s13-comfy-bar.offline { border-color: rgba(239, 68, 68, 0.45); color: #ff8e8e; }
    .s13-comfy-bar.online { border-color: rgba(16, 185, 129, 0.45); color: #34d399; }
    .s13-photo-row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .s13-photo-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));
      gap: 10px;
      overflow-y: auto;
      padding-right: 4px;
    }
    .s13-concept-card {
      background: rgba(8, 12, 20, 0.9);
      border: 1px solid rgba(46, 230, 197, 0.2);
      border-radius: 8px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .s13-concept-card img, .s13-concept-card video {
      width: 100%;
      aspect-ratio: 1 / 1;
      object-fit: cover;
      cursor: pointer;
      display: block;
      background: #05080f;
    }
    .s13-video-card video, .s13-video-card img {
      aspect-ratio: 16 / 9;
    }
    .s13-concept-meta {
      padding: 7px 8px;
      font-size: 11px;
      color: #a8bec2;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
    }
    .s13-concept-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .s13-photo-empty {
      margin: auto;
      text-align: center;
      color: #7d9ab3;
      font-size: 12.5px;
      line-height: 1.5;
      max-width: 340px;
    }
    .s13-lightbox {
      position: fixed;
      inset: 0;
      z-index: 10000;
      background: rgba(3, 6, 12, 0.88);
      backdrop-filter: blur(6px);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 18px;
    }
    .s13-lightbox.hidden { display: none !important; }
    .s13-lightbox img, .s13-lightbox video {
      max-width: 90%;
      max-height: 76%;
      border-radius: 10px;
      border: 1px solid rgba(46, 230, 197, 0.45);
      box-shadow: 0 18px 50px rgba(0,0,0,0.75);
    }
    .s13-lightbox-cap { max-width: 720px; font-size: 11.5px; color: #b8d2e6; text-align: center; }

    /* === Модуль «Руки» (тумблер, карточка подтверждения, лог) === */
    .s13-pill-btn.hands-on {
      border-color: rgba(245, 158, 11, 0.72);
      background: rgba(245, 158, 11, 0.16);
      color: #fcd34d;
      box-shadow: 0 0 12px rgba(245, 158, 11, 0.24);
    }
    .s13-pill-btn.hands-off {
      border-color: rgba(148, 163, 184, 0.28);
      color: #94a3b8;
    }
    .s13-pill-btn.hands-free-on {
      border-color: rgba(46, 230, 197, 0.78);
      background: rgba(46, 230, 197, 0.16);
      color: #56f0ff;
      box-shadow: 0 0 12px rgba(46, 230, 197, 0.28);
    }
    .s13-pill-btn.zero-sleep-btn {
      border-color: rgba(99, 102, 241, 0.45);
      color: #c7d2fe;
    }
    .s13-pill-btn.shadow-on {
      border-color: rgba(168, 85, 247, 0.82);
      background: rgba(168, 85, 247, 0.2);
      color: #e9d5ff;
      box-shadow: 0 0 12px rgba(168, 85, 247, 0.32);
    }
    .s13-pill-btn.tg-on {
      border-color: rgba(56, 189, 248, 0.78);
      background: rgba(56, 189, 248, 0.16);
      color: #7dd3fc;
      box-shadow: 0 0 12px rgba(56, 189, 248, 0.25);
    }
    .s13-pill-btn.zero-sleep-btn:hover {
      border-color: rgba(129, 140, 248, 0.85);
      background: rgba(99, 102, 241, 0.18);
      color: #eef2ff;
    }
    .s13-ram-warn { color: #fbbf24; font-weight: 600; }
    .s13-ram-crit { color: #f87171; font-weight: 700; }
    .s13-hands-confirm-host {
      position: fixed;
      right: 18px;
      bottom: 84px;
      z-index: 9600;
      width: min(410px, calc(92vw / var(--s13-zoom)));
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .s13-hands-confirm-host.hidden { display: none !important; }
    .s13-hands-card {
      background: rgba(11, 16, 27, 0.97);
      border: 1px solid rgba(245, 158, 11, 0.65);
      border-radius: 11px;
      padding: 12px 14px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.72), 0 0 22px rgba(245, 158, 11, 0.16);
      color: #e6f2fa;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 12px;
    }
    .s13-hands-card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      font-size: 11.5px;
      letter-spacing: 0.05em;
      color: #fcd34d;
      text-transform: uppercase;
    }
    .s13-hands-ttl {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: #fde68a;
      background: rgba(245, 158, 11, 0.16);
      border: 1px solid rgba(245, 158, 11, 0.4);
      border-radius: 4px;
      padding: 1px 6px;
    }
    .s13-hands-summary {
      background: rgba(5, 9, 16, 0.78);
      border: 1px solid rgba(180, 225, 220, 0.18);
      border-radius: 7px;
      padding: 8px 10px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: #56f0ff;
      word-break: break-word;
    }
    .s13-hands-reason {
      font-size: 11.5px;
      color: #9cb8cf;
      line-height: 1.4;
    }
    .s13-hands-actions {
      display: flex;
      gap: 8px;
      justify-content: flex-end;
      margin-top: 2px;
    }
    .s13-btn-confirm {
      background: rgba(16, 185, 129, 0.22);
      border: 1px solid rgba(16, 185, 129, 0.65);
      color: #6ee7b7;
      border-radius: 6px;
      padding: 7px 13px;
      font-size: 12px;
      font-weight: 600;
      font-family: inherit;
      cursor: pointer;
    }
    .s13-btn-confirm:hover { background: rgba(16, 185, 129, 0.36); color: #fff; }
    .s13-btn-danger {
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.5);
      color: #fca5a5;
      border-radius: 6px;
      padding: 7px 12px;
      font-size: 12px;
      font-family: inherit;
      cursor: pointer;
    }
    .s13-btn-danger:hover { background: rgba(239, 68, 68, 0.28); color: #fff; }
    .s13-hands-log-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 220px;
      overflow-y: auto;
    }
    .s13-hands-log-item {
      background: rgba(15, 23, 38, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 7px;
      padding: 7px 9px;
      font-size: 11.5px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .s13-hands-log-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 10.5px;
    }
    .s13-log-badge-executed { color: #34d399; }
    .s13-log-badge-cancelled { color: #94a3b8; }
    .s13-log-badge-blocked { color: #f87171; }
    .s13-log-badge-expired { color: #fbbf24; }
    .s13-log-badge-error { color: #fb7185; }
    .s13-hands-log-res { color: #8ea5ba; font-size: 11px; white-space: pre-wrap; word-break: break-word; }
    .s13-input {
      width: 100%;
      box-sizing: border-box;
      background: #0f1726;
      border: 1px solid rgba(46, 230, 197, 0.28);
      color: #e6f4ff;
      border-radius: 7px;
      padding: 7px 10px;
      font-size: 12.5px;
      font-family: inherit;
      outline: none;
    }
    .s13-input:focus { border-color: #2ee6c5; }

    @media (max-width: 640px) {
      .s13-modal-body { grid-template-columns: 1fr; }
      .s13-modal-nav { flex-direction: row; border-right: none; border-bottom: 1px solid rgba(46,230,197,0.15); }
      .s13-slider-grid { grid-template-columns: 1fr; }
    }
  `;
  document.head.appendChild(style);
}

function applyUiZoom(val) {
  const z = Math.max(1.0, Math.min(1.75, parseFloat(val) || 1.35));
  document.documentElement.style.setProperty("--s13-zoom", String(z));
  localStorage.setItem("super13_ui_zoom", String(z));
  const slider = el("uiZoomSlider");
  const lbl = el("uiZoomVal");
  if (slider) {
    slider.value = String(z);
    const pct = ((z - 1.0) / 0.75) * 100;
    slider.style.background = `linear-gradient(90deg, var(--accent-main) 0%, var(--accent-main) ${pct}%, #141D2E ${pct}%, #141D2E 100%)`;
  }
  if (lbl) lbl.textContent = `${Math.round(z * 100)}%`;
  const sel = el("uiZoomSelect");
  if (sel) sel.value = String(z);
  document.querySelectorAll(".s13-zoom-pill").forEach((b) => {
    b.classList.toggle("active", Math.abs(parseFloat(b.dataset.zoom) - z) < 0.02);
  });
}

function applyUiTheme(themeName) {
  const valid = ["crysis", "cyberpunk", "newvegas"];
  const t = valid.includes(themeName) ? themeName : "crysis";
  state.uiTheme = t;
  document.documentElement.dataset.theme = t;
  localStorage.setItem("super13_ui_theme", t);
  const tagMap = { crysis: "NANOSUIT HUD", cyberpunk: "NETRUNNER 2077", newvegas: "PIP-BOY 2099" };
  const tagEl = el("s13ActiveThemeTag");
  if (tagEl) tagEl.textContent = tagMap[t] || "NANOSUIT HUD";
  document.querySelectorAll(".s13-theme-card").forEach((c) => {
    const isCur = c.dataset.themeOpt === t;
    c.classList.toggle("active", isCur);
    c.setAttribute("aria-checked", String(isCur));
  });
}

function applyInterfacePrefs() {
  document.documentElement.dataset.hex = state.hexBgEnabled ? "1" : "0";
  document.documentElement.dataset.coreAnim = state.coreAnimEnabled ? "1" : "0";
  document.documentElement.dataset.shadow = state.shadowMode ? "1" : "0";
}

async function init() {
  injectUiStyles();
  if (state.shadowDefault) state.shadowMode = true;
  applyUiTheme(state.uiTheme);
  applyInterfacePrefs();
  applyUiZoom(localStorage.getItem("super13_ui_zoom") || "1.35");
  if (window.innerWidth / (parseFloat(localStorage.getItem("super13_ui_zoom") || "1.35")) < 980) {
    const dr = el("historyDrawer");
    if (dr) dr.classList.add("collapsed");
  }
  mountVoiceLiveBar();
  mountHeaderControls();
  mountProgressToast();
  mountSettingsModal();
  mountPhotoTab();
  mountVideoTab();
  mountHandsUI();
  await loadConfig();
  await checkHealth();
  await refreshHistory();
  bindEvents();
  checkOnlineTtsOnStartup();
  setComposerHint(defaultIdleHint());
  if (state.handsFreeEnabled) {
    startHandsFreeListener();
  }
  state.activeRole = state.shadowMode ? "shadow" : "bort";
  pollSystemMemory();
  setInterval(() => { if (!document.hidden) checkHealth(); }, 3500);
  setInterval(() => { if (!document.hidden) pollSystemMemory(); }, 5000);
  setInterval(() => { if (!document.hidden) pollSystemProgress(); }, 900);
  refreshHandsStatus();
  refreshTelegramStatus();
  setInterval(() => { if (!document.hidden) tickHandsCountdown(); }, 1000);
  window.addEventListener("focus", checkHealth);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      checkHealth();
      pollSystemMemory();
      pollSystemProgress();
    }
  });
}

function mountProgressToast() {
  if (el("s13ProgressToast")) return;
  const box = document.createElement("div");
  box.id = "s13ProgressToast";
  box.className = "s13-progress-toast hidden";
  box.innerHTML = `
    <div class="s13-prog-head">
      <span id="s13ProgTitle">ЗАГРУЗКА МОДУЛЯ</span>
      <span id="s13ProgPct"></span>
    </div>
    <div id="s13ProgDetail" class="s13-prog-detail">Подготовка...</div>
    <div class="s13-prog-track">
      <div id="s13ProgFill" class="s13-prog-fill indeterminate"></div>
    </div>
    <div class="s13-prog-meta">
      <span id="s13ProgElapsed">Прошло: 0 сек</span>
      <span id="s13ProgEst">Обычно: ~20–45 сек (один раз)</span>
    </div>
  `;
  document.body.appendChild(box);
}

async function pollSystemProgress() {
  const toast = el("s13ProgressToast");
  if (!toast) return;
  try {
    const res = await fetch("/api/system/progress", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    const photoTask = data.photo;
    const pFill = el("s13PhotoProgressFill");
    const pBadge = el("s13PhotoProgressBadge");
    if (pFill && pBadge) {
      if (photoTask && photoTask.active) {
        const pct = typeof photoTask.percent === "number" ? Math.max(8, Math.min(100, photoTask.percent)) : 35;
        pFill.style.width = `${pct}%`;
        pFill.classList.add("active");
        pBadge.innerHTML = `<i class="synth-dot-pulse"></i>СИНТЕЗ ${pct}%`;
        pBadge.classList.remove("hidden");
      } else {
        pFill.classList.remove("active");
        pFill.style.width = "0%";
        pBadge.classList.add("hidden");
      }
    }
    const activeTask = [data.video, data.photo, data.silero, data.whisper].find((t) => t && t.active);
    if (!activeTask) {
      toast.classList.add("hidden");
      return;
    }
    toast.classList.remove("hidden");
    const isSynth = (activeTask.label || "").toLowerCase().includes("синт");
    el("s13ProgTitle").textContent = `${isSynth ? "⚡" : "⬇"} ${(activeTask.label || "МОДУЛЬ").toUpperCase()}`;
    el("s13ProgDetail").textContent = activeTask.detail || "Загрузка...";
    const fill = el("s13ProgFill");
    if (typeof activeTask.percent === "number") {
      fill.classList.remove("indeterminate");
      fill.style.width = `${Math.max(3, Math.min(100, activeTask.percent))}%`;
      el("s13ProgPct").textContent = `${activeTask.percent}%`;
    } else {
      fill.classList.add("indeterminate");
      el("s13ProgPct").textContent = "ЗАГРУЗКА...";
    }
    el("s13ProgElapsed").textContent = `Прошло: ${activeTask.elapsed_sec || 0} сек`;
    const est = activeTask.est_sec || 30;
    el("s13ProgEst").textContent = isSynth
      ? `Обычно ~${est} сек`
      : `Обычно ~${est} сек (скачивается 1 раз)`;
  } catch {}
}

async function checkOnlineTtsOnStartup() {
  if (!state.ttsVoice.startsWith("edge:")) return;
  try {
    const res = await fetch("/api/tts/status?recheck=true", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.online_tts_available && state.ttsVoice.startsWith("edge:")) {
      state.ttsVoice = DEFAULT_TTS_VOICE;
      syncSettingsUI();
      setComposerHint("ОНЛАЙН-ГОЛОС НЕДОСТУПЕН // АВТОПЕРЕКЛЮЧЕНИЕ НА КСЕНИЮ (CPU)");
    }
  } catch {}
}

function mountHeaderControls() {
  const cluster = document.querySelector(".status-cluster");
  if (!cluster || el("s13HeaderControls")) return;

  const wrap = document.createElement("div");
  wrap.id = "s13HeaderControls";
  wrap.className = "s13-header-controls";

  const earsBtn = document.createElement("button");
  earsBtn.type = "button";
  earsBtn.id = "earsToggleBtn";
  earsBtn.className = "s13-pill-btn";
  earsBtn.onclick = () => {
    if (state.sttMode === "google") {
      setSttMode("local");
    } else {
      if (!SpeechRecognitionAPI) {
        setComposerHint("GOOGLE WEB SPEECH ДОСТУПЕН В CHROME / EDGE // ОСТАЁМСЯ НА WHISPER CPU");
        return;
      }
      setSttMode("google");
    }
  };

  const ttsBtn = document.createElement("button");
  ttsBtn.type = "button";
  ttsBtn.id = "ttsToggleBtn";
  ttsBtn.className = "tts-toggle-btn";
  ttsBtn.title = "Включить или выключить автоозвучку ответов";
  ttsBtn.onclick = () => {
    if (state.ttsPlaying || state.ttsQueue.length > 0) {
      stopTtsPlayback();
      return;
    }
    state.ttsEnabled = !state.ttsEnabled;
    localStorage.setItem("super13_tts_enabled", state.ttsEnabled ? "1" : "0");
    updateTtsToggleUI(false);
  };

  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.id = "openSettingsBtn";
  settingsBtn.className = "s13-util-btn";
  settingsBtn.innerHTML = '<span class="material-symbols-outlined s13-ico">settings</span><span>Настройки</span>';
  settingsBtn.title = "Настройки комплекса";
  settingsBtn.onclick = () => openSettingsModal();

  const handsToggleBtn = document.createElement("button");
  handsToggleBtn.type = "button";
  handsToggleBtn.id = "handsToggleBtn";
  handsToggleBtn.className = "s13-pill-btn hands-off";
  handsToggleBtn.textContent = "[ РУКИ: ВЫКЛ ]";
  handsToggleBtn.title = "Безопасное управление ПК (Правило 1 минуты: всегда с подтверждением)";
  handsToggleBtn.onclick = toggleHandsState;

  const handsPanelBtn = document.createElement("button");
  handsPanelBtn.type = "button";
  handsPanelBtn.id = "handsPanelBtn";
  handsPanelBtn.className = "s13-pill-btn";
  handsPanelBtn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">assignment</span><span>0</span>';
  handsPanelBtn.title = "Пульт действий «Руки» и короткий лог выполненных операций";
  handsPanelBtn.onclick = openHandsModal;

  const handsFreeBtn = document.createElement("button");
  handsFreeBtn.type = "button";
  handsFreeBtn.id = "handsFreeToggleBtn";
  handsFreeBtn.className = "s13-pill-btn hands-off";
  handsFreeBtn.title = "Режим «Свободные руки»: фоновое ожидание позывного «Борт» / «Тринадцатый» / «Джарвис» и перебивание «Борт, стоп»";
  handsFreeBtn.onclick = toggleHandsFreeMode;

  const sleepBtn = document.createElement("button");
  sleepBtn.type = "button";
  sleepBtn.id = "zeroSleepBtn";
  sleepBtn.className = "s13-util-btn zero-sleep-btn";
  sleepBtn.innerHTML = '<span class="material-symbols-outlined s13-ico">bedtime</span><span>Сон</span>';
  sleepBtn.title = "Зеро 2.5: мгновенно выгрузить LLM, ComfyUI и Whisper из RAM/VRAM";
  sleepBtn.onclick = triggerZeroSleep;

  const tgToggleBtn = document.createElement("button");
  tgToggleBtn.type = "button";
  tgToggleBtn.id = "tgToggleBtn";
  tgToggleBtn.className = "s13-pill-btn hands-off";
  tgToggleBtn.textContent = "[ ✈ ТЕЛЕГРАМ: ВЫКЛ ]";
  tgToggleBtn.title = "Связной: Telegram-пульт с телефона и отправка фото/видео из Синта";
  tgToggleBtn.onclick = toggleTelegramState;

  const shadowBtn = document.createElement("button");
  shadowBtn.type = "button";
  shadowBtn.id = "shadowToggleBtn";
  shadowBtn.className = "s13-pill-btn hands-off";
  shadowBtn.title = "Режим «Тень»: единый Борт без цензуры + отключение фильтров переводчика «Синта»";
  shadowBtn.onclick = toggleShadowMode;

  // В шапке оставляем только чистый минимум: Сон и Настройки (плюс телеметрия)
  wrap.append(sleepBtn, settingsBtn);
  cluster.insertBefore(wrap, cluster.firstChild);

  // Оперативные тумблеры переносим в компактную док-панель прямо над строкой ввода
  const chatForm = el("chatForm");
  if (chatForm && !el("s13ModeDock")) {
    const dock = document.createElement("div");
    dock.id = "s13ModeDock";
    dock.className = "s13-mode-dock pill-bracket";
    const sep1 = document.createElement("span");
    sep1.className = "s13-dock-sep";
    const sep2 = document.createElement("span");
    sep2.className = "s13-dock-sep";
    dock.append(earsBtn, handsFreeBtn, ttsBtn, sep1, handsToggleBtn, handsPanelBtn, sep2, shadowBtn, tgToggleBtn);
    chatForm.insertBefore(dock, chatForm.firstChild);
  }
  updateShadowToggleUI();
  updateEarsToggleUI();
  updateHandsFreeToggleUI();
  updateTtsToggleUI(false);
}

function toggleShadowMode() {
  state.shadowMode = !state.shadowMode;
  localStorage.setItem("super13_shadow_mode", state.shadowMode ? "1" : "0");
  state.activeRole = state.shadowMode ? "shadow" : "bort";
  applyInterfacePrefs();
  updateShadowToggleUI();
  setComposerHint(
    state.shadowMode
      ? "🕶 РЕЖИМ «ТЕНЬ» АКТИВЕН // БОРТ И ПЕРЕВОДЧИК «СИНТА» БЕЗ ЦЕНЗУРЫ"
      : defaultIdleHint()
  );
}

function updateShadowToggleUI() {
  const btn = el("shadowToggleBtn");
  if (!btn) return;
  btn.classList.remove("shadow-on", "hands-off");
  if (state.shadowMode) {
    btn.classList.add("shadow-on");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">visibility_off</span><span>Тень</span>';
  } else {
    btn.classList.add("hands-off");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">visibility_off</span><span>Тень</span>';
  }
}

function setSttMode(mode) {
  state.sttMode = mode === "google" && SpeechRecognitionAPI ? "google" : "local";
  localStorage.setItem("super13_stt_mode", state.sttMode);
  updateEarsToggleUI();
  syncSettingsUI();
  if (!state.isRecording && !state.isTranscribing) {
    setComposerHint(defaultIdleHint());
  }
}

function updateEarsToggleUI() {
  const btn = el("earsToggleBtn");
  if (!btn) return;
  btn.classList.remove("ears-google", "ears-local");
  if (state.sttMode === "google") {
    btn.classList.add("ears-google");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">mic</span><span>Слух • Гугл</span>';
    btn.title = "Сейчас: быстрый онлайн-слух (Google). Нажми, чтобы переключить на Локальный (точнее, без интернета)";
  } else {
    btn.classList.add("ears-local");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">mic</span><span>Слух</span>';
    btn.title = `Сейчас: локальный слух (Whisper ${state.sttModelName}, CPU, 0 МБ VRAM). Нажми, чтобы переключить на Онлайн (Google)`;
  }
}

function updateTtsToggleUI(isSpeaking = false) {
  const btn = el("ttsToggleBtn");
  if (!btn) return;
  btn.classList.remove("active", "speaking");
  if (isSpeaking) {
    btn.classList.add("speaking");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">stop</span><span>Стоп</span>';
  } else if (state.ttsEnabled) {
    btn.classList.add("active");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">volume_up</span><span>Голос</span>';
  } else {
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">volume_off</span><span>Голос</span>';
  }
}

function mountSettingsModal() {
  if (el("s13SettingsModal")) return;
  const backdrop = document.createElement("div");
  backdrop.id = "s13SettingsModal";
  backdrop.className = "s13-modal-backdrop hidden";
  backdrop.innerHTML = `
    <div class="s13-modal s13-stitch-settings" role="dialog" aria-modal="true">
      <span class="hud-bracket-tl s13-mod-br" aria-hidden="true"></span>
      <span class="hud-bracket-tr s13-mod-br" aria-hidden="true"></span>
      <span class="hud-bracket-bl s13-mod-br" aria-hidden="true"></span>
      <span class="hud-bracket-br s13-mod-br" aria-hidden="true"></span>

      <!-- 1. Sticky Header -->
      <div class="s13-modal-head">
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="material-symbols-outlined s13-ico" style="color:var(--accent-main);">settings</span>
          <span class="s13-modal-title">Настройки комплекса</span>
        </div>
        <button type="button" id="closeSettingsBtn" class="s13-modal-close" aria-label="Закрыть">
          <span class="material-symbols-outlined s13-ico">close</span>
        </button>
      </div>

      <!-- 2. Horizontal Tab Bar (Stitch settings.html 1-to-1) -->
      <nav class="s13-modal-tabs" role="tablist">
        <button type="button" class="s13-nav-btn active" data-stab="interface">Интерфейс</button>
        <button type="button" class="s13-nav-btn" data-stab="audio">Аудио</button>
        <button type="button" class="s13-nav-btn" data-stab="ears">Слух</button>
        <button type="button" class="s13-nav-btn" data-stab="apps">Приложения</button>
        <button type="button" class="s13-nav-btn" data-stab="telegram">Telegram</button>
      </nav>

      <!-- 3. Scrollable Tab Panes -->
      <div class="s13-modal-content">
        <!-- TAB: ИНТЕРФЕЙС -->
        <div id="settingsPaneInterface" class="s13-modal-pane">
          <div class="s13-field">
            <div class="s13-label">
              <span>ТЕМА ОФОРМЛЕНИЯ</span>
              <span id="s13ActiveThemeTag" class="s13-val">NANOSUIT HUD</span>
            </div>
            <div class="s13-theme-grid" role="radiogroup">
              <button type="button" role="radio" aria-checked="true" class="s13-theme-card active" data-theme-opt="crysis">
                <div class="s13-theme-preview">
                  <div class="s13-tp-top"><span class="tp-bar-accent"></span><span class="tp-dot-accent"></span></div>
                  <div class="s13-tp-mid"><span class="s13-tp-orb"></span><span class="s13-tp-bars"><i></i><i></i></span></div>
                </div>
                <div class="s13-tp-foot">
                  <span class="s13-theme-name">Кризис</span>
                  <span class="s13-tp-check">●</span>
                </div>
              </button>

              <button type="button" role="radio" aria-checked="false" class="s13-theme-card" data-theme-opt="cyberpunk">
                <div class="s13-theme-preview">
                  <div class="s13-tp-top"><span class="tp-bar-accent"></span><span class="tp-dot-accent"></span></div>
                  <div class="s13-tp-mid"><span class="s13-tp-orb"></span><span class="s13-tp-bars"><i></i><i></i></span></div>
                </div>
                <div class="s13-tp-foot">
                  <span class="s13-theme-name">Киберпанк</span>
                  <span class="s13-tp-check">●</span>
                </div>
              </button>

              <button type="button" role="radio" aria-checked="false" class="s13-theme-card" data-theme-opt="newvegas">
                <div class="s13-theme-preview">
                  <div class="s13-tp-top"><span class="tp-bar-accent"></span><span class="tp-dot-accent"></span></div>
                  <div class="s13-tp-mid"><span class="s13-tp-orb"></span><span class="s13-tp-bars"><i></i><i></i></span></div>
                </div>
                <div class="s13-tp-foot">
                  <span class="s13-theme-name">Нью-Вегас</span>
                  <span class="s13-tp-check">●</span>
                </div>
              </button>
            </div>
          </div>

          <div class="s13-zoom-box">
            <div class="s13-label">
              <span>Масштаб интерфейса <span style="opacity:0.65;">(--s13-zoom)</span></span>
              <span id="uiZoomVal" class="s13-val">135%</span>
            </div>
            <input id="uiZoomSlider" type="range" class="hud-slider" min="1.00" max="1.75" step="0.05" value="1.35" />
            <div class="s13-zoom-pills">
              <button type="button" class="s13-zoom-pill" data-zoom="1">100%</button>
              <button type="button" class="s13-zoom-pill" data-zoom="1.25">125%</button>
              <button type="button" class="s13-zoom-pill" data-zoom="1.35">135%</button>
              <button type="button" class="s13-zoom-pill" data-zoom="1.5">150%</button>
              <button type="button" class="s13-zoom-pill" data-zoom="1.75">175%</button>
            </div>
          </div>

          <!-- Tactile HUD Switches (Stitch settings.html 1-to-1) -->
          <div class="s13-switch-list">
            <div class="s13-switch-row">
              <div class="s13-switch-label">
                <span class="material-symbols-outlined s13-ico" style="color:var(--accent-main);">hexagon</span>
                <span>Фоновая гексагональная сетка</span>
              </div>
              <button type="button" id="prefHexBgSwitch" role="switch" aria-checked="true" class="hud-switch on">
                <span class="switch-knob"></span>
              </button>
            </div>

            <div class="s13-switch-row">
              <div class="s13-switch-label">
                <span class="material-symbols-outlined s13-ico" style="color:var(--accent-main);">motion_photos_on</span>
                <span>Анимация ядра</span>
              </div>
              <button type="button" id="prefCoreAnimSwitch" role="switch" aria-checked="true" class="hud-switch on">
                <span class="switch-knob"></span>
              </button>
            </div>

            <div class="s13-switch-row violet">
              <div class="s13-switch-label">
                <span class="material-symbols-outlined s13-ico" style="color:#A855F7;">visibility_off</span>
                <span>Режим Тень по умолчанию</span>
              </div>
              <button type="button" id="prefShadowDefaultSwitch" role="switch" aria-checked="false" class="hud-switch violet">
                <span class="switch-knob"></span>
              </button>
            </div>
          </div>
        </div>

        <!-- TAB: АУДИО -->
        <div id="settingsPaneAudio" class="s13-modal-pane hidden">
          <div class="s13-field">
            <label class="s13-label" for="ttsVoiceSelect">Диктор (озвучка ответов)</label>
            <select id="ttsVoiceSelect" class="s13-select"></select>
          </div>
          <div class="s13-field">
            <label class="s13-label" for="ttsPresetSelect">Профиль звучания (Web Audio API, 0 МБ VRAM)</label>
            <select id="ttsPresetSelect" class="s13-select">
              <option value="original">Оригинал (чистый)</option>
              <option value="nanosuit">Нанокостюм</option>
              <option value="soft">Мягкий борт</option>
              <option value="jarvis">Джарвис (чёткий борт)</option>
              <option value="alice">Алиса (живой голос)</option>
              <option value="custom">Свой (микшер)</option>
            </select>
          </div>
          <div class="s13-slider-grid">
            <div class="s13-slider-row">
              <div class="s13-label"><span>Темп речи</span><span id="valRate" class="s13-val">0.98x</span></div>
              <input id="mixRate" type="range" min="0.80" max="1.20" step="0.01" value="0.98" />
            </div>
            <div class="s13-slider-row">
              <div class="s13-label"><span>Тон (центы)</span><span id="valDetune" class="s13-val">0</span></div>
              <input id="mixDetune" type="range" min="-250" max="250" step="5" value="0" />
            </div>
            <div class="s13-slider-row">
              <div class="s13-label"><span>Мягкость / Чёткость</span><span id="valClarity" class="s13-val">0.0 дБ</span></div>
              <input id="mixClarity" type="range" min="-6" max="6" step="0.2" value="0" />
            </div>
            <div class="s13-slider-row">
              <div class="s13-label"><span>Металл / Костюм</span><span id="valMetal" class="s13-val">0%</span></div>
              <input id="mixMetal" type="range" min="0" max="100" step="5" value="0" />
            </div>
          </div>
          <select id="uiZoomSelect" class="hidden"><option value="1">100%</option><option value="1.25">125%</option><option value="1.35">135%</option><option value="1.5">150%</option><option value="1.75">175%</option></select>
          <div class="s13-btn-row">
            <button type="button" id="btnTestVoice" class="s13-action-btn">▶ Тест голоса</button>
            <button type="button" id="btnResetAudio" class="s13-action-btn ghost">↺ Оригинал</button>
            <button type="button" id="btnCopyMixer" class="s13-action-btn ghost">Копировать цифры</button>
          </div>
        </div>

        <!-- TAB: СЛУХ -->
        <div id="settingsPaneEars" class="s13-modal-pane hidden">
          <div class="s13-field">
            <label class="s13-label" for="sttModeSelect">Движок распознавания речи</label>
            <select id="sttModeSelect" class="s13-select">
              <option value="google">Онлайн (Google — мгновенно через интернет)</option>
              <option value="local">Локальный (Whisper CPU — точнее, без интернета)</option>
            </select>
          </div>
          <label class="s13-check-row">
            <input type="checkbox" id="sttFallbackCheck" />
            <span>Авторезерв на локальный Whisper, если Google недоступен</span>
          </label>
          <div class="s13-field">
            <label class="s13-label" for="sttVocabInput"><span>Словарь терминов</span></label>
            <textarea id="sttVocabInput" class="s13-textarea" placeholder="Сверх-13, Борт, Кварц, Тень..."></textarea>
          </div>
          <div class="s13-btn-row">
            <button type="button" id="btnPreloadWhisper" class="s13-action-btn">⬇ Прогреть Whisper</button>
            <button type="button" id="btnResetVocab" class="s13-action-btn ghost">↺ Сбросить словарь</button>
          </div>
          <div id="sttStatusBox" class="s13-info-box">
            <strong>Локальный резерв:</strong> faster-whisper <code>large-v3-turbo</code> • CPU int8 • 0 МБ VRAM.
          </div>
        </div>

        <!-- TAB: ПРИЛОЖЕНИЯ -->
        <div id="settingsPaneApps" class="s13-modal-pane hidden">
          <div class="s13-info-box">
            <strong>Приложения по умолчанию («Руки 2.0»):</strong> программы для голосовых команд и адресного управления музыкой (Windows SMTC).
          </div>
          <div class="s13-photo-row2">
            <div class="s13-field">
              <label class="s13-label" for="defAppMusic">Музыкальный плеер</label>
              <input id="defAppMusic" type="text" class="s13-input" placeholder="Яндекс Музыка" />
            </div>
            <div class="s13-field">
              <label class="s13-label" for="defAppBrowser">Браузер</label>
              <input id="defAppBrowser" type="text" class="s13-input" placeholder="Google Chrome" />
            </div>
          </div>
          <div class="s13-photo-row2">
            <div class="s13-field">
              <label class="s13-label" for="defAppMessenger">Мессенджер</label>
              <input id="defAppMessenger" type="text" class="s13-input" placeholder="Telegram" />
            </div>
            <div class="s13-field">
              <label class="s13-label" for="defAppVpn">VPN</label>
              <input id="defAppVpn" type="text" class="s13-input" placeholder="RedShield VPN" />
            </div>
          </div>
          <div class="s13-btn-row">
            <button type="button" id="btnSaveDefaultApps" class="s13-action-btn">Сохранить приложения</button>
            <span id="defAppsSaveMsg" style="font-size:11.5px;color:#34d399;align-self:center;"></span>
          </div>
        </div>

        <!-- TAB: TELEGRAM -->
        <div id="settingsPaneTelegram" class="s13-modal-pane hidden">
          <div id="tgStatusBox" class="s13-info-box"><strong>Статус «Связного»:</strong> проверка...</div>
          <div class="s13-photo-row2">
            <div class="s13-field">
              <label class="s13-label" for="tgBotToken">Токен бота (@BotFather)</label>
              <input id="tgBotToken" type="password" class="s13-input" placeholder="123456789:AAH..." autocomplete="off" />
            </div>
            <div class="s13-field">
              <label class="s13-label" for="tgOwnerId">Твой User ID (owner_user_id)</label>
              <input id="tgOwnerId" type="text" class="s13-input" placeholder="123456789" />
            </div>
          </div>
          <label class="s13-check-row">
            <input type="checkbox" id="tgAutoMediaCheck" checked />
            <span>Автоотправка готовых фото/видео из «Синта» в Telegram</span>
          </label>
          <details>
            <summary style="cursor:pointer;font-size:11.5px;color:#82a0b8;user-select:none;">Контур Б: Аккаунт (опциональный Telethon + Premium)</summary>
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
              <div class="s13-photo-row2">
                <div class="s13-field">
                  <label class="s13-label" for="tgApiId">API ID</label>
                  <input id="tgApiId" type="text" class="s13-input" placeholder="12345678" />
                </div>
                <div class="s13-field">
                  <label class="s13-label" for="tgApiHash">API Hash</label>
                  <input id="tgApiHash" type="password" class="s13-input" placeholder="a1b2c3d4..." autocomplete="off" />
                </div>
              </div>
              <div class="s13-field">
                <label class="s13-label" for="tgPhone">Телефон</label>
                <input id="tgPhone" type="text" class="s13-input" placeholder="+7..." />
              </div>
            </div>
          </details>
          <div class="s13-btn-row">
            <button type="button" id="btnSaveTelegram" class="s13-action-btn">Сохранить</button>
            <button type="button" id="btnTestTelegram" class="s13-action-btn ghost">Проверить связь</button>
            <button type="button" id="btnToggleTelegramModal" class="s13-action-btn ghost">Включить Telegram</button>
          </div>
          <div id="tgSaveMsg" style="font-size:11.5px;color:#34d399;min-height:16px;"></div>
        </div>
      </div>

      <!-- 4. Sticky Footer (Stitch settings.html 1-to-1) -->
      <div class="s13-modal-foot">
        <span class="s13-foot-hint">Esc — закрыть</span>
        <button type="button" id="btnCloseSettingsDone" class="s13-save-primary btn-save-shimmer">
          <span class="material-symbols-outlined s13-ico">check</span>
          <span>Сохранить</span>
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  backdrop.onclick = (e) => { if (e.target === backdrop) closeSettingsModal(); };
  el("closeSettingsBtn").onclick = closeSettingsModal;
  el("btnCloseSettingsDone").onclick = closeSettingsModal;

  backdrop.querySelectorAll(".s13-nav-btn").forEach((btn) => {
    btn.onclick = () => {
      state.settingsTab = btn.dataset.stab;
      syncSettingsTabs();
    };
  });

  backdrop.querySelectorAll(".s13-theme-card").forEach((card) => {
    card.onclick = () => {
      if (state.shadowMode) {
        state.shadowMode = false;
        localStorage.setItem("super13_shadow_mode", "0");
        state.activeRole = "bort";
        applyInterfacePrefs();
        updateShadowToggleUI();
      }
      applyUiTheme(card.dataset.themeOpt);
    };
  });

  el("uiZoomSlider").oninput = (e) => applyUiZoom(e.target.value);
  backdrop.querySelectorAll(".s13-zoom-pill").forEach((pill) => {
    pill.onclick = () => applyUiZoom(pill.dataset.zoom);
  });

  const syncSwitchEl = (btn, val) => {
    if (!btn) return;
    btn.setAttribute("aria-checked", String(Boolean(val)));
    btn.classList.toggle("on", Boolean(val));
  };
  el("prefHexBgSwitch").onclick = () => {
    state.hexBgEnabled = !state.hexBgEnabled;
    localStorage.setItem("super13_hex_bg", state.hexBgEnabled ? "1" : "0");
    syncSwitchEl(el("prefHexBgSwitch"), state.hexBgEnabled);
    applyInterfacePrefs();
  };
  el("prefCoreAnimSwitch").onclick = () => {
    state.coreAnimEnabled = !state.coreAnimEnabled;
    localStorage.setItem("super13_core_anim", state.coreAnimEnabled ? "1" : "0");
    syncSwitchEl(el("prefCoreAnimSwitch"), state.coreAnimEnabled);
    applyInterfacePrefs();
  };
  el("prefShadowDefaultSwitch").onclick = () => {
    state.shadowDefault = !state.shadowDefault;
    localStorage.setItem("super13_shadow_default", state.shadowDefault ? "1" : "0");
    syncSwitchEl(el("prefShadowDefaultSwitch"), state.shadowDefault);
  };

  el("ttsVoiceSelect").onchange = (e) => {
    state.ttsVoice = e.target.value;
    localStorage.setItem("super13_tts_voice", state.ttsVoice);
    if (state.ttsEnabled) {
      stopTtsPlayback();
      enqueueTts("Голосовой профиль обновлён. На связи.", true, true);
    }
  };
  el("ttsPresetSelect").onchange = (e) => {
    const val = e.target.value;
    state.ttsPreset = val;
    localStorage.setItem("super13_tts_preset", val);
    if (MIXER_PRESETS[val]) {
      state.mixer = { ...MIXER_PRESETS[val] };
      delete state.mixer.label;
      saveMixerState();
    }
    syncSettingsUI();
  };
  const bindSlider = (id, key) => {
    el(id).oninput = (e) => {
      state.mixer[key] = parseFloat(e.target.value);
      state.ttsPreset = "custom";
      localStorage.setItem("super13_tts_preset", "custom");
      saveMixerState();
      syncSettingsUI();
    };
  };
  bindSlider("mixRate", "rate");
  bindSlider("mixDetune", "detune");
  bindSlider("mixClarity", "clarity");
  bindSlider("mixMetal", "metal");

  el("btnTestVoice").onclick = () => {
    stopTtsPlayback();
    enqueueTts("Борт на связи. Проверка акустического канала Сверх-13.", true, false);
  };
  el("btnResetAudio").onclick = () => {
    state.ttsPreset = "original";
    localStorage.setItem("super13_tts_preset", "original");
    state.mixer = { ...MIXER_PRESETS.original };
    delete state.mixer.label;
    saveMixerState();
    syncSettingsUI();
  };
  el("btnCopyMixer").onclick = async () => {
    const txt = `rate=${state.mixer.rate.toFixed(2)}, detune=${state.mixer.detune}, clarity=${state.mixer.clarity.toFixed(1)}, metal=${state.mixer.metal}`;
    try {
      await navigator.clipboard.writeText(txt);
      el("btnCopyMixer").textContent = "✓ Скопировано";
      setTimeout(() => { el("btnCopyMixer").textContent = "Копировать цифры"; }, 1400);
    } catch {}
  };
  el("sttModeSelect").onchange = (e) => {
    const val = e.target.value;
    if (val === "google" && !SpeechRecognitionAPI) {
      setComposerHint("GOOGLE WEB SPEECH НЕ ПОДДЕРЖИВАЕТСЯ В ЭТОМ БРАУЗЕРЕ // ВЫБРАН WHISPER");
      setSttMode("local");
      return;
    }
    setSttMode(val);
  };
  el("sttFallbackCheck").onchange = (e) => {
    state.sttAutoFallback = e.target.checked;
    localStorage.setItem("super13_stt_fallback", state.sttAutoFallback ? "1" : "0");
  };
  el("sttVocabInput").oninput = (e) => {
    state.sttVocab = e.target.value;
    localStorage.setItem("super13_stt_vocab", state.sttVocab);
  };
  el("btnPreloadWhisper").onclick = async () => {
    const btn = el("btnPreloadWhisper");
    btn.disabled = true;
    btn.textContent = "⏳ Загрузка...";
    try {
      await fetch("/api/stt/preload", { method: "POST" });
      await pollSystemProgress();
    } catch {}
    setTimeout(() => { btn.disabled = false; btn.textContent = "⬇ Прогреть Whisper"; }, 2000);
  };
  el("btnResetVocab").onclick = () => {
    state.sttVocab = DEFAULT_STT_VOCAB;
    localStorage.setItem("super13_stt_vocab", state.sttVocab);
    syncSettingsUI();
  };
  el("btnSaveDefaultApps").onclick = async () => {
    const msg = el("defAppsSaveMsg");
    if (msg) msg.textContent = "Сохраняю...";
    try {
      const payload = {
        default_apps: {
          music: el("defAppMusic").value.trim() || "Яндекс Музыка",
          browser: el("defAppBrowser").value.trim() || "Google Chrome",
          messenger: el("defAppMessenger").value.trim() || "Telegram",
          vpn: el("defAppVpn").value.trim() || "RedShield VPN",
        },
      };
      const res = await fetch("/api/apps/defaults", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok && msg) {
        msg.textContent = "✓ Сохранено";
        setTimeout(() => { if (msg) msg.textContent = ""; }, 2200);
      }
    } catch {
      if (msg) msg.textContent = "Ошибка";
    }
  };
  el("btnSaveTelegram").onclick = saveTelegramConfig;
  el("btnTestTelegram").onclick = testTelegramConnection;
  el("btnToggleTelegramModal").onclick = toggleTelegramState;

  syncSettingsUI();
}

function saveMixerState() {
  localStorage.setItem("super13_audio_mixer", JSON.stringify(state.mixer));
}

function syncSettingsTabs() {
  const modal = el("s13SettingsModal");
  if (!modal) return;
  modal.querySelectorAll(".s13-nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.stab === state.settingsTab);
  });
  el("settingsPaneInterface")?.classList.toggle("hidden", state.settingsTab !== "interface");
  el("settingsPaneAudio").classList.toggle("hidden", state.settingsTab !== "audio");
  el("settingsPaneEars").classList.toggle("hidden", state.settingsTab !== "ears");
  el("settingsPaneApps")?.classList.toggle("hidden", state.settingsTab !== "apps");
  el("settingsPaneTelegram")?.classList.toggle("hidden", state.settingsTab !== "telegram");
}

function syncSettingsUI() {
  if (!el("s13SettingsModal")) return;
  const voiceSel = el("ttsVoiceSelect");
  if (voiceSel && voiceSel.options.length > 0) voiceSel.value = state.ttsVoice;
  el("ttsPresetSelect").value = state.ttsPreset;
  el("mixRate").value = state.mixer.rate;
  el("valRate").textContent = `${state.mixer.rate.toFixed(2)}x`;
  el("mixDetune").value = state.mixer.detune;
  el("valDetune").textContent = `${state.mixer.detune}`;
  el("mixClarity").value = state.mixer.clarity;
  el("valClarity").textContent = `${state.mixer.clarity >= 0 ? "+" : ""}${state.mixer.clarity.toFixed(1)} дБ`;
  el("mixMetal").value = state.mixer.metal;
  el("valMetal").textContent = `${state.mixer.metal}%`;

  const sttSel = el("sttModeSelect");
  if (!SpeechRecognitionAPI) {
    sttSel.querySelector('option[value="google"]').textContent =
      "Google Web Speech API (недоступно в этом браузере)";
  }
  sttSel.value = state.sttMode;
  el("sttFallbackCheck").checked = state.sttAutoFallback;
  if (document.activeElement !== el("sttVocabInput")) {
    el("sttVocabInput").value = state.sttVocab;
  }
  applyUiTheme(state.uiTheme);
  [["prefHexBgSwitch", state.hexBgEnabled], ["prefCoreAnimSwitch", state.coreAnimEnabled], ["prefShadowDefaultSwitch", state.shadowDefault]].forEach(([id, v]) => {
    const sw = el(id);
    if (sw) { sw.setAttribute("aria-checked", String(Boolean(v))); sw.classList.toggle("on", Boolean(v)); }
  });
  applyUiZoom(localStorage.getItem("super13_ui_zoom") || "1.35");
  syncSettingsTabs();
}

async function openSettingsModal() {
  syncSettingsUI();
  el("s13SettingsModal").classList.remove("hidden");
  refreshTelegramStatus();
  try {
    const rApps = await fetch("/api/apps/defaults", { cache: "no-store" });
    if (rApps.ok) {
      const dApps = (await rApps.json()).default_apps || {};
      if (el("defAppMusic")) el("defAppMusic").value = dApps.music || "Яндекс Музыка";
      if (el("defAppBrowser")) el("defAppBrowser").value = dApps.browser || "Google Chrome";
      if (el("defAppMessenger")) el("defAppMessenger").value = dApps.messenger || "Telegram";
      if (el("defAppVpn")) el("defAppVpn").value = dApps.vpn || "RedShield VPN";
    }
  } catch {}
  try {
    const res = await fetch("/api/stt/status", { cache: "no-store" });
    if (res.ok) {
      const info = await res.json();
      state.sttModelName = info.model || state.sttModelName;
      updateEarsToggleUI();
      const box = el("sttStatusBox");
      if (box) {
        const readyLabel = info.loaded
          ? "✓ загружена в RAM и готова"
          : info.loading
            ? "⏳ скачивается / загружается прямо сейчас..."
            : "ожидает первого запуска (или нажми кнопку выше, чтобы скачать заранее)";
        box.innerHTML =
          `<strong>Локальный резерв:</strong> faster-whisper <code>${state.sttModelName}</code> • CPU int8 • 0 МБ VRAM.<br/>` +
          `Статус: ${readyLabel}.`;
      }
    }
  } catch {}
}

function closeSettingsModal() {
  const modal = el("s13SettingsModal");
  if (modal) modal.classList.add("hidden");
}

function populateVoices(voices) {
  const select = el("ttsVoiceSelect");
  if (!select) return;
  const list = voices && voices.length ? voices : [
    { id: "silero:kseniya", label: "Ксения • Костюм (Офлайн CPU)" },
    { id: "edge:ru-RU-DmitryNeural", label: "Дмитрий • Онлайн (Муж.)" },
    { id: "edge:ru-RU-SvetlanaNeural", label: "Светлана • Онлайн (Жен.)" },
  ];
  select.innerHTML = "";
  list.forEach((v) => {
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = v.label;
    select.appendChild(opt);
  });
  if (list.some((v) => v.id === state.ttsVoice)) {
    select.value = state.ttsVoice;
  } else {
    state.ttsVoice = DEFAULT_TTS_VOICE;
    localStorage.setItem("super13_tts_voice", state.ttsVoice);
    select.value = state.ttsVoice;
  }
}

function getTtsAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!state.ttsAudioCtx || state.ttsAudioCtx.state === "closed") {
    state.ttsAudioCtx = new AudioCtx();
  }
  if (state.ttsAudioCtx.state === "suspended") {
    state.ttsAudioCtx.resume().catch(() => {});
  }
  return state.ttsAudioCtx;
}

function stopTtsPlayback() {
  state.ttsGen += 1;
  state.ttsQueue = [];
  state.ttsPlaying = false;
  state.ttsControllers.forEach((c) => { try { c.abort(); } catch {} });
  state.ttsControllers = [];
  if (state.ttsSourceNode) {
    try {
      state.ttsSourceNode.onended = null;
      state.ttsSourceNode.stop();
      state.ttsSourceNode.disconnect();
    } catch {}
    state.ttsSourceNode = null;
  }
  if (state.ttsAudio) {
    state.ttsAudio.pause();
    state.ttsAudio.currentTime = 0;
    state.ttsAudio = null;
  }
  if (state.ttsAudioUrl) {
    URL.revokeObjectURL(state.ttsAudioUrl);
    state.ttsAudioUrl = null;
  }
  updateTtsToggleUI(false);
  if (!state.isRecording && !state.isTranscribing) {
    setComposerHint(defaultIdleHint());
  }
}

async function playTtsBlobWithDsp(blob, voiceUsed, myGen) {
  const m = state.mixer;
  const isClean = Math.abs(m.detune) < 1 && Math.abs(m.clarity) < 0.05 && m.metal < 1;

  try {
    const ctx = getTtsAudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    const arrayBuf = await blob.arrayBuffer();
    if (state.ttsGen !== myGen) return;
    const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
    if (state.ttsGen !== myGen) return;

    await new Promise((resolve) => {
      if (state.ttsGen !== myGen) return resolve();

      const source = ctx.createBufferSource();
      source.buffer = audioBuf;
      source.playbackRate.value = m.rate || 1.0;
      source.detune.value = m.detune || 0;
      state.ttsSourceNode = source;

      const nodesToDisconnect = [source];

      if (isClean) {
        source.connect(ctx.destination);
      } else {
        const presence = ctx.createBiquadFilter();
        presence.type = "peaking";
        presence.frequency.value = m.clarity >= 0 ? 2800 : 3400;
        presence.Q.value = 1.3;
        presence.gain.value = m.clarity;

        const warmth = ctx.createBiquadFilter();
        warmth.type = "lowshelf";
        warmth.frequency.value = 220;
        warmth.gain.value = m.clarity < 0 ? Math.min(3.5, Math.abs(m.clarity)) : 0;

        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 16;
        comp.ratio.value = 3.2;
        comp.attack.value = 0.008;
        comp.release.value = 0.14;

        source.connect(presence);
        presence.connect(warmth);

        if (m.metal >= 1) {
          const metalFrac = Math.min(1, m.metal / 100);
          const dryGain = ctx.createGain();
          dryGain.gain.value = 1.0 - metalFrac * 0.15;

          const delay = ctx.createDelay(0.1);
          delay.delayTime.value = 0.017;

          const metalBp = ctx.createBiquadFilter();
          metalBp.type = "bandpass";
          metalBp.frequency.value = 1850;
          metalBp.Q.value = 1.2;

          const feedback = ctx.createGain();
          feedback.gain.value = 0.1 + metalFrac * 0.24;

          const wetGain = ctx.createGain();
          wetGain.gain.value = metalFrac * 0.32;

          warmth.connect(dryGain);
          dryGain.connect(comp);

          warmth.connect(delay);
          delay.connect(metalBp);
          metalBp.connect(feedback);
          feedback.connect(delay);
          metalBp.connect(wetGain);
          wetGain.connect(comp);

          nodesToDisconnect.push(dryGain, delay, metalBp, feedback, wetGain);
        } else {
          warmth.connect(comp);
        }

        const outGain = ctx.createGain();
        outGain.gain.value = 1.06;
        comp.connect(outGain);
        outGain.connect(ctx.destination);
        nodesToDisconnect.push(presence, warmth, comp, outGain);
      }

      source.onended = () => {
        if (state.ttsSourceNode === source) state.ttsSourceNode = null;
        nodesToDisconnect.forEach((n) => { try { n.disconnect(); } catch {} });
        resolve();
      };

      updateTtsToggleUI(true);
      setComposerHint("АКУСТИЧЕСКИЙ ВЫВОД АКТИВЕН // НАЖМИ [ ■ СТОП ] ЧТОБЫ ПРЕРВАТЬ");
      source.start(0);
    });
  } catch {
    await new Promise((resolve) => {
      if (state.ttsGen !== myGen) return resolve();
      const url = URL.createObjectURL(blob);
      state.ttsAudioUrl = url;
      const audio = new Audio(url);
      audio.playbackRate = m.rate || 1.0;
      state.ttsAudio = audio;
      const finish = () => {
        if (state.ttsAudio === audio) state.ttsAudio = null;
        if (state.ttsAudioUrl === url) {
          URL.revokeObjectURL(url);
          state.ttsAudioUrl = null;
        }
        resolve();
      };
      audio.onplay = () => {
        updateTtsToggleUI(true);
        setComposerHint("АКУСТИЧЕСКИЙ ВЫВОД АКТИВЕН // НАЖМИ [ ■ СТОП ] ЧТОБЫ ПРЕРВАТЬ");
      };
      audio.onended = finish;
      audio.onerror = finish;
      audio.play().catch(finish);
    });
  }
}

function enqueueTts(sentence, force = false, forceOnlineCheck = false) {
  const clean = (sentence || "").trim();
  if (!clean || (!state.ttsEnabled && !force)) return;

  const gen = state.ttsGen;
  const controller = new AbortController();
  state.ttsControllers.push(controller);

  const fetchPromise = fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: clean,
      voice: state.ttsVoice,
      force_online_check: forceOnlineCheck,
    }),
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || res.status === 204) return null;
      const voiceUsed = res.headers.get("X-TTS-Voice-Used") || state.ttsVoice;
      if (res.headers.get("X-TTS-Fallback") === "1") {
        state.ttsVoice = DEFAULT_TTS_VOICE;
        syncSettingsUI();
      }
      const blob = await res.blob();
      return { blob, voiceUsed };
    })
    .catch(() => null);

  state.ttsQueue.push({ gen, fetchPromise });
  if (!state.ttsPlaying) drainTtsQueue();
}

async function drainTtsQueue() {
  if (state.ttsPlaying) return;
  state.ttsPlaying = true;
  const myGen = state.ttsGen;

  while (state.ttsQueue.length > 0 && state.ttsGen === myGen) {
    const item = state.ttsQueue.shift();
    if (!item || item.gen !== myGen) continue;
    const result = await item.fetchPromise;
    if (!result || !result.blob || state.ttsGen !== myGen) continue;
    await playTtsBlobWithDsp(result.blob, result.voiceUsed, myGen);
  }

  if (state.ttsGen === myGen) {
    state.ttsPlaying = false;
    updateTtsToggleUI(false);
    if (!state.isRecording && !state.isTranscribing) {
      setComposerHint(defaultIdleHint());
    }
    if (state.handsFreeEnabled && !state.handsFreeRec && !state.isRecording) {
      setTimeout(() => { if (state.handsFreeEnabled && !state.isRecording) startHandsFreeListener(); }, 250);
    }
  }
}

function normalizeVoiceTerms(text) {
  let out = (text || "").trim();
  if (!out) return "";

  const rules = [
    [/\bсверх[\s-]?13\b/gi, "Сверх-13"],
    [/\bсверх\s+тринадцат[ььяи]\b/gi, "Сверх-13"],
    [/\b(?:лм|эл\s*эм|lm)\s*студи[ояию]\b/gi, "LM Studio"],
    [/\b(?:комфи|comfy)\s*(?:юай|ю\s*ай|уай|ай|ui)\b/gi, "ComfyUI"],
    [/\bсилеро\b/gi, "Silero"],
    [/\bвисп[еэ]р\b/gi, "Whisper"],
    [/\bв\s*рам\b/gi, "VRAM"],
  ];
  for (const [pattern, replacement] of rules) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, " ").trim();
}

/* === Локальная голосовая диктовка (CPU Whisper) прямо в поля промпта «Фото» и «Видео» === */
async function togglePromptDictation(textareaId, btnId, statusId) {
  const btn = el(btnId);
  const ta = el(textareaId);
  const st = statusId ? el(statusId) : null;
  if (!btn || !ta) return;

  // Если уже идёт запись на этой кнопке — останавливаем и декодируем
  if (state.promptRecActive && state.promptRecBtnId === btnId) {
    state.promptRecActive = false;
    if (state.promptRecTimer) {
      clearInterval(state.promptRecTimer);
      state.promptRecTimer = null;
    }
    btn.classList.remove("recording");
    btn.classList.add("decoding");
    btn.textContent = (btn.id === "btnPhotoMic") ? "⏳" : "⏳ Расшифровка...";
    if (state.promptRecRecorder && state.promptRecRecorder.state !== "inactive") {
      state.promptRecRecorder.stop();
    }
    return;
  }

  // Защита от конфликта микрофона (если идёт запись в чате или в другой вкладке)
  if (state.isRecording || state.isTranscribing || state.promptRecActive) {
    if (st) st.textContent = "Микрофон уже занят другой записью — сначала останови её.";
    return;
  }

  stopTtsPlayback();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.promptRecStream = stream;
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    const recorder = new MediaRecorder(stream, { mimeType });
    state.promptRecRecorder = recorder;
    state.promptRecChunks = [];
    state.promptRecActive = true;
    state.promptRecTargetId = textareaId;
    state.promptRecBtnId = btnId;
    state.promptRecStartTs = Date.now();

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) state.promptRecChunks.push(e.data);
    };

    recorder.onstop = async () => {
      if (state.promptRecStream) {
        state.promptRecStream.getTracks().forEach((t) => t.stop());
        state.promptRecStream = null;
      }
      const blob = new Blob(state.promptRecChunks, { type: mimeType });
      state.promptRecChunks = [];
      try {
        pollSystemProgress();
        const form = new FormData();
        form.append("audio", blob, "prompt_voice.webm");
        if (state.sttVocab && state.sttVocab.trim()) {
          form.append("vocab", state.sttVocab.trim());
        }
        const res = await fetch("/api/stt", { method: "POST", body: form });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Ошибка STT");
        const clean = normalizeVoiceTerms(data.text || "");
        if (clean) {
          const prev = ta.value.trim();
          ta.value = prev ? `${prev} ${clean}` : clean;
          ta.focus();
          if (st) st.textContent = "Текст вставлен в поле промпта (генерация не запущена).";
        } else if (st) {
          st.textContent = "Сигнал пуст — попробуй сказать чуть громче.";
        }
      } catch (err) {
        if (st) st.textContent = "Ошибка диктовки: " + err.message;
      } finally {
        btn.classList.remove("recording", "decoding");
        btn.textContent = (btn.id === "btnPhotoMic") ? "🎤" : "🎤 Надиктовать";
        state.promptRecTargetId = null;
        state.promptRecBtnId = null;
        state.promptRecRecorder = null;
      }
    };

    recorder.start();
    btn.classList.add("recording");
    btn.textContent = (btn.id === "btnPhotoMic") ? "⏹" : "⏹ Стоп 0:00";
    if (st) st.textContent = "Слушаю (локальный Whisper CPU)... Нажми «⏹ Стоп», когда закончишь.";
    state.promptRecTimer = setInterval(() => {
      if (state.promptRecActive && state.promptRecBtnId === btnId) {
        btn.textContent = (btn.id === "btnPhotoMic") ? "⏹" : `⏹ Стоп ${formatTimer(Date.now() - state.promptRecStartTs)}`;
      }
    }, 250);
  } catch {
    if (st) st.textContent = "Нет доступа к микрофону — проверь разрешения браузера.";
  }
}

function mountHandsFreeIndicator() {
  const form = el("chatForm");
  if (!form || el("handsFreeLivePill")) return;
  const pill = document.createElement("div");
  pill.id = "handsFreeLivePill";
  pill.className = "hf-live-pill hidden";
  pill.innerHTML = `
    <span class="hf-live-dot"></span>
    <span id="handsFreeLiveText" class="hf-live-text">СВОБОДНЫЕ РУКИ: СЛУШАЮ ПОЗЫВНОЙ («Борт» / «Тринадцатый» / «Джарвис»)</span>
  `;
  form.insertBefore(pill, form.firstChild);
}

function setHandsFreeVisual(active, statusText = null, triggered = false) {
  mountHandsFreeIndicator();
  const pill = el("handsFreeLivePill");
  const txt = el("handsFreeLiveText");
  const comp = document.querySelector("#chatForm .composer");
  if (!pill || !comp) return;

  if (!active) {
    pill.classList.add("hidden");
    pill.classList.remove("triggered");
    comp.classList.remove("hands-free-listening", "hands-free-triggered");
    return;
  }

  pill.classList.remove("hidden");
  comp.classList.add("hands-free-listening");
  pill.classList.toggle("triggered", Boolean(triggered));
  comp.classList.toggle("hands-free-triggered", Boolean(triggered));
  if (txt) {
    txt.textContent = statusText || "СВОБОДНЫЕ РУКИ: СЛУШАЮ ПОЗЫВНОЙ («Борт» / «Тринадцатый» / «Джарвис»)";
  }
}

function mountVoiceLiveBar() {
  mountHandsFreeIndicator();
  const form = el("chatForm");
  if (!form || el("voiceLiveBar")) return;

  const bar = document.createElement("div");
  bar.id = "voiceLiveBar";
  bar.className = "voice-live-bar hidden";
  bar.innerHTML = `
    <div id="voiceLiveStatus" class="voice-live-status">
      <span class="voice-rec-dot"></span>
      <span id="voiceStatusText">АКУСТИКА 0:00</span>
    </div>
    <canvas id="voiceWaveCanvas" class="voice-wave-canvas"></canvas>
    <div id="voiceLiveActions" class="voice-live-actions">
      <button type="button" id="voiceCancelBtn" class="voice-cancel-btn" title="Отменить запись (Esc)">✕ Отмена</button>
      <button type="button" id="voiceDoneBtn" class="voice-send-btn" title="Отправить голос (Enter)">Отправить ↑</button>
    </div>
  `;
  form.appendChild(bar);
}

function setComposerVoiceMode(mode, customStatus = null) {
  const form = el("chatForm");
  const voiceBtn = el("voiceStubBtn");
  const input = el("chatInput");
  const sendBtn = el("sendBtn");
  const liveBar = el("voiceLiveBar");
  const statusPill = el("voiceLiveStatus");
  const statusText = el("voiceStatusText");
  const actions = el("voiceLiveActions");

  form.classList.remove("voice-active", "voice-processing");

  if (mode === "idle") {
    if (state.handsFreeEnabled && !state.handsFreeRec) {
      setTimeout(() => { if (state.handsFreeEnabled && !state.isRecording) startHandsFreeListener(); }, 350);
    }
    voiceBtn.classList.remove("hidden");
    input.classList.remove("hidden");
    sendBtn.classList.remove("hidden");
    liveBar.classList.add("hidden");
    statusPill.classList.remove("processing");
    actions.classList.remove("hidden");
    setComposerHint(defaultIdleHint());
  } else if (mode === "recording") {
    form.classList.add("voice-active");
    voiceBtn.classList.add("hidden");
    input.classList.add("hidden");
    sendBtn.classList.add("hidden");
    liveBar.classList.remove("hidden");
    statusPill.classList.remove("processing");
    actions.classList.remove("hidden");
    const prefix = state.sttMode === "google" ? "GOOGLE" : "WHISPER";
    statusText.textContent = `${prefix} 0:00`;
    setComposerHint(`${prefix} СЛУШАЕТ // ENTER — ПЕРЕДАТЬ, ESC — СБРОС`);
  } else if (mode === "processing") {
    form.classList.add("voice-processing");
    voiceBtn.classList.add("hidden");
    input.classList.add("hidden");
    sendBtn.classList.add("hidden");
    liveBar.classList.remove("hidden");
    statusPill.classList.add("processing");
    actions.classList.add("hidden");
    statusText.textContent = customStatus || "ДЕКОДИРУЮ...";
    setComposerHint(
      customStatus
        ? `${customStatus} // FASTER-WHISPER (${state.sttModelName.toUpperCase()}, CPU)`
        : `ДЕКОДИРОВАНИЕ НА CPU (FASTER-WHISPER ${state.sttModelName.toUpperCase()})...`
    );
  }
}

function formatTimer(ms) {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function startLiveWaveform(stream) {
  stopLiveWaveform();
  const canvas = el("voiceWaveCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  state.audioCtx = new AudioCtx();
  const source = state.audioCtx.createMediaStreamSource(stream);
  state.analyser = state.audioCtx.createAnalyser();
  state.analyser.fftSize = 256;
  state.analyser.smoothingTimeConstant = 0.78;
  source.connect(state.analyser);

  const timeData = new Uint8Array(state.analyser.fftSize);
  const freqData = new Uint8Array(state.analyser.frequencyBinCount);
  const barCount = 45; // нечётное — симметрия относительно центра
  const smoothBars = new Float32Array(barCount).fill(0.08);
  let phase = 0;

  const render = () => {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(140, Math.floor(rect.width));
    const h = Math.max(32, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    let rms = 0.08;
    if (state.analyser && state.isRecording) {
      state.analyser.getByteTimeDomainData(timeData);
      state.analyser.getByteFrequencyData(freqData);
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i++) {
        const v = (timeData[i] - 128) / 128;
        sumSq += v * v;
      }
      rms = Math.min(1.0, Math.sqrt(sumSq / timeData.length) * 5.2);
    } else if (state.isTranscribing) {
      rms = 0.42 + 0.18 * Math.sin(performance.now() * 0.008);
    }
    phase += state.isRecording ? 0.14 : 0.18;

    const midY = h / 2;
    const midIdx = (barCount - 1) / 2;
    const stepX = w / barCount;
    const barW = Math.max(2, Math.min(3.5, stepX * 0.52));
    const maxBarH = h * 0.86;

    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.0, "rgba(46, 230, 197, 0.25)");
    grad.addColorStop(0.25, "#2ee6c5");
    grad.addColorStop(0.5, state.isTranscribing ? "#a855f7" : "#56f0ff");
    grad.addColorStop(0.75, "#2ee6c5");
    grad.addColorStop(1.0, "rgba(46, 230, 197, 0.25)");

    ctx.save();
    ctx.fillStyle = grad;
    ctx.shadowColor = state.isTranscribing ? "#a855f7" : "#2ee6c5";
    ctx.shadowBlur = 10;

    for (let i = 0; i < barCount; i++) {
      const distNorm = Math.abs(i - midIdx) / midIdx; // 0 в центре, 1 по краям
      const envelope = Math.pow(1 - distNorm * 0.88, 1.35);
      let energy = 0.09;
      if (state.analyser && state.isRecording) {
        const bin = Math.min(freqData.length - 1, Math.floor(distNorm * 28) + 2);
        const fVal = (freqData[bin] || 0) / 255;
        const ripple = 0.55 + 0.45 * Math.abs(Math.sin(i * 0.55 - phase));
        energy = Math.min(1.0, (0.08 + rms * 0.72 + fVal * 0.65) * envelope * ripple);
      } else {
        const wave = 0.3 + 0.7 * Math.abs(Math.sin(i * 0.45 - phase));
        energy = Math.min(1.0, rms * envelope * wave);
      }
      const lerp = energy > smoothBars[i] ? 0.38 : 0.16;
      smoothBars[i] += (energy - smoothBars[i]) * lerp;

      const bh = Math.max(3, smoothBars[i] * maxBarH);
      const x = i * stepX + (stepX - barW) / 2;
      const y = midY - bh / 2;
      const r = barW / 2;

      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(x, y, barW, bh, r);
      } else {
        ctx.rect(x, y, barW, bh);
      }
      ctx.fill();
    }
    ctx.restore();

    if (state.isRecording || state.isTranscribing) {
      state.waveRafId = requestAnimationFrame(render);
    }
  };

  state.waveRafId = requestAnimationFrame(render);
}

function stopLiveWaveform(keepForProcessing = false) {
  if (!keepForProcessing && state.waveRafId) {
    cancelAnimationFrame(state.waveRafId);
    state.waveRafId = null;
  }
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
    state.analyser = null;
  }
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

function startGoogleSpeechRecognition() {
  state.speechFinalText = "";
  state.speechInterimText = "";
  state.speechError = null;
  state.speechEndedPromise = new Promise((resolve) => {
    state.speechEndedResolve = resolve;
  });

  if (!SpeechRecognitionAPI) {
    state.speechError = "unsupported";
    if (state.speechEndedResolve) state.speechEndedResolve();
    return;
  }

  try {
    const rec = new SpeechRecognitionAPI();
    rec.lang = "ru-RU";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      let finals = "";
      let interims = "";
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const part = res[0]?.transcript || "";
        if (res.isFinal) finals += part + " ";
        else interims += part + " ";
      }
      state.speechFinalText = finals.trim();
      state.speechInterimText = interims.trim();
      const preview = `${state.speechFinalText} ${state.speechInterimText}`.trim();
      if (preview && state.isRecording) {
        const tail = preview.length > 76 ? "…" + preview.slice(-76) : preview;
        setComposerHint(`GOOGLE LIVE: ${tail}`);
      }
    };

    rec.onerror = (e) => { state.speechError = e.error || "error"; };
    rec.onend = () => {
      if (state.speechEndedResolve) {
        state.speechEndedResolve();
        state.speechEndedResolve = null;
      }
    };

    state.speechRec = rec;
    rec.start();
  } catch {
    state.speechError = "start_failed";
    if (state.speechEndedResolve) {
      state.speechEndedResolve();
      state.speechEndedResolve = null;
    }
  }
}

function stopGoogleSpeechRecognition(abort = false) {
  if (!state.speechRec) return;
  try {
    if (abort) state.speechRec.abort();
    else state.speechRec.stop();
  } catch {}
  state.speechRec = null;
}

async function startVoiceRecording() {
  if (state.isRecording || state.isTranscribing || state.isStreaming || state.promptRecActive) return;
  stopHandsFreeListener(false);
  stopTtsPlayback();

  const useGoogle = state.sttMode === "google" && Boolean(SpeechRecognitionAPI);

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.mediaStream = stream;
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    state.mediaRecorder = new MediaRecorder(stream, { mimeType });
    state.audioChunks = [];
    state.cancelRecording = false;

    state.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) state.audioChunks.push(e.data);
    };

    state.mediaRecorder.onstop = async () => {
      if (state.mediaStream) {
        state.mediaStream.getTracks().forEach((t) => t.stop());
        state.mediaStream = null;
      }
      if (state.cancelRecording) {
        stopLiveWaveform(false);
        setComposerVoiceMode("idle");
        return;
      }

      const blob = new Blob(state.audioChunks, { type: mimeType });

      if (useGoogle) {
        if (state.speechEndedPromise) {
          await Promise.race([
            state.speechEndedPromise,
            new Promise((r) => setTimeout(r, 350)),
          ]);
        }
        const rawGoogle = `${state.speechFinalText} ${state.speechInterimText}`.trim();
        const cleanedGoogle = normalizeVoiceTerms(rawGoogle);

        if (cleanedGoogle) {
          state.isTranscribing = false;
          stopLiveWaveform(false);
          setComposerVoiceMode("idle");
          el("chatInput").value = cleanedGoogle;
          el("chatForm").requestSubmit();
          return;
        }

        if (state.sttAutoFallback && blob.size > 0) {
          setComposerVoiceMode("processing", "РЕЗЕРВ WHISPER...");
          await sendAudioForSTT(blob);
          return;
        }

        state.isTranscribing = false;
        stopLiveWaveform(false);
        setComposerVoiceMode("idle");
        setComposerHint(
          state.speechError
            ? `GOOGLE STT: ${state.speechError} // ВКЛЮЧИ АВТОРЕЗЕРВ ИЛИ WHISPER`
            : "СИГНАЛ ПУСТ // ПОПРОБУЙ СКАЗАТЬ ГРОМЧЕ"
        );
        return;
      }

      await sendAudioForSTT(blob);
    };

    state.mediaRecorder.start();
    if (useGoogle) startGoogleSpeechRecognition();

    state.isRecording = true;
    state.recStartTs = Date.now();
    setComposerVoiceMode("recording");
    startLiveWaveform(stream);

    const prefix = useGoogle ? "GOOGLE" : "WHISPER";
    state.timerInterval = setInterval(() => {
      const statusText = el("voiceStatusText");
      if (statusText && state.isRecording) {
        statusText.textContent = `${prefix} ${formatTimer(Date.now() - state.recStartTs)}`;
      }
    }, 250);
  } catch {
    setComposerVoiceMode("idle");
    setComposerHint("НЕТ ДОСТУПА К МИКРОФОНУ // РАЗРЕШИ МИКРОФОН В БРАУЗЕРЕ");
  }
}

function finishVoiceRecording(cancel = false) {
  if (!state.isRecording) return;
  state.cancelRecording = cancel;
  state.isRecording = false;

  stopGoogleSpeechRecognition(cancel);

  if (!cancel) {
    state.isTranscribing = true;
    stopLiveWaveform(true);
    setComposerVoiceMode(
      "processing",
      state.sttMode === "google" ? "ФИНАЛИЗАЦИЯ..." : "ДЕКОДИРУЮ..."
    );
  } else {
    stopLiveWaveform(false);
  }
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    state.mediaRecorder.stop();
  }
}

async function sendAudioForSTT(blob) {
  state.isTranscribing = true;
  pollSystemProgress();

  try {
    const form = new FormData();
    form.append("audio", blob, "voice.webm");
    if (state.sttVocab && state.sttVocab.trim()) {
      form.append("vocab", state.sttVocab.trim());
    }
    const res = await fetch("/api/stt", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Ошибка STT");
    if (data.model) {
      state.sttModelName = data.model;
      updateEarsToggleUI();
    }
    const text = normalizeVoiceTerms(data.text || "");
    state.isTranscribing = false;
    stopLiveWaveform(false);
    setComposerVoiceMode("idle");

    if (text) {
      el("chatInput").value = text;
      el("chatForm").requestSubmit();
    } else {
      setComposerHint("СИГНАЛ ПУСТ // ПОПРОБУЙ СКАЗАТЬ ГРОМЧЕ");
    }
  } catch (err) {
    state.isTranscribing = false;
    stopLiveWaveform(false);
    setComposerVoiceMode("idle");
    setComposerHint("СБОЙ ДЕКОДИРОВАНИЯ: " + err.message);
  }
}

async function loadConfig() {
  const res = await fetch("/api/config", { cache: "no-store" });
  state.config = await res.json();
  el("platformTitle").textContent = (state.config.platform || "СВЕРХ-13").toUpperCase();
  el("versionPill").textContent = state.config.version || "1.8.0-VIDEO-MIC";
  el("callsignLabel").textContent = state.config.callsign || "Борт";
  el("welcomeCallsign").textContent = state.config.callsign || "Борт";
  el("roadmapBody").textContent = state.config.roadmap || "Дорожная карта пуста.";
  if (state.config.stt_model) {
    state.sttModelName = state.config.stt_model;
    updateEarsToggleUI();
  }
  renderRoles();
  populateVoices(state.config.voices);
  syncSettingsUI();
}

function renderRoles() {
  const wrap = document.querySelector(".role-dock-wrap");
  if (wrap) wrap.style.display = "none";
  const bar = el("roleBar");
  if (!bar) return;
  bar.innerHTML = "";
  return;
  (state.config.roles || []).forEach((role, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "role-segment" + (role.id === state.activeRole ? " active" : "");
    btn.innerHTML = `
      <span class="role-code">[ <span class="role-num">${num}</span>${role.name.toUpperCase()} ]</span>
      <span class="role-badge">${role.badge}</span>
    `;
    btn.title = role.description;
    btn.onclick = () => {
      state.activeRole = role.id;
      renderRoles();
    };
    bar.appendChild(btn);
  });
}

async function checkHealth() {
  const badge = el("lmStatusBadge");
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    const data = await res.json();
    if (data.lm_studio === "online") {
      const models = data.loaded_models || [];
      badge.className = "tele-pill pill-bracket online";
      if (models.length > 0) {
        const shortName = String(models[0]).split("/").pop();
        const clipped = shortName.length > 26 ? shortName.slice(0, 25) + "…" : shortName;
        badge.textContent = `● ${clipped}`;
        badge.title = `Активная модель в LM Studio: ${models.join(", ")}`;
      } else {
        badge.textContent = "● LM Studio (сон)";
        badge.title = "Модель выгружена для экономии VRAM — загрузится автоматически при запросе";
      }
    } else {
      badge.className = "tele-pill pill-bracket offline";
      badge.textContent = "● LM Studio (офлайн)";
    }
  } catch {
    badge.className = "tele-pill pill-bracket offline";
    badge.textContent = "● Сервер недоступен";
  }
}

async function refreshHistory() {
  const res = await fetch("/api/history", { cache: "no-store" });
  const data = await res.json();
  const list = el("historyList");
  list.innerHTML = "";
  (data.sessions || []).forEach((s, idx) => {
    const item = document.createElement("div");
    item.className = "history-item" + (s.id === state.sessionId ? " active" : "");
    const title = document.createElement("span");
    title.className = "history-item-title";
    const num = String(idx + 1).padStart(2, "0");
    title.textContent = `${num} // ${s.title}`;
    const del = document.createElement("button");
    del.className = "icon-btn";
    del.textContent = "✕";
    del.title = "Удалить сеанс";
    del.onclick = async (e) => {
      e.stopPropagation();
      await fetch(`/api/history/${s.id}`, { method: "DELETE" });
      if (state.sessionId === s.id) startNewChat();
      refreshHistory();
    };
    item.append(title, del);
    item.onclick = () => loadSession(s.id);
    list.appendChild(item);
  });
}

function updateCoreVisibility(hasMessages) {
  const core = el("quantumCoreWrap");
  if (!core) return;
  if (hasMessages) core.classList.add("dimmed");
  else core.classList.remove("dimmed");
}

async function loadSession(id) {
  stopTtsPlayback();
  const res = await fetch(`/api/history/${id}`, { cache: "no-store" });
  if (!res.ok) return;
  const session = await res.json();
  state.sessionId = session.id;
  state.activeRole = session.role || "bort";
  renderRoles();
  const feed = el("chatFeed");
  feed.innerHTML = "";
  const msgs = session.messages || [];
  msgs.forEach((m) => appendMessage(m.sender, m.text, m.role, { ts: m.ts }));
  updateCoreVisibility(msgs.length > 0);
  refreshHistory();
}

function startNewChat() {
  stopTtsPlayback();
  state.sessionId = null;
  el("chatFeed").innerHTML = "";
  updateCoreVisibility(false);
  refreshHistory();
}

function getRoleName(roleId) {
  const found = (state.config?.roles || []).find((r) => r.id === roleId);
  return found ? found.name : state.config?.callsign || "Борт";
}

function stripHandsTagClient(text) {
  return String(text || "").replace(/\[\s*\[\s*HANDS\s*:[\s\S]*?\]\s*\]/gi, "").trim();
}

function formatMsgTime(tsSec) {
  const d = tsSec ? new Date(tsSec * 1000) : new Date();
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function appendMessage(sender, text, roleId = state.activeRole, metaInfo = {}) {
  updateCoreVisibility(true);
  const feed = el("chatFeed");

  const div = document.createElement("div");
  div.className = `msg ${sender}`;
  const body = document.createElement("div");
  body.textContent = sender === "assistant" ? stripHandsTagClient(text) : text;

  if (sender === "assistant") {
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.style.display = "flex";
    meta.style.justifyContent = "space-between";
    meta.style.alignItems = "center";

    const nameSpan = document.createElement("span");
    nameSpan.textContent = getRoleName(roleId);

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.textContent = "▶";
    playBtn.title = "Послушать сообщение";
    playBtn.style.cssText = "background:transparent;border:1px solid rgba(46,230,197,0.3);color:#2ee6c5;border-radius:4px;padding:1px 6px;font-size:10px;cursor:pointer;";
    playBtn.onclick = () => {
      stopTtsPlayback();
      enqueueTts(body.textContent, true);
    };

    meta.append(nameSpan, playBtn);
    div.appendChild(meta);
  }

  div.appendChild(body);

  const footer = document.createElement("div");
  footer.className = "msg-footer";

  if (sender === "assistant") {
    const latSpan = document.createElement("span");
    latSpan.className = "msg-latency hidden";
    if (metaInfo.latencyText) {
      latSpan.textContent = metaInfo.latencyText;
      latSpan.classList.remove("hidden");
    }
    footer.appendChild(latSpan);
    body._latencyEl = latSpan;
  }

  const timeSpan = document.createElement("span");
  timeSpan.className = "msg-time";
  timeSpan.textContent = formatMsgTime(metaInfo.ts);
  footer.appendChild(timeSpan);
  body._timeEl = timeSpan;

  div.appendChild(footer);
  feed.appendChild(div);
  feed.scrollTop = feed.scrollHeight;
  return body;
}

function stopActiveStream() {
  if (state.chatAbortController) {
    try { state.chatAbortController.abort(); } catch {}
    state.chatAbortController = null;
  }
}

async function streamPrompt({ message, mode = "chat", imageDataUrl = null, targetEl = null }) {
  if (state.isStreaming) return;
  stopTtsPlayback();
  state.isStreaming = true;
  const abortCtrl = new AbortController();
  state.chatAbortController = abortCtrl;
  const sendBtn = el("sendBtn");
  if (mode === "chat" && sendBtn) {
    sendBtn.disabled = false;
    sendBtn.innerHTML = "■ Стоп";
    sendBtn.classList.add("s13-btn-danger");
  } else if (sendBtn) {
    sendBtn.disabled = true;
  }
  el("runInspectBtn").disabled = true;

  const replyRole = mode === "inspect" ? "quartz" : (state.shadowMode ? "shadow" : "bort");
  const reqStartMs = performance.now();
  let firstTokenSec = null;
  let ttsBuf = "";
  let inCodeBlock = false;

  const flushCompleteSentences = () => {
    if (mode !== "chat" || !state.ttsEnabled) return;
    if (ttsBuf.includes("```")) {
      const parts = ttsBuf.split("```");
      for (let i = 0; i < parts.length - 1; i++) {
        if (!inCodeBlock && parts[i].trim()) enqueueTts(parts[i]);
        inCodeBlock = !inCodeBlock;
      }
      ttsBuf = parts[parts.length - 1];
      return;
    }
    if (inCodeBlock) return;

    let guard = 0;
    while (guard < 6) {
      guard += 1;
      const match = ttsBuf.match(/^([\s\S]*?(?:[.!?…](?=\s|$)|\n+))([\s\S]*)$/);
      if (!match) break;
      const chunk = match[1].trim();
      ttsBuf = match[2];
      if (chunk.length >= 4) enqueueTts(chunk);
    }
  };

  try {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: abortCtrl.signal,
      body: JSON.stringify({
        session_id: mode === "chat" ? state.sessionId : null,
        role: replyRole,
        mode,
        message,
        image_data_url: imageDataUrl,
      }),
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let acc = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";
      for (const part of parts) {
        if (!part.startsWith("data:")) continue;
        const evt = JSON.parse(part.slice(5).trim());
        if (evt.type === "meta" && mode === "chat") {
          state.sessionId = evt.session_id;
        } else if (evt.type === "voice_cue") {
          if (mode === "chat" && state.ttsEnabled && evt.text) enqueueTts(evt.text);
        } else if (evt.type === "status") {
          if (targetEl && !acc) targetEl.textContent = evt.text;
          el("chatFeed").scrollTop = el("chatFeed").scrollHeight;
        } else if (evt.type === "delta") {
          if (firstTokenSec === null) {
            firstTokenSec = (performance.now() - reqStartMs) / 1000;
            if (targetEl && targetEl._latencyEl) {
              targetEl._latencyEl.textContent = `⚡ ${firstTokenSec.toFixed(1)} сек...`;
              targetEl._latencyEl.classList.remove("hidden");
            }
          }
          acc += evt.content;
          if (targetEl) targetEl.textContent = stripHandsTagClient(acc) || "...";
          el("chatFeed").scrollTop = el("chatFeed").scrollHeight;
          ttsBuf += evt.content;
          flushCompleteSentences();
        } else if (evt.type === "hands_proposal" && evt.proposal) {
          refreshHandsStatus();
          if (mode === "chat" && state.ttsEnabled) {
            enqueueTts(
              state.handsFreeEnabled
                ? "Подготовил действие. Скажи «Подтверждаю» или «Отмена»."
                : "Подготовил действие. Подтверди на экране."
            );
          }
        } else if (evt.type === "hands_blocked") {
          setComposerHint("РУКИ ЗАБЛОКИРОВАЛИ ОПАСНУЮ КОМАНДУ: " + (evt.reason || ""));
          refreshHandsStatus();
        } else if (evt.type === "error") {
          if (targetEl) targetEl.textContent = evt.error;
        }
      }
    }

    if (targetEl && targetEl._latencyEl && acc) {
      const totalSec = (performance.now() - reqStartMs) / 1000;
      const firstVal = firstTokenSec !== null ? firstTokenSec : totalSec;
      targetEl._latencyEl.textContent =
        totalSec - firstVal >= 0.4
          ? `⚡ ${firstVal.toFixed(1)}с / ${totalSec.toFixed(1)}с`
          : `⚡ ${totalSec.toFixed(1)} сек`;
      targetEl._latencyEl.classList.remove("hidden");
    }
    if (targetEl && targetEl._timeEl) {
      targetEl._timeEl.textContent = formatMsgTime();
    }
    if (mode === "chat" && state.ttsEnabled && !inCodeBlock && ttsBuf.trim()) {
      enqueueTts(ttsBuf.trim());
    }
    await checkHealth();
    if (mode === "chat") await refreshHistory();
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (targetEl && (!targetEl.textContent || targetEl.textContent === "..." || targetEl.textContent.startsWith("⚡") || targetEl.textContent.startsWith("💭"))) {
        targetEl.textContent = "[ Остановлено пользователем ]";
      }
      setComposerHint("ГЕНЕРАЦИЯ ОСТАНОВЛЕНА // МОЖНО СРАЗУ СПРАШИВАТЬ ДАЛЬШЕ");
    } else if (targetEl) {
      targetEl.textContent = "[ SYS // ОШИБКА СЕТИ ] " + (err?.message || err);
    }
  } finally {
    state.isStreaming = false;
    state.chatAbortController = null;
    const sendBtn = el("sendBtn");
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.innerHTML = '<span class="material-symbols-outlined s13-ico">arrow_upward</span><span>Отправить</span>';
      sendBtn.classList.remove("s13-btn-danger");
    }
    el("runInspectBtn").disabled = false;
  }
}

function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      el("tab-" + btn.dataset.tab).classList.add("active");
    };
  });

  el("toggleHistoryBtn").onclick = () => el("historyDrawer").classList.toggle("collapsed");
  el("closeHistoryBtn").onclick = () => el("historyDrawer").classList.add("collapsed");
  el("newChatBtn").onclick = startNewChat;

  el("roadmapBtn").onclick = () => el("roadmapModal").classList.remove("hidden");
  el("closeRoadmapBtn").onclick = () => el("roadmapModal").classList.add("hidden");
  el("roadmapModal").onclick = (e) => {
    if (e.target === el("roadmapModal")) el("roadmapModal").classList.add("hidden");
  };

  el("voiceStubBtn").onclick = startVoiceRecording;
  el("voiceCancelBtn").onclick = () => finishVoiceRecording(true);
  el("voiceDoneBtn").onclick = () => finishVoiceRecording(false);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const rm = el("roadmapModal");
      if (rm && !rm.classList.contains("hidden")) {
        e.preventDefault();
        rm.classList.add("hidden");
        return;
      }
      const hmodal = el("s13HandsModal");
      if (hmodal && !hmodal.classList.contains("hidden")) {
        e.preventDefault();
        closeHandsModal();
        return;
      }
      const modal = el("s13SettingsModal");
      if (modal && !modal.classList.contains("hidden")) {
        e.preventDefault();
        closeSettingsModal();
        return;
      }
      const plb = el("s13PhotoLightbox");
      if (plb && !plb.classList.contains("hidden")) {
        e.preventDefault();
        plb.classList.add("hidden");
        return;
      }
      const vlb = el("s13VideoLightbox");
      if (vlb && !vlb.classList.contains("hidden")) {
        e.preventDefault();
        const vid = el("s13VideoLightboxVid");
        if (vid) vid.pause();
        vlb.classList.add("hidden");
        return;
      }
    }
    if (!state.isRecording) return;
    if (e.key === "Escape") {
      e.preventDefault();
      finishVoiceRecording(true);
    } else if (e.key === "Enter") {
      e.preventDefault();
      finishVoiceRecording(false);
    }
  });

  el("chatForm").onsubmit = async (e) => {
    e.preventDefault();
    if (state.isStreaming) {
      stopActiveStream();
      return;
    }
    const text = el("chatInput").value.trim();
    if (!text) return;
    el("chatInput").value = "";
    appendMessage("user", text);
    const bodyEl = appendMessage("assistant", "...");
    await streamPrompt({ message: text, mode: "chat", targetEl: bodyEl });
  };

  el("chatInput").addEventListener("focus", () => triggerZeroPrewarm("chat_focus"));
  el("chatInput").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      el("chatForm").requestSubmit();
    }
  };

  el("inspectImageInput").onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.inspectImageDataUrl = reader.result;
      el("imagePreviewImg").src = reader.result;
      el("imagePreviewBox").classList.remove("hidden");
    };
    reader.readAsDataURL(file);
  };

  el("clearImageBtn").onclick = () => {
    state.inspectImageDataUrl = null;
    el("inspectImageInput").value = "";
    el("imagePreviewBox").classList.add("hidden");
  };

  el("runInspectBtn").onclick = async () => {
    const content = el("inspectContent").value.trim();
    const question = el("inspectQuestion").value.trim() || "Сделай подробный разбор материала, выдели главное и найди возможные ошибки.";
    if (!content && !state.inspectImageDataUrl) return;
    const prompt = content ? `${question}\n\nМатериал:\n${content}` : question;
    const out = el("inspectResult");
    out.textContent = "Анализирую...";
    await streamPrompt({
      message: prompt,
      mode: "inspect",
      imageDataUrl: state.inspectImageDataUrl,
      targetEl: out,
    });
  };
}

/* === Вкладка «Фото» («Синт» v2.0: полноширинная галерея + нижний плавающий пульт + инлайн-прогресс) === */
function mountPhotoTab() {
  const tab = el("tab-photo");
  if (!tab || el("s13PhotoWrap")) return;

  tab.innerHTML = `
    <div id="s13PhotoWrap" class="s13-photo-stage">
      <div class="s13-photo-topbar">
        <div class="s13-photo-heading">
          <span class="s13-photo-dot"></span>
          <span>Галерея синтеза</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <div id="comfyStatusBar" class="s13-comfy-bar online">
            <span id="comfyStatusText">● Синт: проверка...</span>
            <button type="button" id="btnCheckComfy" class="s13-action-btn ghost" style="padding:2px 6px;font-size:10px;">↻</button>
          </div>
          <span id="photoCountLabel" class="version-pill">0 концептов</span>
        </div>
      </div>

      <div class="s13-photo-scroll">
        <div id="photoGalleryGrid" class="s13-photo-masonry">
          <div class="s13-photo-empty">Здесь появятся твои арты. Опиши идею внизу (или надиктуй через 🎤) и нажми «Нарисовать».</div>
        </div>
      </div>

      <div class="s13-synth-dock">
        <div class="s13-synth-params pill-bracket">
          <select id="photoCkptSelect" class="s13-synth-select" title="Модель в ComfyUI">
            <option value="">Авто (Z-Image → FLUX.2 → Qwen)</option>
          </select>
          <select id="photoSizeSelect" class="s13-synth-select" title="Соотношение сторон и разрешение">
            <option value="1024x1024">1:1 • 1024×1024</option>
            <option value="1280x720">16:9 • 1280×720</option>
            <option value="768x1024" selected>3:4 • 768×1024</option>
          </select>
          <select id="photoStepsSelect" class="s13-synth-select" title="Количество шагов">
            <option value="0" selected>Шаги: Авто</option>
            <option value="4">4 шага</option>
            <option value="8">8 шагов</option>
            <option value="16">16 шагов</option>
          </select>
          <label class="s13-check-row" style="font-size:10.5px;gap:5px;padding:0 4px;">
            <input type="checkbox" id="photoTranslateCheck" checked />
            <span>RU→EN</span>
          </label>
        </div>

        <div class="s13-synth-bar">
          <div id="s13PhotoProgressFill" class="s13-inline-prog"></div>
          <textarea id="photoPromptInput" rows="1" class="s13-synth-input" placeholder="Промпт (RU / EN)... (Enter — нарисовать)"></textarea>
          <span id="s13PhotoProgressBadge" class="s13-inline-badge hidden"><i class="synth-dot-pulse"></i>СИНТЕЗ 0%</span>
          <div class="s13-eq-bars" aria-hidden="true"><span class="eq-bar-1"></span><span class="eq-bar-2"></span><span class="eq-bar-3"></span><span class="eq-bar-4"></span></div>
          <button type="button" id="btnGenPhoto" class="s13-synth-draw-btn"><span class="material-symbols-outlined s13-ico">auto_awesome</span><span>Нарисовать</span></button>
          <button type="button" id="btnPhotoMic" class="s13-synth-mic-btn" title="Надиктовать промпт голосом (локальный Whisper CPU)"><span class="material-symbols-outlined s13-ico-mic">mic</span></button>
        </div>

        <div id="photoGenStatus" class="s13-synth-status-line">ComfyUI поднимается автоматически по кнопке «Нарисовать», в простое спит.</div>
      </div>
    </div>
  `;

  if (!el("s13PhotoLightbox")) {
    const lb = document.createElement("div");
    lb.id = "s13PhotoLightbox";
    lb.className = "s13-lightbox hidden";
    lb.innerHTML = `
      <img id="s13LightboxImg" alt="Концепт" />
      <div id="s13LightboxCap" class="s13-lightbox-cap"></div>
      <button type="button" id="s13LightboxClose" class="s13-action-btn ghost">Закрыть (Esc)</button>
    `;
    document.body.appendChild(lb);
    lb.onclick = (e) => { if (e.target === lb) lb.classList.add("hidden"); };
    el("s13LightboxClose").onclick = () => lb.classList.add("hidden");
  }

  el("btnPhotoMic").onclick = () => togglePromptDictation("photoPromptInput", "btnPhotoMic", "photoGenStatus");
  el("btnCheckComfy").onclick = refreshPhotoStatus;
  el("btnGenPhoto").onclick = runPhotoGenerate;
  el("photoPromptInput").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      runPhotoGenerate();
    }
  };
  refreshPhotoStatus();
}

async function refreshPhotoStatus() {
  const bar = el("comfyStatusBar");
  const txt = el("comfyStatusText");
  const ckptSel = el("photoCkptSelect");
  if (!bar) return;
  try {
    const res = await fetch("/api/photo/status", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    bar.classList.remove("online", "offline");
    const models = data.models || [];
    if (data.online) {
      bar.classList.add("online");
      txt.textContent = models.length > 0
        ? `● Синт: готов (${models.length} мод.)`
        : "● Синт: нет моделей";
    } else if (data.can_autostart) {
      bar.classList.add("online");
      txt.textContent = "● Синт: сон (автостарт)";
    } else {
      bar.classList.add("offline");
      txt.textContent = "● ComfyUI не найден";
    }

    const prevVal = ckptSel.value;
    ckptSel.innerHTML = '<option value="">Авто (Z-Image → FLUX.2 → Qwen)</option>';
    const famLabels = {
      z_image: "Z-Image",
      flux2_klein: "FLUX.2",
      qwen_image: "Qwen-Img",
      flux1: "FLUX.1",
      sdxl: "SDXL",
    };
    models.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      const badge = famLabels[m.family] || "Model";
      opt.textContent = `[${badge}] ${m.name}`;
      ckptSel.appendChild(opt);
    });
    if (prevVal && models.some((m) => m.id === prevVal)) ckptSel.value = prevVal;

    renderPhotoGallery(data.concepts || []);
  } catch {}
}

function renderPhotoGallery(items) {
  const grid = el("photoGalleryGrid");
  const cnt = el("photoCountLabel");
  if (!grid) return;
  if (cnt) cnt.textContent = `${items.length} концептов`;
  if (!items.length) {
    grid.innerHTML = '<div class="s13-photo-empty">Здесь появятся твои арты. Опиши идею внизу (или надиктуй через 🎤) и нажми «Нарисовать».</div>';
    return;
  }
  grid.innerHTML = "";
  items.forEach((it) => {
    const card = document.createElement("div");
    card.className = "s13-art-card";

    const img = document.createElement("img");
    img.src = it.url;
    img.alt = it.prompt_ru || "Концепт";
    img.loading = "lazy";
    img.onclick = () => {
      el("s13LightboxImg").src = it.url;
      el("s13LightboxCap").textContent = `${it.prompt_ru || ""} // ${it.checkpoint || ""}`;
      el("s13PhotoLightbox").classList.remove("hidden");
    };

    const badge = document.createElement("div");
    badge.className = "s13-art-badge";
    const dims = (it.width && it.height) ? `${it.width}×${it.height}` : "";
    const shortModel = String(it.checkpoint || it.family || "Синт").replace(/\.safetensors$/i, "").slice(0, 18);
    badge.textContent = [dims, shortModel].filter(Boolean).join(" • ");

    const actions = document.createElement("div");
    actions.className = "s13-art-actions";

    const del = document.createElement("button");
    del.type = "button";
    del.className = "s13-art-icon-btn";
    del.textContent = "✕";
    del.title = "Удалить концепт";
    del.onclick = async (e) => {
      e.stopPropagation();
      await fetch(`/api/concepts/${encodeURIComponent(it.filename)}`, { method: "DELETE" });
      refreshPhotoStatus();
    };

    actions.append(del);
    card.append(img, badge, actions);
    grid.appendChild(card);
  });
}

async function runPhotoGenerate() {
  const prompt = el("photoPromptInput").value.trim();
  const statusEl = el("photoGenStatus");
  const btn = el("btnGenPhoto");
  if (!prompt) {
    statusEl.textContent = "Напиши хотя бы пару слов, что нарисовать.";
    return;
  }
  const [w, h] = (el("photoSizeSelect").value || "768x1024").split("x").map(Number);
  const rawSteps = Number(el("photoStepsSelect").value || 0);
  const steps = rawSteps > 0 ? rawSteps : null;
  const checkpoint = el("photoCkptSelect").value || null;
  const useLlmTranslate = el("photoTranslateCheck").checked;

  btn.disabled = true;
  btn.textContent = "⏳ Синтез...";
  statusEl.textContent = "Запускаю «Синт» (освобождаю VRAM и поднимаю ComfyUI)...";
  pollSystemProgress();

  try {
    const res = await fetch("/api/photo/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        width: w,
        height: h,
        steps,
        checkpoint,
        use_llm_translate: useLlmTranslate,
        shadow_mode: state.shadowMode,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Ошибка генерации");
    statusEl.textContent = `✓ Готово (${data.checkpoint}) • EN: ${(data.prompt_en || "").slice(0, 90)}`;
    await refreshPhotoStatus();
  } catch (err) {
    statusEl.textContent = "Ошибка: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "✦ Нарисовать";
    pollSystemProgress();
  }
}

/* === Вкладка «Видео» (Скелет Синт-Видео + Зеро + микрофон + галерея) === */
function mountVideoTab() {
  const tab = el("tab-video");
  if (!tab || el("s13VideoWrap")) return;

  tab.innerHTML = `
    <div id="s13VideoWrap" class="s13-photo-wrap">
      <div class="s13-photo-controls">
        <div id="videoComfyStatusBar" class="s13-comfy-bar online">
          <span id="videoComfyStatusText">● Синт-Видео: проверка...</span>
          <button type="button" id="btnCheckVideoComfy" class="s13-action-btn ghost" style="padding:3px 7px;font-size:10.5px;">↻</button>
        </div>

        <div class="s13-field">
          <div class="s13-label">
            <label for="videoPromptInput">Сцена для видео (RU / EN — авто)</label>
            <button type="button" id="btnVideoMic" class="s13-mic-inline-btn" title="Надиктовать сцену голосом (локальный Whisper CPU, без автозапуска)">🎤 Надиктовать</button>
          </div>
          <textarea id="videoPromptInput" class="s13-textarea" style="min-height:110px;" placeholder="Опиши движение, камеру и сцену или нажми 🎤..."></textarea>
        </div>

        <div class="s13-photo-row2">
          <div class="s13-field">
            <label class="s13-label" for="videoSizeSelect">Формат</label>
            <select id="videoSizeSelect" class="s13-select">
              <option value="832x480" selected>16:9 (832×480)</option>
              <option value="480x832">9:16 (480×832)</option>
              <option value="512x512">1:1 (512×512)</option>
            </select>
          </div>
          <div class="s13-field">
            <label class="s13-label" for="videoFramesSelect">Длительность</label>
            <select id="videoFramesSelect" class="s13-select">
              <option value="33" selected>~2 сек (33 кадр.)</option>
              <option value="49">~3 сек (49 кадр.)</option>
              <option value="81">~5 сек (81 кадр.)</option>
            </select>
          </div>
        </div>

        <button type="button" id="btnGenVideo" class="s13-action-btn" style="padding:11px;font-weight:600;font-size:13px;">🎬 Сгенерировать видео</button>

        <details style="margin-top:2px;">
          <summary style="cursor:pointer;font-size:11px;color:#82a0b8;user-select:none;">⚙ Дополнительно (модель, FPS, шаги)</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="s13-field">
              <label class="s13-label" for="videoModelSelect">Видео-модель в ComfyUI</label>
              <select id="videoModelSelect" class="s13-select">
                <option value="">Автовыбор (Wan → LTX → Hunyuan)</option>
              </select>
            </div>
            <div class="s13-photo-row2">
              <div class="s13-field">
                <label class="s13-label" for="videoFpsSelect">FPS</label>
                <select id="videoFpsSelect" class="s13-select">
                  <option value="16" selected>16 fps</option>
                  <option value="24">24 fps</option>
                </select>
              </div>
              <div class="s13-field">
                <label class="s13-label" for="videoStepsSelect">Шаги</label>
                <select id="videoStepsSelect" class="s13-select">
                  <option value="0" selected>Авто</option>
                  <option value="12">12 (быстро)</option>
                  <option value="20">20 (стандарт)</option>
                  <option value="28">28 (детально)</option>
                </select>
              </div>
            </div>
            <label class="s13-check-row" style="font-size:11px;">
              <input type="checkbox" id="videoTranslateCheck" checked />
              <span>Автоперевод RU → EN</span>
            </label>
          </div>
        </details>

        <div id="videoGenStatus" class="s13-info-box" style="font-size:11.5px;">
          Перед рендером «Зеро» выгружает LLM из 20 ГБ VRAM и поднимает ComfyUI автоматически.
        </div>
      </div>

      <div class="s13-photo-gallery-panel">
        <div class="s13-label">
          <span>Галерея роликов и превью</span>
          <span id="videoCountLabel">0 шт.</span>
        </div>
        <div id="videoGalleryGrid" class="s13-photo-grid">
          <div class="s13-photo-empty">Здесь появятся сгенерированные ролики. Напиши или надиктуй сцену слева и нажми «Сгенерировать видео».</div>
        </div>
      </div>
    </div>
  `;

  if (!el("s13VideoLightbox")) {
    const lb = document.createElement("div");
    lb.id = "s13VideoLightbox";
    lb.className = "s13-lightbox hidden";
    lb.innerHTML = `
      <video id="s13VideoLightboxVid" controls autoplay loop class="hidden"></video>
      <img id="s13VideoLightboxImg" alt="Превью ролика" class="hidden" />
      <div id="s13VideoLightboxCap" class="s13-lightbox-cap"></div>
      <button type="button" id="s13VideoLightboxClose" class="s13-action-btn ghost">Закрыть (Esc)</button>
    `;
    document.body.appendChild(lb);
    const closeVlb = () => {
      const vid = el("s13VideoLightboxVid");
      if (vid) vid.pause();
      lb.classList.add("hidden");
    };
    lb.onclick = (e) => { if (e.target === lb) closeVlb(); };
    el("s13VideoLightboxClose").onclick = closeVlb;
  }

  el("btnVideoMic").onclick = () => togglePromptDictation("videoPromptInput", "btnVideoMic", "videoGenStatus");
  el("btnCheckVideoComfy").onclick = refreshVideoStatus;
  el("btnGenVideo").onclick = runVideoGenerate;
  refreshVideoStatus();
}

async function refreshVideoStatus() {
  const bar = el("videoComfyStatusBar");
  const txt = el("videoComfyStatusText");
  const modelSel = el("videoModelSelect");
  if (!bar) return;
  try {
    const res = await fetch("/api/video/status", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    bar.classList.remove("online", "offline");
    const models = data.models || [];
    if (data.online) {
      bar.classList.add("online");
      txt.textContent = models.length > 0
        ? `● Синт-Видео: готов (${models.length} мод.)`
        : "● Синт-Видео: в сети (нет видео-моделей)";
    } else if (data.can_autostart) {
      bar.classList.add("online");
      txt.textContent = "● Синт-Видео: спящий режим (автостарт)";
    } else {
      bar.classList.add("offline");
      txt.textContent = "● Синт-Видео: ComfyUI не найден";
    }

    const prevVal = modelSel.value;
    modelSel.innerHTML = '<option value="">Автовыбор (Wan → LTX → Hunyuan)</option>';
    const famLabels = { wan: "Wan", ltxv: "LTX-V", hunyuan: "Hunyuan", other_video: "Video" };
    models.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = `[${famLabels[m.family] || "Video"}] ${m.name}`;
      modelSel.appendChild(opt);
    });
    if (prevVal && models.some((m) => m.id === prevVal)) modelSel.value = prevVal;

    renderVideoGallery(data.videos || []);
  } catch {}
}

function renderVideoGallery(items) {
  const grid = el("videoGalleryGrid");
  const cnt = el("videoCountLabel");
  if (!grid) return;
  if (cnt) cnt.textContent = `${items.length} шт.`;
  if (!items.length) {
    grid.innerHTML = '<div class="s13-photo-empty">Здесь появятся сгенерированные ролики. Напиши или надиктуй сцену слева и нажми «Сгенерировать видео».</div>';
    return;
  }
  grid.innerHTML = "";
  items.forEach((it) => {
    const card = document.createElement("div");
    card.className = "s13-concept-card s13-video-card";

    const isVideoFile = [".mp4", ".webm", ".mov"].includes((it.ext || "").toLowerCase());
    const mediaEl = document.createElement(isVideoFile ? "video" : "img");
    mediaEl.src = it.url;
    if (isVideoFile) {
      mediaEl.muted = true;
      mediaEl.loop = true;
      mediaEl.playsInline = true;
      mediaEl.onmouseenter = () => mediaEl.play().catch(() => {});
      mediaEl.onmouseleave = () => mediaEl.pause();
    } else {
      mediaEl.alt = it.prompt_ru || "Видео-превью";
    }
    mediaEl.onclick = () => {
      const vid = el("s13VideoLightboxVid");
      const img = el("s13VideoLightboxImg");
      if (isVideoFile) {
        img.classList.add("hidden");
        vid.src = it.url;
        vid.classList.remove("hidden");
        vid.play().catch(() => {});
      } else {
        vid.pause();
        vid.classList.add("hidden");
        img.src = it.url;
        img.classList.remove("hidden");
      }
      el("s13VideoLightboxCap").textContent = `${it.prompt_ru || ""} // ${it.model || ""}`;
      el("s13VideoLightbox").classList.remove("hidden");
    };

    const meta = document.createElement("div");
    meta.className = "s13-concept-meta";
    const title = document.createElement("span");
    title.className = "s13-concept-title";
    title.textContent = it.prompt_ru || it.filename;
    title.title = it.prompt_en || it.prompt_ru || "";

    const del = document.createElement("button");
    del.type = "button";
    del.className = "icon-btn";
    del.textContent = "✕";
    del.style.padding = "2px 6px";
    del.title = "Удалить ролик";
    del.onclick = async () => {
      await fetch(`/api/videos/${encodeURIComponent(it.filename)}`, { method: "DELETE" });
      refreshVideoStatus();
    };

    meta.append(title, del);
    card.append(mediaEl, meta);
    grid.appendChild(card);
  });
}

async function runVideoGenerate() {
  const prompt = el("videoPromptInput").value.trim();
  const statusEl = el("videoGenStatus");
  const btn = el("btnGenVideo");
  if (!prompt) {
    statusEl.textContent = "Опиши сцену для видео (или надиктуй через 🎤).";
    return;
  }
  const [w, h] = (el("videoSizeSelect").value || "832x480").split("x").map(Number);
  const frames = Number(el("videoFramesSelect").value || 33);
  const fps = Number(el("videoFpsSelect").value || 16);
  const rawSteps = Number(el("videoStepsSelect").value || 0);
  const steps = rawSteps > 0 ? rawSteps : null;
  const model = el("videoModelSelect").value || null;
  const useLlmTranslate = el("videoTranslateCheck").checked;

  btn.disabled = true;
  btn.textContent = "⏳ Рендер видео...";
  statusEl.textContent = "Запускаю «Синт-Видео» (поднимаю ComfyUI и освобождаю 20 ГБ VRAM)...";
  pollSystemProgress();

  try {
    const res = await fetch("/api/video/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        width: w,
        height: h,
        frames,
        fps,
        steps,
        model,
        use_llm_translate: useLlmTranslate,
        shadow_mode: state.shadowMode,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Ошибка генерации видео");
    statusEl.innerHTML = `<strong>Ролик готов!</strong> Модель: ${data.model}<br><span style="opacity:0.75;font-size:10.5px;">EN: ${data.prompt_en || ""}</span>`;
    await refreshVideoStatus();
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "🎬 Сгенерировать видео";
    pollSystemProgress();
  }
}

/* === Модуль «Руки» (тумблер, карточка подтверждения, пульт и короткий лог) === */
function mountHandsUI() {
  if (!el("s13HandsConfirmHost")) {
    const host = document.createElement("div");
    host.id = "s13HandsConfirmHost";
    host.className = "s13-hands-confirm-host hidden";
    document.body.appendChild(host);
  }

  if (!el("s13HandsModal")) {
    const backdrop = document.createElement("div");
    backdrop.id = "s13HandsModal";
    backdrop.className = "s13-modal-backdrop hidden";
    backdrop.innerHTML = `
      <div class="s13-modal" role="dialog" aria-modal="true">
        <div class="s13-modal-head">
          <span class="s13-modal-title">🦾 РУКИ // БЕЗОПАСНОЕ УПРАВЛЕНИЕ ПК (ПРАВИЛО 1 МИНУТЫ)</span>
          <button type="button" id="closeHandsModalBtn" class="s13-modal-close">✕</button>
        </div>
        <div class="s13-modal-pane" style="max-height: calc(78vh / var(--s13-zoom));">
          <div id="handsModalBanner" class="s13-info-box">
            <strong>Статус:</strong> <span id="handsModalStateText">ВЫКЛ</span> — любое действие сначала создаёт карточку подтверждения (60 сек) и никогда не запускается само.
          </div>

          <div class="s13-field">
            <label class="s13-label" for="handsActionType">Предложить действие вручную (для проверки или быстрой команды)</label>
            <select id="handsActionType" class="s13-select">
              <option value="open_path">📂 Открыть папку или файл</option>
              <option value="run_command">⌨️ Запустить разрешённую команду</option>
              <option value="window_input">🖱️ Клик / ввод текста в окно</option>
            </select>
          </div>

          <div id="handsFieldsOpenPath" class="s13-field">
            <label class="s13-label" for="handsPathInput">Путь к папке или файлу</label>
            <input id="handsPathInput" type="text" class="s13-input" value="G:\\AI\\VideoStudio" placeholder="Например: G:\AI\VideoStudio" />
          </div>

          <div id="handsFieldsRunCmd" class="s13-field hidden">
            <label class="s13-label" for="handsCmdInput">Команда (белый список: notepad, calc, explorer, code, git status/log, lms status/ps/ls, ipconfig)</label>
            <input id="handsCmdInput" type="text" class="s13-input" value="git status" placeholder="Например: notepad или git status" />
          </div>

          <div id="handsFieldsWinInput" class="s13-field hidden">
            <div class="s13-photo-row2">
              <div class="s13-field">
                <label class="s13-label" for="handsWinTitle">Заголовок окна (часть имени)</label>
                <input id="handsWinTitle" type="text" class="s13-input" placeholder="Например: Блокнот" />
              </div>
              <div class="s13-field">
                <label class="s13-label" for="handsWinClickType">Клик</label>
                <select id="handsWinClickType" class="s13-select">
                  <option value="none">Без клика</option>
                  <option value="left">Левый клик</option>
                  <option value="double">Двойной клик</option>
                  <option value="right">Правый клик</option>
                </select>
              </div>
            </div>
            <div class="s13-photo-row2" style="margin-top:6px;">
              <div class="s13-field">
                <label class="s13-label" for="handsWinX">Координата X (опц.)</label>
                <input id="handsWinX" type="text" class="s13-input" placeholder="например 640" />
              </div>
              <div class="s13-field">
                <label class="s13-label" for="handsWinY">Координата Y (опц.)</label>
                <input id="handsWinY" type="text" class="s13-input" placeholder="например 360" />
              </div>
            </div>
            <div class="s13-photo-row2" style="margin-top:6px;">
              <div class="s13-field">
                <label class="s13-label" for="handsWinText">Текст для ввода (опц.)</label>
                <input id="handsWinText" type="text" class="s13-input" placeholder="Привет от Сверх-13" />
              </div>
              <div class="s13-field">
                <label class="s13-label" for="handsWinKey">Клавиша (опц.)</label>
                <select id="handsWinKey" class="s13-select">
                  <option value="">Нет</option>
                  <option value="enter">Enter</option>
                  <option value="tab">Tab</option>
                  <option value="esc">Esc</option>
                  <option value="space">Space</option>
                </select>
              </div>
            </div>
          </div>

          <div class="s13-btn-row">
            <button type="button" id="btnProposeHandsAction" class="s13-action-btn">⚡ Создать карточку подтверждения</button>
            <button type="button" id="btnHandsModalToggle" class="s13-action-btn ghost">Включить «Руки»</button>
            <button type="button" id="btnHandsClearLog" class="s13-action-btn ghost">Очистить лог</button>
          </div>
          <div id="handsFormMsg" style="font-size:11.5px;color:#fbbf24;min-height:16px;"></div>

          <div class="s13-field">
            <div class="s13-label">
              <span>Короткий лог выполненных действий</span>
              <span id="handsLogCount">0 записей</span>
            </div>
            <div id="handsLogList" class="s13-hands-log-list">
              <div class="s13-info-box">Лог пока пуст.</div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.onclick = (e) => { if (e.target === backdrop) closeHandsModal(); };
    el("closeHandsModalBtn").onclick = closeHandsModal;
    el("handsActionType").onchange = syncHandsFormFields;
    el("btnProposeHandsAction").onclick = submitManualHandsProposal;
    el("btnHandsModalToggle").onclick = toggleHandsState;
    el("btnHandsClearLog").onclick = async () => {
      try {
        const res = await fetch("/api/hands/log", { method: "DELETE" });
        if (res.ok) applyHandsState(await res.json());
      } catch {}
    };
    syncHandsFormFields();
  }
}

function syncHandsFormFields() {
  const kind = el("handsActionType")?.value || "open_path";
  el("handsFieldsOpenPath")?.classList.toggle("hidden", kind !== "open_path");
  el("handsFieldsRunCmd")?.classList.toggle("hidden", kind !== "run_command");
  el("handsFieldsWinInput")?.classList.toggle("hidden", kind !== "window_input");
}

function openHandsModal() {
  refreshHandsStatus();
  el("s13HandsModal")?.classList.remove("hidden");
}

function closeHandsModal() {
  el("s13HandsModal")?.classList.add("hidden");
}

function applyHandsState(data) {
  if (!data) return;
  state.handsEnabled = Boolean(data.enabled);
  state.handsPending = Array.isArray(data.pending) ? data.pending : [];
  state.handsLog = Array.isArray(data.log) ? data.log : [];
  state.handsAllowed = data.allowed || null;
  updateHandsToggleUI();
  renderHandsConfirmCards();
  renderHandsLog();
}

function updateHandsToggleUI() {
  const btn = el("handsToggleBtn");
  if (btn) {
    btn.classList.remove("hands-on", "hands-off");
    if (state.handsEnabled) {
      btn.classList.add("hands-on");
      btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">pan_tool</span><span>Руки</span>';
    } else {
      btn.classList.add("hands-off");
      btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">pan_tool</span><span>Руки</span>';
    }
  }
  const panelBtn = el("handsPanelBtn");
  if (panelBtn) {
    const cnt = state.handsLog.length;
    panelBtn.innerHTML = `<span class="material-symbols-outlined s13-ico-sm">assignment</span><span>${cnt}</span>`;
  }
  const stTxt = el("handsModalStateText");
  if (stTxt) {
    stTxt.textContent = state.handsEnabled ? "ВКЛ (ожидает подтверждений)" : "ВЫКЛ (заблокировано)";
    stTxt.style.color = state.handsEnabled ? "#fcd34d" : "#94a3b8";
  }
  const modToggle = el("btnHandsModalToggle");
  if (modToggle) {
    modToggle.textContent = state.handsEnabled ? "Выключить «Руки»" : "Включить «Руки»";
  }
}

async function refreshHandsStatus() {
  try {
    const res = await fetch("/api/hands/status", { cache: "no-store" });
    if (res.ok) applyHandsState(await res.json());
  } catch {}
}

async function toggleHandsState() {
  try {
    const res = await fetch("/api/hands/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !state.handsEnabled }),
    });
    if (res.ok) {
      const data = await res.json();
      applyHandsState(data);
      setComposerHint(
        data.enabled
          ? "РУКИ: ВКЛ // ЛЮБОЕ ДЕЙСТВИЕ НА ПК ТОЛЬКО ПОСЛЕ ТВОЕГО ПОДТВЕРЖДЕНИЯ"
          : "РУКИ: ВЫКЛ // ДЕЙСТВИЯ НА ПК ЗАБЛОКИРОВАНЫ"
      );
    }
  } catch {}
}

async function submitManualHandsProposal() {
  const msgEl = el("handsFormMsg");
  if (msgEl) msgEl.textContent = "";
  const kind = el("handsActionType").value;
  let params = {};
  if (kind === "open_path") {
    params = { path: el("handsPathInput").value.trim() };
  } else if (kind === "run_command") {
    params = { command: el("handsCmdInput").value.trim() };
  } else if (kind === "window_input") {
    params = {
      window_title: el("handsWinTitle").value.trim(),
      click_type: el("handsWinClickType").value,
      x: el("handsWinX").value.trim(),
      y: el("handsWinY").value.trim(),
      text: el("handsWinText").value,
      key: el("handsWinKey").value,
    };
  }
  try {
    const res = await fetch("/api/hands/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: kind,
        params,
        reason: "Запрошено вручную из пульта «Руки»",
        source: "ui",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (msgEl) msgEl.textContent = data.detail || "Действие отклонено.";
      refreshHandsStatus();
      return;
    }
    applyHandsState(data.state);
    closeHandsModal();
  } catch (err) {
    if (msgEl) msgEl.textContent = "Ошибка сети: " + err.message;
  }
}

function renderHandsConfirmCards() {
  const host = el("s13HandsConfirmHost");
  if (!host) return;
  if (!state.handsPending || state.handsPending.length === 0) {
    host.classList.add("hidden");
    host.innerHTML = "";
    return;
  }
  host.classList.remove("hidden");
  host.innerHTML = "";
  const labels = {
    open_path: "📂 ОТКРЫТЬ ПАПКУ / ФАЙЛ",
    run_command: "⌨️ РАЗРЕШЁННАЯ КОМАНДА",
    window_input: "🖱️ КЛИК / ВВОД В ОКНО",
    media_control: "🎵 АДРЕСНЫЙ ПЛЕЕР (SMTC)",
    ui_click: "🎯 КНОПКА В ОКНЕ (UI AUTO)",
    telegram_send: "✈ ОТПРАВИТЬ В TELEGRAM",
  };
  state.handsPending.forEach((p) => {
    const card = document.createElement("div");
    card.className = "s13-hands-card";

    const head = document.createElement("div");
    head.className = "s13-hands-card-head";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = `🦾 ПОДТВЕРДИ ДЕЙСТВИЕ • ${labels[p.action] || p.action}`;
    const ttlSpan = document.createElement("span");
    ttlSpan.className = "s13-hands-ttl";
    ttlSpan.dataset.expiresAt = String(p.expires_at || 0);
    ttlSpan.textContent = `${p.remaining_sec ?? 60}с`;
    head.append(titleSpan, ttlSpan);

    const sum = document.createElement("div");
    sum.className = "s13-hands-summary";
    sum.textContent = p.summary || "";

    const reason = document.createElement("div");
    reason.className = "s13-hands-reason";
    reason.textContent = p.reason ? `Причина: ${p.reason}` : "Ожидает подтверждения (Правило 1 минуты).";

    const actions = document.createElement("div");
    actions.className = "s13-hands-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "s13-btn-danger";
    cancelBtn.textContent = "✕ Отмена";
    cancelBtn.onclick = async () => {
      cancelBtn.disabled = true;
      try {
        const res = await fetch(`/api/hands/cancel/${encodeURIComponent(p.id)}`, { method: "POST" });
        if (res.ok) {
          const data = await res.json();
          applyHandsState(data.state);
          setComposerHint("ДЕЙСТВИЕ «РУК» ОТМЕНЕНО");
        } else {
          refreshHandsStatus();
        }
      } catch {
        refreshHandsStatus();
      }
    };

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "s13-btn-confirm";
    okBtn.textContent = "✓ Подтвердить и выполнить";
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      cancelBtn.disabled = true;
      okBtn.textContent = "⏳ Выполняю...";
      try {
        const res = await fetch(`/api/hands/confirm/${encodeURIComponent(p.id)}`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) {
          setComposerHint("РУКИ // ОШИБКА: " + (data.detail || "не удалось выполнить"));
          refreshHandsStatus();
          return;
        }
        applyHandsState(data.state);
        setComposerHint("РУКИ // ВЫПОЛНЕНО: " + String(data.result || "").slice(0, 90));
      } catch (err) {
        setComposerHint("РУКИ // СБОЙ: " + err.message);
        refreshHandsStatus();
      }
    };

    actions.append(cancelBtn, okBtn);
    card.append(head, sum, reason, actions);
    host.appendChild(card);
  });
}

function tickHandsCountdown() {
  if (!state.handsPending || state.handsPending.length === 0) return;
  const nowSec = Date.now() / 1000;
  let needRefresh = false;
  document.querySelectorAll(".s13-hands-ttl").forEach((node) => {
    const exp = parseFloat(node.dataset.expiresAt || "0");
    const left = Math.max(0, Math.ceil(exp - nowSec));
    node.textContent = `${left}с`;
    if (left <= 0) needRefresh = true;
  });
  if (needRefresh) refreshHandsStatus();
}

function renderHandsLog() {
  const list = el("handsLogList");
  const cnt = el("handsLogCount");
  if (!list) return;
  const items = state.handsLog || [];
  if (cnt) cnt.textContent = `${items.length} записей`;
  if (items.length === 0) {
    list.innerHTML = '<div class="s13-info-box">Лог пока пуст. Включи [ РУКИ: ВКЛ ] и предложи действие.</div>';
    return;
  }
  const statusMap = {
    executed: "✓ ВЫПОЛНЕНО",
    cancelled: "✕ ОТМЕНЕНО",
    blocked: "⛔ ЗАБЛОКИРОВАНО",
    expired: "⏱ ИСТЕКЛО",
    error: "⚠ ОШИБКА",
  };
  list.innerHTML = "";
  items.slice(0, 20).forEach((it) => {
    const row = document.createElement("div");
    row.className = "s13-hands-log-item";

    const top = document.createElement("div");
    top.className = "s13-hands-log-top";
    const dt = new Date((it.ts || 0) * 1000).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const left = document.createElement("span");
    left.className = `s13-log-badge-${it.status || "cancelled"}`;
    left.textContent = `${statusMap[it.status] || it.status} • ${it.action}`;
    const right = document.createElement("span");
    right.style.color = "#64748b";
    right.textContent = dt;
    top.append(left, right);

    const sum = document.createElement("div");
    sum.style.color = "#dce9f2";
    sum.textContent = it.summary || "";

    row.append(top, sum);
    if (it.result) {
      const resEl = document.createElement("div");
      resEl.className = "s13-hands-log-res";
      resEl.textContent = it.result;
      row.appendChild(resEl);
    }
    list.appendChild(row);
  });
}

/* === Режим «Свободные руки» (Hands-Free Wake Word + Barge-in, 0 МБ VRAM) === */
const WAKE_WORD_RE = /(?:^|[\s,.:;!?])(борт|тринадцатый|13-й|джарвис)(?:[\s,.:;!?]+(.*))?$/i;
const BARGE_IN_STOP_RE = /(?:борт|тринадцатый|13-й|джарвис)[\s,.:;!?]+(стоп|хватит|тихо|замолчи|остановись|пауза)\b/i;
const VOICE_CONFIRM_RE = /(?:^|[\s,.:;!?])(да|подтверждаю|подтверди|выполняй|выполнить|давай|запускай|запусти|открывай|разрешаю|ок|окей|хорошо)(?:$|[\s,.:;!?])/i;
const VOICE_CANCEL_RE = /(?:^|[\s,.:;!?])(нет|отмена|отмени|не надо|отклонить|стоп)(?:$|[\s,.:;!?])/i;

async function confirmHandsActionById(actionId) {
  try {
    const res = await fetch(`/api/hands/confirm/${encodeURIComponent(actionId)}`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      setComposerHint("РУКИ // ОШИБКА: " + (data.detail || "не удалось выполнить"));
      refreshHandsStatus();
      return false;
    }
    applyHandsState(data.state);
    setComposerHint("РУКИ // ВЫПОЛНЕНО ГОЛОСОМ: " + String(data.result || "").slice(0, 90));
    if (state.ttsEnabled) enqueueTts("Выполняю.");
    return true;
  } catch (err) {
    setComposerHint("РУКИ // СБОЙ: " + err.message);
    refreshHandsStatus();
    return false;
  }
}

async function cancelHandsActionById(actionId) {
  try {
    const res = await fetch(`/api/hands/cancel/${encodeURIComponent(actionId)}`, { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      applyHandsState(data.state);
      setComposerHint("ДЕЙСТВИЕ «РУК» ОТМЕНЕНО ГОЛОСОМ");
      if (state.ttsEnabled) enqueueTts("Отменил.");
      return true;
    }
  } catch {}
  refreshHandsStatus();
  return false;
}

function playWakeChime(kind = "wake") {
  try {
    const ctx = getTtsAudioContext();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    if (kind === "stop") {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(300, now + 0.14);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.09, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);
    } else {
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.setValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.09, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.23);
    }
  } catch {}
}

function updateHandsFreeToggleUI() {
  const btn = el("handsFreeToggleBtn");
  if (!btn) return;
  btn.classList.remove("hands-free-on", "hands-off");
  if (state.handsFreeEnabled) {
    btn.classList.add("hands-free-on");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">hearing</span><span>Своб. руки</span>';
  } else {
    btn.classList.add("hands-off");
    btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">hearing</span><span>Своб. руки</span>';
  }
}

function toggleHandsFreeMode() {
  if (!SpeechRecognitionAPI) {
    setComposerHint("СВОБОДНЫЕ РУКИ ТРЕБУЮТ CHROME / EDGE (WEB SPEECH API)");
    return;
  }
  state.handsFreeEnabled = !state.handsFreeEnabled;
  localStorage.setItem("super13_hands_free", state.handsFreeEnabled ? "1" : "0");
  updateHandsFreeToggleUI();
  if (state.handsFreeEnabled) {
    playWakeChime("wake");
    startHandsFreeListener();
    triggerZeroPrewarm("hands_free");
    setHandsFreeVisual(true);
    setComposerHint("СВОБОДНЫЕ РУКИ: ВКЛ // СКАЖИ «БОРТ, ...», «ТРИНАДЦАТЫЙ, ...» ИЛИ «ДЖАРВИС, ...»");
  } else {
    stopHandsFreeListener(true);
    setHandsFreeVisual(false);
    setComposerHint(defaultIdleHint());
  }
}

function stopHandsFreeListener(clearTimer = true) {
  setHandsFreeVisual(false);
  if (clearTimer && state.handsFreeRestartTimer) {
    clearTimeout(state.handsFreeRestartTimer);
    state.handsFreeRestartTimer = null;
  }
  if (state.handsFreeRec) {
    const rec = state.handsFreeRec;
    state.handsFreeRec = null;
    rec.onend = null;
    rec.onerror = null;
    rec.onresult = null;
    try { rec.abort(); } catch {}
  }
}

function handleHandsFreeTranscript(rawText, isFinal) {
  const text = (rawText || "").trim();
  if (!text) return;

  // 1. Перебивание (Barge-in): мгновенно глушим TTS даже по промежуточному результату
  if ((state.ttsPlaying || state.ttsQueue.length > 0) && BARGE_IN_STOP_RE.test(text)) {
    stopTtsPlayback();
    playWakeChime("stop");
    state.handsFreeLastTriggerTs = Date.now();
    setHandsFreeVisual(true, "BARGE-IN // ОЗВУЧКА ОСТАНОВЛЕНА", true);
    setTimeout(() => { if (state.handsFreeEnabled) setHandsFreeVisual(true); }, 1800);
    setComposerHint("СВОБОДНЫЕ РУКИ // ОЗВУЧКА ОСТАНОВЛЕНА (BARGE-IN)");
    return;
  }

  // 1.5. Голосовое подтверждение или отмена активной карточки «Рук» (без клика мышкой!)
  if (isFinal && state.handsPending && state.handsPending.length > 0 && !state.isRecording && !state.promptRecActive) {
    const nowConfirm = Date.now();
    if (nowConfirm - state.handsFreeLastTriggerTs >= 1000) {
      const latestPending = state.handsPending[state.handsPending.length - 1];
      if (VOICE_CANCEL_RE.test(text)) {
        state.handsFreeLastTriggerTs = nowConfirm;
        stopTtsPlayback();
        playWakeChime("stop");
        setHandsFreeVisual(true, "ГОЛОСОМ: ОТМЕНА ДЕЙСТВИЯ «РУК»", true);
        setTimeout(() => { if (state.handsFreeEnabled) setHandsFreeVisual(true); }, 2000);
        cancelHandsActionById(latestPending.id);
        return;
      }
      if (VOICE_CONFIRM_RE.test(text)) {
        state.handsFreeLastTriggerTs = nowConfirm;
        stopTtsPlayback();
        playWakeChime("wake");
        setHandsFreeVisual(true, "ГОЛОСОМ: ПОДТВЕРЖДЕНО — ВЫПОЛНЯЮ!", true);
        setTimeout(() => { if (state.handsFreeEnabled) setHandsFreeVisual(true); }, 2200);
        confirmHandsActionById(latestPending.id);
        return;
      }
    }
  }

  // Живая визуальная реакция при обнаружении позывного ещё до конца фразы
  const wakeMatch = text.match(WAKE_WORD_RE);
  if (!isFinal && wakeMatch && !state.isStreaming && !state.ttsPlaying && !state.isRecording) {
    const liveTail = (wakeMatch[2] || "").trim();
    setHandsFreeVisual(
      true,
      liveTail ? `СЛЫШУ: «${liveTail.slice(0, 64)}»...` : "ПОЗЫВНОЙ ПРИНЯТ — ГОВОРИ...",
      true
    );
    return;
  }

  // Во время активной озвучки или стриминга игнорируем обычные фразы (защита от эха)
  if (!isFinal || state.isStreaming || state.ttsPlaying || state.isRecording || state.promptRecActive) {
    return;
  }

  if (!wakeMatch) return;

  const now = Date.now();
  if (now - state.handsFreeLastTriggerTs < 1500) return;

  const afterWake = normalizeVoiceTerms((wakeMatch[2] || "").trim());
  const commandText = afterWake || "На связи?";

  state.handsFreeLastTriggerTs = now;
  state.handsFreeLastPhrase = commandText;

  playWakeChime("wake");
  setHandsFreeVisual(true, `ПРИНЯТО: «${commandText.slice(0, 64)}»`, true);
  setTimeout(() => { if (state.handsFreeEnabled) setHandsFreeVisual(true); }, 2600);
  setComposerHint(`СВОБОДНЫЕ РУКИ // ПРИНЯТО: ${commandText.slice(0, 68)}`);

  el("chatInput").value = commandText;
  el("chatForm").requestSubmit();
}

function startHandsFreeListener() {
  if (!state.handsFreeEnabled || !SpeechRecognitionAPI || state.isRecording || state.promptRecActive) {
    return;
  }
  if (state.handsFreeRec) return;

  try {
    const rec = new SpeechRecognitionAPI();
    rec.lang = "ru-RU";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript || "";
        handleHandsFreeTranscript(transcript, Boolean(res.isFinal));
      }
    };

    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        state.handsFreeEnabled = false;
        localStorage.setItem("super13_hands_free", "0");
        updateHandsFreeToggleUI();
        setComposerHint("СВОБОДНЫЕ РУКИ: НЕТ ДОСТУПА К МИКРОФОНУ");
      }
    };

    rec.onend = () => {
      state.handsFreeRec = null;
      if (state.handsFreeEnabled && !state.isRecording && !state.promptRecActive) {
        if (state.handsFreeRestartTimer) clearTimeout(state.handsFreeRestartTimer);
        state.handsFreeRestartTimer = setTimeout(() => {
          startHandsFreeListener();
        }, 400);
      }
    };

    state.handsFreeRec = rec;
    rec.start();
    setHandsFreeVisual(true);
  } catch {
    state.handsFreeRec = null;
  }
}


/* === «Зеро 2.0»: телеметрия RAM, кнопка «💤 Сон» и тихий пре-прогрев === */
let _lastPrewarmClientTs = 0;

async function pollSystemMemory() {
  const pill = el("ramStatusPill");
  if (!pill) return;
  try {
    const res = await fetch("/api/system/memory", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    const pct = Number(data.ram_percent || 0);
    const isHigh = Boolean(data.ram_high) || pct > 85;
    pill.classList.remove("s13-ram-warn", "s13-ram-crit");
    if (isHigh) pill.classList.add("s13-ram-crit");
    else if (pct >= 75) pill.classList.add("s13-ram-warn");
    pill.textContent = `${isHigh ? "⚠ " : ""}RAM ${pct}%`;
    const highHint = isHigh ? " | ⚠ ОЗУ >85%: фоновые прогревы на паузе, нажми «Сон»" : "";
    pill.title = `ОЗУ: ${data.ram_used_gb || 0} / ${data.ram_total_gb || 0} ГБ (свободно ${data.ram_free_gb || 0} ГБ) | Whisper: ${data.whisper_loaded ? "в RAM" : "спит"} | ComfyUI: ${data.comfy_running ? "активен" : "спит"}${highHint}`;
  } catch {}
}

async function triggerZeroPrewarm(source = "ui") {
  const now = Date.now();
  if (now - _lastPrewarmClientTs < 30000) return;
  _lastPrewarmClientTs = now;
  try {
    await fetch("/api/system/prewarm", { method: "POST" });
  } catch {}
}

async function triggerZeroSleep() {
  const btn = el("zeroSleepBtn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Сон...";
  }
  stopTtsPlayback();
  try {
    const res = await fetch("/api/system/sleep", { method: "POST" });
    const data = await res.json();
    const freed = (data.unloaded || []).length > 0 ? data.unloaded.join(", ") : "модули уже спали";
    const pct = data.memory?.ram_percent ?? "—";
    setComposerHint(`ЗЕРО 2.0 // СОН АКТИВИРОВАН (${freed}) • RAM: ${pct}%`);
    await pollSystemMemory();
    await checkHealth();
  } catch (err) {
    setComposerHint("ЗЕРО 2.0 // ОШИБКА СНА: " + (err?.message || err));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span class="material-symbols-outlined s13-ico">bedtime</span><span>Сон</span>';
    }
  }
}


/* === Модуль «Связной» (Telegram Bot API + Client API) === */
function applyTelegramState(data) {
  if (!data) return;
  state.telegramEnabled = Boolean(data.enabled);
  const btn = el("tgToggleBtn");
  if (btn) {
    btn.classList.remove("tg-on", "hands-off");
    if (state.telegramEnabled) {
      btn.classList.add("tg-on");
      btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">send</span><span>TG</span>';
    } else {
      btn.classList.add("hands-off");
      btn.innerHTML = '<span class="material-symbols-outlined s13-ico-sm">send</span><span>TG</span>';
    }
  }
  const modBtn = el("btnToggleTelegramModal");
  if (modBtn) {
    modBtn.textContent = state.telegramEnabled ? "Выключить Telegram" : "Включить Telegram";
  }
  const box = el("tgStatusBox");
  if (box) {
    const botState = data.bot_connected
      ? `✓ Подключён (@${data.bot_username || "bot"})`
      : data.bot_configured
        ? (state.telegramEnabled ? "⏳ Подключение..." : "Настроен (выключен)")
        : "Не настроен (укажи токен и owner_id)";
    const clientState = data.client_available
      ? (data.client_configured ? "✓ Telethon готов" : "Telethon установлен (нужны api_id / api_hash)")
      : "Telethon не установлен (опционально: pip install telethon)";
    const errLine = data.last_error ? `<br><span style="color:#f87171;">Последняя ошибка: ${data.last_error}</span>` : "";
    box.innerHTML = `<strong>Контур А (Бот):</strong> ${botState}<br><strong>Контур Б (Аккаунт):</strong> ${clientState}${errLine}`;
  }
  if (el("tgOwnerId") && document.activeElement !== el("tgOwnerId")) {
    el("tgOwnerId").value = data.owner_user_id || "";
  }
  if (el("tgBotToken") && document.activeElement !== el("tgBotToken") && !el("tgBotToken").value && data.bot_token_masked) {
    el("tgBotToken").placeholder = `Сохранён (${data.bot_token_masked})`;
  }
  if (el("tgAutoMediaCheck")) el("tgAutoMediaCheck").checked = Boolean(data.auto_send_media);
  if (el("tgApiId") && document.activeElement !== el("tgApiId")) el("tgApiId").value = data.api_id || "";
  if (el("tgApiHash") && document.activeElement !== el("tgApiHash") && !el("tgApiHash").value && data.api_hash_masked) {
    el("tgApiHash").placeholder = `Сохранён (${data.api_hash_masked})`;
  }
  if (el("tgPhone") && document.activeElement !== el("tgPhone")) el("tgPhone").value = data.phone || "";
}

async function refreshTelegramStatus() {
  try {
    const res = await fetch("/api/telegram/status", { cache: "no-store" });
    if (res.ok) applyTelegramState(await res.json());
  } catch {}
}

async function toggleTelegramState() {
  try {
    const res = await fetch("/api/telegram/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !state.telegramEnabled }),
    });
    if (res.ok) {
      const data = await res.json();
      applyTelegramState(data);
      setComposerHint(
        data.enabled
          ? "СВЯЗНОЙ: ТЕЛЕГРАМ ВКЛЮЧЁН // ПРИЁМ КОМАНД С ТЕЛЕФОНА АКТИВЕН"
          : "СВЯЗНОЙ: ТЕЛЕГРАМ ВЫКЛЮЧЕН"
      );
    }
  } catch {}
}

async function saveTelegramConfig() {
  const msg = el("tgSaveMsg");
  if (msg) { msg.style.color = "#56f0ff"; msg.textContent = "Сохраняю..."; }
  try {
    const payload = {
      owner_user_id: el("tgOwnerId")?.value.trim() || "",
      auto_send_media: Boolean(el("tgAutoMediaCheck")?.checked),
      api_id: el("tgApiId")?.value.trim() || "",
      phone: el("tgPhone")?.value.trim() || "",
    };
    const tok = el("tgBotToken")?.value.trim();
    if (tok) payload.bot_token = tok;
    const ah = el("tgApiHash")?.value.trim();
    if (ah) payload.api_hash = ah;

    const res = await fetch("/api/telegram/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      applyTelegramState(await res.json());
      if (el("tgBotToken")) el("tgBotToken").value = "";
      if (el("tgApiHash")) el("tgApiHash").value = "";
      if (msg) { msg.style.color = "#34d399"; msg.textContent = "✓ Сохранено в data/telegram_secret.json (вне Git)"; }
    }
  } catch (err) {
    if (msg) { msg.style.color = "#f87171"; msg.textContent = "Ошибка сохранения: " + err.message; }
  }
}

async function testTelegramConnection() {
  const msg = el("tgSaveMsg");
  if (msg) { msg.style.color = "#56f0ff"; msg.textContent = "Проверяю связь с Bot API..."; }
  try {
    const res = await fetch("/api/telegram/test", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      if (msg) { msg.style.color = "#f87171"; msg.textContent = data.detail || "Ошибка проверки"; }
      return;
    }
    if (data.state) applyTelegramState(data.state);
    if (msg) { msg.style.color = "#34d399"; msg.textContent = "✓ " + (data.message || "Связь есть!"); }
  } catch (err) {
    if (msg) { msg.style.color = "#f87171"; msg.textContent = "Сбой сети: " + err.message; }
  }
}

init();
window.addEventListener("pagehide", () => navigator.sendBeacon("/api/shutdown"));







