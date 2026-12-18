# DESIGN.md — Сверх-13 (Единый Борт / Нью-Вегас 2099)

## 1. Visual Concept & Atmosphere
- **Theme:** Strictly **DARK MODE ONLY** (never use white, `#F9F9FF`, or light-gray surfaces).
- **Aesthetic Fusion:**
  - **Crysis 2:** Matte obsidian tactical frame, ultra-subtle hexagonal nanosuit mesh background, crisp modular borders.
  - **Cyberpunk 2077:** Translucent dark glassmorphism (`backdrop-filter: blur(12px)`), neon cyan & violet rim accents.
  - **Fallout: New Vegas:** Warm amber/gold vacuum-tube glow (`#FDAF1E`) for the AI core heart, GPU VRAM telemetry, and subtle retro-futuristic warmth.

## 2. Color Tokens (Strict Dark Palette)
- **Canvas / Background (Void Obsidian):** `#050508`
- **Panel / Glass Surface:** `rgba(11, 16, 26, 0.78)` with `1px solid rgba(46, 230, 197, 0.16)` border
- **Elevated Surface (Modals / Mode Dock / Composer):** `rgba(15, 22, 34, 0.90)`
- **Primary Accent (Cyber Cyan / Turquoise):** `#00E5FF` / `#2EE6C5` (active tabs, mic glow, waveform, active controls)
- **Secondary Accent (New Vegas Amber):** `#FDAF1E` / `#F59E0B` (AI core heart, GPU VRAM pill, active warnings)
- **Tertiary Accent (Shadow Violet):** `#842BD2` / `#A855F7` (ONLY for `Тень` / uncensored mode toggle and shadow state)
- **Text Primary:** `#F1F5F9`
- **Text Muted:** `#94A3B8`

## 3. Typography & Scale
- **Display / Headings / Brand:** `Exo 2` (Weight: 700)
- **Body / UI / Chat Text:** `Ubuntu` or `Inter` (Weight: 400–500)
- **Telemetry / Metrics / Code:** `Spline Sans Mono` or `JetBrains Mono` (Weight: 600)
- **Zoom Variable:** Controlled by `--s13-zoom` (default `1.35`, selectable `100%–175%` in Settings). All fixed modals/backdrops must divide `vw`/`vh` by `var(--s13-zoom)` so the header and close button (`✕`) never leave the viewport.

## 4. Real Application Structure (Keep All Elements)
This is a working desktop web UI (`127.0.0.1:8013`). Any redesign MUST keep the following structure and Russian labels:

### A. Top Header (`.topbar` — Ultra-minimal, single row)
- **Left:** Brand pill `Сверх-13 | 1.16.x` + 4 navigation tabs: `Чат`, `Разбор`, `Фото`, `Видео`.
- **Right:** Status/telemetry pills (`LM Studio`, `RAM %`, `GPU VRAM 20GB`) + only 2 utility buttons: `💤 Сон` and `⚙ Настройки`.

### B. Left Collapsible Drawer (`.history-drawer`)
- Narrow (`224px` wide), auto-collapses on narrow viewports.
- Contains button `+ Новый диалог` and the list of saved chat sessions.

### C. Main Workspace (4 Tabs)
1. **Чат (Default):**
   - Center stage: Role dock (`[ 01 БОРТ ]`, `[ 02 КВАРЦ ]`, `[ 03 ТЕНЬ ]`) or glowing circular AI Core orb (amber vacuum-tube center + animated cyan segmented rings) on faint hexagonal grid.
   - Message stream with dark glass bubbles and clean markdown/code blocks.
2. **Разбор:**
   - Dedicated view for deep code/log/screenshot analysis (`Кварц`).
3. **Фото («Синт»):**
   - 2-column grid (`minmax(240px, 300px) 1fr`): Left = prompt box (RU/EN auto-detect, mic dictation button), model selector (`Z-Image-Turbo`, `FLUX.2 klein`, `Qwen-Image`), aspect ratio (`1:1 • 1024×1024`, `16:9 • 1280×720`, `3:4 • 768×1024`), steps selector, `Нарисовать` button, progress bar. Right = dark masonry/grid gallery of generated concepts.
4. **Видео:**
   - Video generation workspace and local gallery skeleton.

### D. Bottom Floating Composer & Mode Dock (`#s13ModeDock`)
- **Row 1 — Compact Mode Dock (`#s13ModeDock`):** Centered glass capsule directly above the input field with 3 grouped clusters separated by thin vertical lines:
  - Voice cluster: `🎤 Слух`, `👂 Своб. руки`, `🔊 Голос`
  - PC Control cluster: `🦾 Руки`, `📋` (action log counter)
  - Mode cluster: `🕶 Тень` (turns violet when ON), `✈ TG` (Telegram bridge)
- **Row 2 — Voice & Text Input Capsule:**
  - Textarea input, Send button, and glowing neon-turquoise circular microphone button (`.voice-pulse-btn`) with animated audio waveform equalizer.

## 5. Modals & UX Rules
- All modals (`Настройки`, `Дорожная карта`, `Лог Рук`, image lightbox) MUST use dark glass surfaces, a sticky header with a visible `✕` close button, and close on both `Esc` and backdrop click.
- Never crowd the top header with extra toggles — operational toggles belong in `#s13ModeDock`.