## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The default five-label triage vocabulary is used. See `docs/agents/triage-labels.md`.

### Domain docs

This repo uses a multi-context layout. See `docs/agents/domain.md`.

### Release

Every completed feature or bug fix requires a SemVer bump, plain user-facing Italian `CHANGELOG.md` entry, annotated git tag, and published GitHub Release (with verified GHCR package workflows). Follow `.agents/skills/release/SKILL.md`.

### Frontend code

- Declare application functions and React components as `const name = () => {}`.
- React Error Boundaries are the sole exception: React requires them to be class components.
- JSX event properties reference named handlers; do not place handler bodies inline.
- Keep HTML in `frontend/src/ui/` components.
- Put tests in the owning module's `__test__/` directory and structure them as Given, When, Then.
- Do not create generic `utils`, `common`, or `constants` modules. Keep each fact with its owning domain or adapter.
- Validate untrusted input once at its adapter seam. Internal modules rely on typed invariants instead of silent fallbacks.
- Keep serializable application state in Redux. Keep keys, sockets, timers, listeners and cryptographic sessions outside Redux.

### Performance, media, and theme invariants

- **Instant chat opening & windowed history**: never mount the full message history of a conversation into the DOM at once. Render a bounded sliding window (initially ≤ 60 messages around the tail, saved scroll anchor, or jump target; capped at ≤ 160 mounted messages while scrolling) and lazy-load older/newer chunks on demand while preserving scroll position.
- **Bounded memory & O(1) lookups**: load encrypted album images from IndexedDB only for messages inside the active rendered window (or active media batch), release off-window/closed image blobs from React state, and never run linear `messages.find(...)` scans inside message render loops.
- **Individual media tiles without overlap**: wrap scrollable media grids in a dedicated scroll container (`.chat-media-scroll`); never apply `max-height` + `overflow-y` directly onto a CSS Grid with `aspect-ratio: 1 / 1` children. Every photo must render as its own distinct, non-overlapping square tile and open individually in `PhotoViewer`.
- **Zero layout shift across themes (`light` / `dark` / `retro`)**: switching themes must never move or resize the interface. Keep structural shell row heights (`.app-shell`, `.conversation-title`, `.panel-title`, `.contact`, `.local-identity`), form controls (`input`, `select`, `button`), and UI-voice `line-height` values fixed in explicit pixels across all themes, and calibrate retro font sizes (`--ui`, `--reading-size`) to fit inside those fixed metrics.
- **Regression tests required**: every bug fix or performance/layout/theme invariant above must be covered by automated regression tests so it cannot reoccur.
