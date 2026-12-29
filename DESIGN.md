---
name: "Tacitus"
description: "Lettera: a quiet, rounded Olivetti office object where every Contatto owns a flat colour field."
colors:
  "page-light": "#e9e7e1"
  "rail-light": "#dfe5e2"
  "surface-light": "#faf9f6"
  "selected-light": "#ffffff"
  "input-light": "#ffffff"
  "text-light": "#1c1c1a"
  "muted-light": "#64635c"
  "line-light": "#d3d0c7"
  "action-light": "#d2322d"
  "on-action-light": "#ffffff"
  "outgoing-light": "#dce5ee"
  "incoming-light": "#eeece6"
  "secure-light": "#2f8a83"
  "danger-light": "#a13d3b"
  "focus-light": "#2f5aa8"
  "field-cobalt-light": "#2f5aa8"
  "field-ochre-light": "#d99a1e"
  "field-teal-light": "#2f8a83"
  "field-violet-light": "#6d4c9a"
  "field-olive-light": "#6e8b3d"
  "field-brick-light": "#c25b3a"
  "page-dark": "#111110"
  "rail-dark": "#1a1e1d"
  "surface-dark": "#1c1c1a"
  "selected-dark": "#2a2f2d"
  "input-dark": "#252523"
  "text-dark": "#efede7"
  "muted-dark": "#a29f97"
  "line-dark": "#343330"
  "action-dark": "#e8463b"
  "outgoing-dark": "#22344a"
  "incoming-dark": "#2a2a27"
  "secure-dark": "#4fb0a7"
  "danger-dark": "#f0a39a"
  "focus-dark": "#8fb0f0"
  "field-cobalt-dark": "#4f79c4"
  "field-ochre-dark": "#d9a13a"
  "field-teal-dark": "#3e9c94"
  "field-violet-dark": "#8a6bbe"
  "field-olive-dark": "#85a050"
  "field-brick-dark": "#d0704f"
  "page-retro": "#050806"
  "rail-retro": "#0b130d"
  "surface-retro": "#08100a"
  "selected-retro": "#13261a"
  "input-retro": "#0e1a11"
  "text-retro": "#b6f2ae"
  "muted-retro": "#7fb279"
  "line-retro": "#1f3523"
  "action-retro": "#ffb000"
  "on-action-retro": "#140e00"
  "outgoing-retro": "#133a1f"
  "incoming-retro": "#0f1c13"
  "secure-retro": "#55ff55"
  "danger-retro": "#ff8a7a"
  "field-cyan-retro": "#55ffff"
  "field-yellow-retro": "#ffff55"
  "field-green-retro": "#55ff55"
  "field-magenta-retro": "#ff55ff"
  "field-lilac-retro": "#aaaaff"
  "field-orange-retro": "#ff8855"
  "page-evangelion": "#060405"
  "rail-evangelion": "#0b0607"
  "surface-evangelion": "#090506"
  "selected-evangelion": "#1b0e09"
  "input-evangelion": "#060405"
  "text-evangelion": "#f4e8dc"
  "muted-evangelion": "#bfa38c"
  "line-evangelion": "#f0872447"
  "action-evangelion": "#f08724"
  "on-action-evangelion": "#060405"
  "outgoing-evangelion": "#1d0f06"
  "incoming-evangelion": "#0f0809"
  "secure-evangelion": "#5ee39b"
  "danger-evangelion": "#ff473e"
  "focus-evangelion": "#f08724"
  "field-amber-evangelion": "#f08724"
  "field-blue-evangelion": "#4c96ff"
  "field-mint-evangelion": "#5ee39b"
  "field-violet-evangelion": "#b37bff"
  "field-vermilion-evangelion": "#ff5a36"
  "field-gold-evangelion": "#f2d16b"
typography:
  brand:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    letterSpacing: ".3em"
  title:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.25
  name:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.25
  section-label:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    letterSpacing: ".08em"
  body:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: "22px"
  body-mobile:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "20px"
  status:
    fontFamily: "'Archivo Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.35
  typewriter:
    fontFamily: "'Courier Prime', ui-monospace, monospace"
    fontSize: "11px"
    lineHeight: 1.3
  retro-voice:
    fontFamily: "'VT323', ui-monospace, monospace"
    fontSize: "calc(15px * 1.2)"
    fontWeight: 400
  retro-reading:
    fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace"
    fontSize: "14px"
    lineHeight: "22px"
  evangelion-voice:
    fontFamily: "'Barlow Condensed', ui-sans-serif, system-ui, sans-serif"
    fontSize: "calc(15px * 1.06)"
    fontWeight: 600
  evangelion-reading:
    fontFamily: "'Share Tech Mono', ui-monospace, monospace"
    fontSize: "14.5px"
    lineHeight: "22px"
  evangelion-kanji:
    fontFamily: "'Shippori Mincho B1', serif"
    fontWeight: 800
    transform: "scaleX(0.76)"
rounded:
  "panel": "20px"
  "bubble": "16px"
  "row": "14px"
  "control": "12px"
  "pill": "999px"
  "circle": "50%"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
components:
  button-primary:
    backgroundColor: "{colors.action-light}"
    textColor: "{colors.on-action-light}"
    rounded: "{rounded.pill}"
    padding: "8px 12px"
  button-secondary:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.text-light}"
    rounded: "{rounded.pill}"
    padding: "8px 12px"
  button-danger:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.danger-light}"
    rounded: "{rounded.pill}"
    padding: "8px 12px"
  input:
    backgroundColor: "{colors.input-light}"
    textColor: "{colors.text-light}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  contact-row:
    backgroundColor: "{colors.rail-light}"
    textColor: "{colors.text-light}"
    typography: "{typography.name}"
    rounded: "{rounded.row}"
    padding: "10px 12px"
  contact-selected:
    backgroundColor: "{colors.selected-light}"
    textColor: "{colors.text-light}"
    rounded: "{rounded.row}"
    padding: "10px 12px"
  avatar:
    backgroundColor: "{colors.field-cobalt-light}"
    textColor: "{colors.on-action-light}"
    rounded: "{rounded.circle}"
    size: "40px"
  conversation-band:
    backgroundColor: "{colors.field-cobalt-light}"
    textColor: "{colors.on-action-light}"
    typography: "{typography.title}"
    padding: "10px 12px 10px 24px"
  message-incoming:
    backgroundColor: "{colors.incoming-light}"
    textColor: "{colors.text-light}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "8px 12px"
  message-outgoing:
    backgroundColor: "{colors.outgoing-light}"
    textColor: "{colors.text-light}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "8px 12px"
  composer:
    backgroundColor: "{colors.input-light}"
    textColor: "{colors.text-light}"
    rounded: "{rounded.pill}"
    height: "52px"
  send:
    backgroundColor: "{colors.action-light}"
    textColor: "{colors.on-action-light}"
    rounded: "{rounded.circle}"
    size: "52px"
  unread:
    backgroundColor: "{colors.action-light}"
    textColor: "{colors.on-action-light}"
    rounded: "{rounded.pill}"
    height: "22px"
---
# Design System: Tacitus

## Overview

**Creative North Star: "Lettera"**

Tacitus is a quiet Olivetti office object, rounded and precise. The Olivetti graphic programme (Giovanni Pintori's flat colour fields, the Lettera 22, the M24 personal computer) lends four things only: type, palette, density and one signature move. The two-pane layout is the user's fixed constraint; the world never reorganises it.

The signature move: every Contatto owns a flat colour field. It colours their initial avatar and the band of their open Conversazione, so you always know who you are writing to. Red is Olivetti's voice for action and is spent only on sending and on unread counts.

Light ("Lettera 22") is warm grey paper with an azure-green rail. Dark ("Notte") keeps the same roles at night. Both `light` and `dark` layer floating controls, conversation chrome and overlays in **Option 1 ("Vetro Satinato")** frosted Liquid Glass so messages, albums and contacts visibly glide behind translucent frosted surfaces while preserving identical box dimensions. Rétro ("M24") is a flat green phosphor screen with a CGA field palette and an amber action colour; it keeps the same shapes and spacing with no glass effects. Evangelion ("MAGI/NERV", inspired by 1995 EVA-UI Original) is an obsidian and phosphor-amber command console with rectilinear `0px` geometry, subtle CRT halation, a Status Plate MAGI conversation header, emergency hazard stripes on destructive alerts and error toasts, and a faint AT-Field hex backdrop on empty/onboarding surfaces—while preserving identical layout metrics across all four themes (`light` / `dark` / `retro` / `evangelion`).

**Key Characteristics:**

- One topology, spacing rhythm and fixed structural metrics across all four themes (`light` / `dark` / `retro` / `evangelion`), guaranteeing zero layout shift when switching themes.
- Light, Dark and Rétro share rounded Olivetti geometry; Evangelion switches corners to rectilinear `0px` console edges without changing box dimensions.
- Flat colour fields identify people; in `light` and `dark`, floating chrome and overlays use restrained Vetro Satinato frosted glass (`backdrop-filter`) over scrolling content, while `retro` and `evangelion` remain completely flat (Evangelion limits glow to subtle CSS halation on active/alarm elements).
- Desktop is relaxed: 16px reading text, 40px avatars, a 52px composer.
- One Conversazione at a time on phones, its band running under the status bar.

## Colors

Restrained neutrals tinted from each theme's world, six contact fields, and one action colour. Frontmatter values are the literal `:root` variables in `frontend/src/index.css`; the suffix names the theme.

### Primary

- **Olivetti Red** (`action-*`; amber in rétro and phosphor amber `#f08724` in evangelion): send, primary buttons, unread badges and the caret. Nothing else carries the action colour.

### Secondary

- **Contact Fields** (`field-*`, six per theme): avatar fills and the open Conversazione's band (or the Status Plate's left bar, bottom edge and solid avatar in evangelion). `contactField()` hashes the Tacitus ID, so a Contatto keeps its colour. Each field has a paired ink (`--field-ink-N`) with sufficient contrast; ochre and olive take dark ink, and evangelion pairs amber, blue, mint, violet, vermilion and gold fields with dark obsidian ink.

### Neutral

- **Paper / Night / Phosphor / Obsidian** (`page-*`): the outer canvas.
- **Rail** (`rail-*`): the navigation column, whose tint carries the shell's colour.
- **Reading Plane** (`surface-*`): the opaque Conversazione and every dialog.
- **Selection** (`selected-*`): the selected contact row and emoji suggestion.
- **Ink and Muted** (`text-*`, `muted-*`): primary and secondary text; muted carries status, timestamps and section labels.
- **Bubbles** (`outgoing-*`, `incoming-*`): direction is shown by tone and alignment.
- **Secure** (`secure-*`): the filled status dot of a Sessione sicura and an online relay. Other states use a hollow ring.
- **Danger** (`danger-*`): destructive actions and error states; in evangelion (`#ff473e`), paired with emergency hazard stripes on destructive AlertDialogs and error toasts.

**The Red Acts Rule.** Red (amber in rétro and evangelion) marks only what acts or demands attention now: send, primary action, unread. Never decoration, never a state label.

**The Field Belongs to a Person Rule.** Contact fields identify a Contatto and nothing else; never use them for UI chrome, states or categories.

## Typography

**Interface and reading:** Archivo (self-hosted variable). **Typewriter:** Courier Prime for timestamps, Tacitus IDs and the relay status. **Rétro:** VT323 is the interface voice (brand, names, labels, buttons), scaled by `--ui: 1.2` inside fixed pixel line-heights so switching themes never shifts layout; JetBrains Mono carries messages (`14px/22px` desktop, `13.5px/20px` phone to match Archivo's advance width), statuses and the composer, and also the typewriter role. **Evangelion:** Barlow Condensed is the interface voice (`--ui: 1.06` inside the same fixed pixel line-heights); Share Tech Mono carries messages (`14.5px/22px` desktop), statuses, the composer and the typewriter role; Shippori Mincho B1 (`800`, horizontally compressed via `scaleX(0.76)`) is reserved strictly for decorative `aria-hidden` HUD kanji accents with empty CSS alt-text (`""`) so assistive technologies ignore them.

### Hierarchy

- **Brand:** TACITUS 16px semibold, .3em tracking (rétro .12em).
- **Title:** Conversazione band name 17px semibold; 16px on phones.
- **Name:** contact names 15px semibold (16px on phones), single line with ellipsis.
- **Section label:** 12px semibold uppercase, .08em tracking, muted.
- **Body:** messages 16/22 desktop, 15/20 phone; composer 16px.
- **Status:** 13px muted with a 7px dot; 12px in the phone band.
- **Typewriter:** 11px timestamps, 12px relay status.

**The Two Voices Rule.** Rétro and Evangelion change the interface voice, never the readability of messages or the geometry of the shell: messages and composer stay in a clean monospace, and switching between `light`, `dark`, `retro` and `evangelion` causes zero layout shift.

## Layout

The desktop shell sits 16px from the viewport edges: a 340px rail, a 12px gap and a flexible Conversazione. The rail stacks a 60px brand row, the contact list, and the local identity row. The Conversazione stacks the coloured band (≥64px), the history and the composer. The message lane's side padding is `clamp(24px, 9vw, 160px)`; bubbles cap at `min(70%, 560px)`. Above 720px the rail collapses to a 76px avatar column that keeps accessible names, states and unread counts.

At 720px and below the shell is edge-to-edge on the rail colour. The list view shows the brand row (with the safe-area inset), contacts and the identity row. An open Conversazione replaces all of it, header included: its band starts under the status bar and holds back, avatar, name, state and options. Settings are reached from the list.

The document never scrolls: `html` and `body` hide overflow and overscroll, and only the history and contact list scroll, with contained overscroll. The shell tracks `visualViewport` height and offset during keyboard transitions. On iPhone, follow the viewport until the browser toolbar settles so the composer stays above the keyboard. Bottom controls use safe-area insets.

## Elevation & Depth

In **Light** and **Dark**, Tacitus uses **Option 1 ("Vetro Satinato")** frosted Liquid Glass strictly scoped to `:root[data-theme='light']` and `:root[data-theme='dark']`:

- **Real see-through scrolling in `.conversation`**: `.messages-area` spans rows `1 / 4` (`z-index: 1`) while the `64px` `.conversation-title` band (`grid-row: 1; z-index: 4`) and floating `.conversation-composer` (`grid-row: 3; z-index: 4; pointer-events: none` with interactive children) float above it, so text messages and photo albums visibly scroll behind both frosted surfaces with zero layout shift.
- **Satin frosted materials**: tinted translucent contact-field header (`color-mix(in srgb, var(--field) 74%/72%, transparent)` + `blur(20px) saturate(195%/190%)`), frosted floating composer pill (`blur(22px) saturate(190%)`), frosted sidebar header, footer and sticky `Conversazioni` bar (`blur(20px) saturate(185%)`), and frosted overlays/dialogs/menus/jump pills/toasts (`blur(18–24px)` with top specular hairline and soft depth shadow). Modal backdrops (`.app-dialog-overlay`) carry a light `blur(6px)`.
- **Accessibility fallbacks**: `@media (prefers-reduced-transparency: reduce)` and `@media (forced-colors: active)` remove `backdrop-filter` cleanly and restore opaque surfaces and high-contrast `ButtonText` borders.

**Rétro** and **Evangelion** remain 100% opaque and flat (no `backdrop-filter`, no `.messages-area` row-spanning). Overlays in those themes share `--overlay-shadow`. In **Evangelion**, active and alarm elements carry subtle CSS halation glow evoking 1995 CRT phosphor bloom, empty and onboarding surfaces display a subtle AT-Field hex pattern backdrop, and destructive AlertDialogs and error toasts display emergency hazard stripes. Across all themes, error toasts auto-dismiss after 5 seconds with a smooth exit transition. The photo viewer is a near-black full-screen lightbox in every theme.

**The Motivated Glass Rule.** Vetro Satinato frosted translucency belongs strictly to floating chrome and overlays in `light` and `dark` where content scrolls beneath; message bubbles stay calm and opaque, `retro` and `evangelion` stay untouched, and switching themes never moves the shell.

## Shapes

Light, Dark and Rétro share the same rounded geometry: 20px panels and dialogs, 16px bubbles, 14px rows and photo tiles, 12px fields, pill buttons, toasts and composer, circular avatars, icon buttons and send, and 6px checkbox corners. **Evangelion** switches panels (including `.conversation`), dialogs, rows, bubbles, fields, buttons, toasts, composer, avatars and tiles to rectilinear `0px` command-console geometry while keeping every box dimension and line-height fixed so theme switches cause zero layout shift. Lucide outline icons use a 1.75 stroke; the send mark is the filled custom arrow.

## Components

### Buttons

Shared buttons are pills with a minimum 44px height and medium-weight labels. Secondary is the default. Primary uses the action colour; danger uses danger text and border; ghost has no fill. Hover uses the selection tone; disabled buttons drop to 50% opacity, except send. Icon buttons are 44px circles (40px inside the composer, 38px on phones).

### Inputs / Fields

Fields use the input surface, a 1px line border, 12px corners and the reading font. Checkboxes are 20px with a 44px label target; checked fills with the ink colour.

### Navigation

Contact rows are 60px desktop and 64px phone, with 40/44px field-coloured avatars, a single-line name and status, and an unread pill on the right. Contacts with a local-only nickname show a quiet monochrome Lucide `PenLine` icon (`.contact-renamed-icon`) beside the truncated single-line name while keeping the original nickname discoverable via tooltip and global search, without changing row height across any theme. Selection fills the row with the selection tone. Offline and reactivation-required rows dim their avatar to 45%. Intents and blocked identities use a dashed empty avatar.

A profile photo fills the existing avatar box. Preserve the box dimensions and theme shape when falling back to an initial. Group and saved-message rows retain their own icons.

A long press on a chat row starts multiple selection and selects that chat. Scrolling, dragging or cancelling the pointer cancels the gesture. Keep the ordinary click for opening a chat and the right click for its menu. Keyboard users can start selection with `Ctrl+Space` and leave with `Esc`.

The settings footer opens the release notes and shows the version with its *Novità* or *Letto* badge. The GitHub link stays in the app header.

### Conversation band

The signature component: in Light, Dark and Rétro, the open Conversazione's header is filled with the Contatto's field and set in its ink, the avatar inverts (ink fill, field letter), and Riattiva becomes an outlined pill in the band's ink. In **Evangelion**, the header becomes a **Status Plate MAGI**: a dark obsidian console plate carrying the Contatto's colour field as a left accent bar, bottom edge hairline and solid field-coloured avatar, while preserving the fixed `64px` band height. When a Contatto is renamed locally, the band pairs the displayed name with the monochrome `PenLine` icon and places a single-line `originale: <nick>` hint inline on the status row so the `64px` height stays fixed with zero layout shift across all four themes (`light`, `dark`, `retro`, `evangelion`).

### Contact settings & local nicknames

Local-only contact nicknames are edited inline inside Contact Settings (`.contact-local-nickname-form`) with no nested modal, showing `Nickname originale: <nick>` alongside save and restore-original actions. The same quiet monochrome `PenLine` cue marks renamed contacts in sidebar rows, the `64px` conversation band, and group message sender labels with single-line ellipsis truncation and zero layout shift across all four themes.

### Composer

A pill holding photo, emoji and the auto-growing textarea (44–144px), with the 52px circular send beside it (44px on phones). Focus anywhere outlines the whole group. The placeholder never wraps. The smile button opens a single picker with Emoji, Sticker and GIF tabs. Keep search, recent items and pack management within that panel.

### Saved messages

Align messages saved from a chat on the left. Place the source avatar beside the bubble and the source name above the content. Use the name to jump to the original message when available. Personal notes stay on the right.

### Ultra Privacy

Cover the content of each message in the open history with particles. Keep timestamps, delivery indicators, chat rows, headers and the composer visible. Reveal one message for up to 12 seconds on a click, tap or keyboard activation. The first gesture only reveals the content. Re-cover it on Escape or loss of focus. Keep particles static when the device requests reduced motion.

### Photos

Album tiles are a two-column grid of 4:3 tiles with 14px corners; a single photo keeps its own aspect up to 320px. Inside Contact and Group settings, the Media gallery renders a three-column grid of distinct 1:1 square tiles inside a dedicated scroll container (`.chat-media-scroll`) so rows never compress or overlap, lazy-loading albums in batches and releasing them on close. The viewer is a full-screen lightbox showing only a counter, download and close. Ctrl+wheel or pinch zooms; the plain wheel, arrows and swipe browse every photo in the Conversazione.

### Inline media

Show each sticker or GIF once, preserving its aspect ratio. Omit the document card, filename, size and download button for these items. A video shows its first frame and playback controls in the conversation. Pause playback and release decoded media when it leaves the viewport.

## Do's and Don'ts

### Do:

- **Do** give each Contatto its field through `data-field={contactField(id)}`, never a hard-coded colour.
- **Do** keep red/amber for send, primary actions and unread only.
- **Do** keep 44px targets, visible focus, safe areas and the visual-viewport behaviour.
- **Do** keep consent, offline states, errors and destructive actions explicit in text; a dot never replaces its label.
- **Do** scale every interface-voice size by `var(--ui)` within fixed pixel line-heights so rétro (`1.2`) and evangelion (`1.06`) stay legible with zero layout shift.
- **Do** keep decorative Evangelion HUD kanji `aria-hidden` (with empty CSS alt-text `""`) and auto-dismiss error toasts after 5 seconds with a smooth exit transition.
- **Do** keep chat history rendering windowed (lazy-loading older/newer chunks) and media grids wrapped in an independent scroll container so every photo stays individually visible.

### Don't:

- **Don't** apply Liquid Glass (`backdrop-filter`) to `retro` or `evangelion`, to resting message bubbles, or without `@media (prefers-reduced-transparency: reduce)` and `@media (forced-colors: active)` fallbacks.
- **Don't** use contact fields for anything but people.
- **Don't** set messages or the composer in interface/display voices (VT323, Barlow Condensed or Shippori Mincho B1).
- **Don't** let the document scroll; scroll the history and list only.
- **Don't** infer secure-session readiness, delivery or last activity from decorative indicators.
- **Don't** put `max-height` directly on a CSS Grid of `aspect-ratio: 1 / 1` tiles or mount thousands of messages/albums eagerly on chat open.
- **Don't** let theme switches (`light` / `dark` / `retro` / `evangelion`) alter structural shell heights, control heights, or line-heights.
