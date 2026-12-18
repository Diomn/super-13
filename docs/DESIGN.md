# DESIGN.md — Сверх-13 (Единый Борт / Нью-Вегас 2099, v2.0)

## 1. Visual Concept & Theme Architecture
- **Mode:** Strictly **DARK MODE ONLY** (`#050508` void obsidian, never white or light-gray cards).
- **Unified Skeleton + 3 Switchable Themes (`data-theme` in `static/theme.css`):**
  1. **`crysis` (Default Base):** Crysis 2 Nanosuit tactical HUD — matte obsidian hexagonal mesh, crisp icy-cyan (`#00E5FF`) accents, tactical framing brackets, warm amber (`#FDAF1E`) telemetry.
  2. **`cyberpunk` (Netrunner):** Sharp chamfered (angled) corners, high-contrast neon cyan (`#00E5FF`) + violet (`#842BD2`) rim lighting, glowing data lines.
  3. **`newvegas` (Retro-Futuristic):** Warm Pip-Boy amber-gold (`#FDAF1E` / `#F59E0B`) dominance, subtle CRT scanlines, vacuum-tube core warmth.
- **Shadow Mode (`Тень` ON):** Dynamically shifts active accents and outer core halo to neon violet (`#842BD2`) while keeping the warm amber core center.

## 2. Typography & Scale
- **Display / Headings:** `Exo 2` (700)
- **Body / UI:** `Ubuntu` / `Inter` (400–500)
- **Telemetry / Metrics / Code:** `Spline Sans Mono` / `JetBrains Mono` (600)
- **Zoom:** Controlled by `--s13-zoom` (default `1.35`, presets `100%–175%`). Fixed modals divide `vw`/`vh` by `var(--s13-zoom)` so the sticky header and `✕` button never leave the viewport.

## 3. Approved Screen Layouts (Russian Labels)
- **Topbar (`.topbar`, identical on all tabs):** Brand `Сверх-13 | 1.16.x`, 4 tabs (`Чат`, `Разбор`, `Фото`, `Видео`), telemetry pills (`LM Studio`, `RAM %`, amber `GPU VRAM 20GB`), utility buttons (`Сон`, `Настройки`).
- **Tab «Чат» (Main):**
  - Left collapsible session drawer (`+ Новый диалог` + history).
  - Center: Single unified assistant «Борт» with animated amber-and-cyan AI core orb (`БОРТ 13.0`). **NO** old 3-role bar (`[01 БОРТ] [02 КВАРЦ] [03 ТЕНЬ]`).
  - Message stream with generous bottom padding (`pb-28` / `112px`) so cards never overlap the floating dock.
  - Bottom floating composer: `#s13ModeDock` (`Слух`, `Своб. руки`, `Голос` | `Руки`, `📋` | `Тень`, `TG`) above the glass input capsule with animated voice equalizer bars, `Отправить`, and round glowing neon-turquoise mic button.
- **Tab «Фото» («Синт»):**
  - Full-width clean masonry gallery of finished artworks (no noisy corner brackets; clean at rest, subtle hover pill `3:4 • Z-Image` + zoom/download icons).
  - Bottom floating Synth Dock (matching Chat):
    - Row 1: 3 uniform dropdowns — model (`Z-Image-Turbo ▾`), resolution (`3:4 • 768×1024 ▾`), steps (`20 шагов ▾`).
    - Row 2: Prompt input capsule with **inline synthesis progress** — dimmed translucent warm amber fill (`rgba(253,175,30,0.16)`) + glowing edge + compact mono badge `СИНТЕЗ 78% • 19/24` inside the field, followed by equalizer bars, `Нарисовать`, and round cyan mic button.
- **Modal «Настройки»:**
  - Centered dark obsidian glass over dimmed/blurred workspace; sticky header with `✕` and sticky footer with `Esc — закрыть` and `Сохранить`.
  - 5 tabs: `Интерфейс`, `Аудио`, `Модели`, `Приложения`, `Telegram`.
  - «Интерфейс» tab features 3 theme preset cards (`Кризис`, `Киберпанк`, `Нью-Вегас`) with **pure CSS hover micro-animations** (tactical scanline for Crysis, cyan-violet sheen for Cyberpunk, warm CRT/tube pulse for New Vegas), zoom slider + presets, and tactile toggles.