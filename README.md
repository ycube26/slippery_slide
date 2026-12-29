# Slippery Slide — Sliding Puzzle Simulator & Trainer

A zero-dependency, browser-based speedsliding simulator, trainer, optimal/constructive solver, and solve replay workbench. Inspired by the offline-first, dark slate-navy workbench aesthetic of [ycube26/FMC_trainer](https://github.com/ycube26/FMC_trainer).

## Features

- **Arbitrary Grid Sizes**: Support for `2×2` through `10×10` grids (including rectangular `W×H` dimensions) with quick presets and keyboard shortcuts for every size from `3×3` through `10×10`.
- **Low-Latency Controls**:
  - **Hover-to-slide** (default for high-TPS mouse speedsliding) and **Click-to-slide** toggle.
  - Hold `Shift` in **Hover-to-slide** mode to temporarily pause turning (hover, click, and keyboard) with a dashed amber border indicator and zero phantom slides on release.
  - Multi-tile row/column slides.
  - Keyboard (`Arrows`, `WASD`, `IJKL`) with configurable tile-movement vs. blank-movement mapping.
  - Touch tap and directional swipe support.
- **Practice Modes**:
  - **Standard**, **Marathon** (`5`, `10`, `20`, `42`, or custom `2–500` puzzles), and **Relay** (`2×2 → 4×4`, `2×2 → 5×5`, `3×3 → 5×5`, or custom `2–20` puzzle sequence builder with arbitrary square/rectangular stages).
  - **Sub-step Drills**: Fringe, Last 2 Rows, and Last `3×3`.
  - **Custom Scramble Editor**: Paste space-separated or SlidySim `/`-separated row notation (`4 1 3/7 2 6/5 8 0`), apply move sequences, or click two tiles to swap with live solvability parity checking and one-click parity fix.
- **Timing, Metrics & Session History**:
  - Auto-start timer on first move with optional 15 s WCA-style inspection countdown.
  - Single-Tile Moves (`STM`), Multi-Tile Moves (`MTM`), live `TPS`, and `U / D / L / R` compressed notation (`R3 U2 L`).
  - Switchable **Session Stats** metric (`Timer`, `Turn Speed`, or `Movecount`) with WCA-style trimmed averages (`Ao5`, `Ao12`, `Ao50`, `Ao100`), `Mo3`, and Personal Bests per category (assisted solves automatically excluded).
  - Multiple named **Sessions** (create, rename inline, switch, delete) with isolated stats and History filtering.
  - Clickable **Scramble** column in **History & Stats** using SlidySim `/`-separated row notation (click to copy).
  - Retried scrambles (**Retry Same** / `R` and History **Retry**) run as uncounted practice attempts excluded from Session Stats, Recent Solves, and History.
  - Persistent `localStorage` session store with JSON Export / Import / Clear.
- **Web Worker Solver & Replay Workbench**:
  - Exact **4×4 Walking Distance (`24,964` states) + Linear Conflict IDA\*** solver for optimal solutions up to 16 cells, with weighted fallback if a deep scramble exceeds the time budget.
  - Constructive **Fringe / Layer-by-Layer reduction solver** with optimal `3×3` endgame for `5×5` through `10×10` and rectangular grids.
  - Step-by-step and real-time solve replay synced to your per-puzzle color scheme, font, border thickness, and number base, with clickable notation chips, playback speed controls, optimality comparison, and side-by-side solver playback.
- **Customization & Per-Puzzle Color Schemes**:
  - Dark (default) and Light themes, plus a 4×4 Fringe **15-puzzle** SVG logo and favicon.
  - Configurable **Number Font** (7 font stacks), **Number Size** (`50%–150%`), per-puzzle **Number Base** (`2–36` direct numeric input), **Border Thickness** (`0–6 px`), and slide animation speed (`0 ms` instant snap to `120 ms` smooth), with two-way synced numeric text inputs next to every Settings slider.
  - Built-in tile color schemes matching **SlidySim's standard alternating Row/Column Fringe rainbow scheme** (`Fringe (SlidySim Standard)`, `Fringe (L-Layers)`, `Rows`, `Columns`, `Diagonal Rainbow`, `Monochrome`) plus **Custom Image** overlay.
  - **Per-Puzzle Custom Color Scheme & Grids Editor**: Isolated saved schemes and active selection per puzzle size (`W×H`), multi-layer stacking (`Row Grids`, `Column Grids` with optional within-block sub-schemes like `Fringe`, `Rows`, `Columns`, `Halves`, `Diagonal`, or `Checkerboard`, plus `Fringe`, `Rows`, `Columns`, `Diagonal`, `Mono`, or per-tile `Custom Paint`), confirmation prompt when clicking a scheme template, visual color picker plus `#rrggbb` hex inputs across every layer mode, per-layer preview strip toggle for the next layer or saved scheme, locked shaded grid blocks (tiles that are shaded cannot be moved via hover, click, touch, or keyboard, including multi-tile slides through shaded tiles), configurable shade darkness, drag-and-drop reordering (or `↑` / `↓`), delete controls in the editor and Settings, rebindable saved-scheme cycling keys, and JSON export/import.
  - URL-shareable challenges (`?size=4x4&state=...`), Retry Same Scramble (`R`), and toggleable Web Audio cues.

## Quick Start

Serve the repository root with any static HTTP server (ES modules require HTTP rather than `file://`):

```bash
python3 -m http.server 8000
```

Then open `http://127.0.0.1:8000/` in a modern browser.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Arrows` / `WASD` / `IJKL` | Slide tile |
| `Hold Shift` | Temporarily pause turning in Hover-to-slide mode |
| `3`–`9`, `0` | Switch puzzle size (`3×3`–`9×9`, `0` for `10×10`) |
| `1` / `2` | Previous / next color scheme layer (Grids mode) |
| `-` / `=` | Cycle focused grid block (shades and locks other blocks) |
| `[` / `]` (rebindable in Settings) or `C` (`Shift+C`) | Previous / next saved color scheme |
| `Space` | Generate new scramble |
| `R` | Retry exact same scramble (uncounted practice attempt) |
| `H` | Request next solver hint (marks solve assisted) |
| `Z` | Undo last move (Custom mode) |
| `Esc` | Cancel active solver or close modal |

## Running Tests

The automated suite has zero external dependencies and runs under Node.js (or macOS JavaScriptCore):

```bash
npm test
```

```bash
node tests/run_all.mjs
```

```bash
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc -m tests/run_all.mjs
```

Tests verify solvability parity invariants, SlidySim `/` state parsing, move/notation compression, drill generators, per-puzzle color schemes, shaded tile locks, number base formatting, the exact `24,964`-state 4×4 Walking Distance table, optimal IDA\* solutions on `3×3` (including the 31-move hardest state) and `4×4`, the constructive Fringe solver across `5×5`, `6×6`, `8×8`, and rectangular grids, WCA trimmed average math, custom Marathon/Relay config, and shareable URL encoding.

## Deployment

A GitHub Actions workflow at `.github/workflows/deploy-pages.yml` runs `node tests/run_all.mjs`, assembles `dist/` (including `index.html`, `styles.css`, `favicon.svg`, `LICENSE`, and `src/`), and deploys to GitHub Pages on every push to `main`.

To enable deployment on GitHub:
1. Push the `main` branch to your GitHub repository.
2. Open **Settings → Pages** in the repository.
3. Under **Build and deployment → Source**, select **GitHub Actions**.

## License

Released under the [MIT License](LICENSE).
