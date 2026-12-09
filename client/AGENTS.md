<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Tailwind CSS v4 Standards (Canonical Classes Required)
This project uses Tailwind CSS v4 (`@import "tailwindcss";` in `src/app/globals.css`). Always write canonical v4 utility classes so VS Code (`tailwindcss(suggestCanonicalClasses)`) emits zero warnings:

- **Gradients**: Use `bg-linear-to-*` (e.g. `bg-linear-to-r`, `bg-linear-to-tr`), **never** `bg-gradient-to-*`.
- **Spacing & Sizing (`w`, `h`, `min-w`, `max-w`, `min-h`, `max-h`, `p`, `m`, `gap`)**: Never use arbitrary pixel brackets like `[200px]` or `[380px]` when they divide cleanly onto the 4px spacing scale (`px / 4`):
  - `150px` -> `37.5` (`max-w-37.5`, `min-w-37.5`)
  - `180px` -> `45` (`max-w-45`)
  - `190px` -> `47.5` (`max-w-47.5`)
  - `200px` -> `50` (`w-50`, `min-w-50`, `min-h-50`)
  - `220px` -> `55` (`min-h-55`)
  - `240px` -> `60` (`max-w-60`, `min-w-60`)
  - `250px` -> `62.5` (`min-h-62.5`)
  - `280px` -> `70` (`max-w-70`)
  - `300px` -> `75` (`w-75`, `h-75`)
  - `340px` -> `85` (`max-h-85`)
  - `350px` -> `87.5` (`w-87.5`, `h-87.5`)
  - `380px` -> `95` (`max-h-95`)
  - `400px` -> `100` (`w-100`, `h-100`)
- **Flex / Shrink / Opacity / Shadows / Blur**: Use `shrink-0` (not `flex-shrink-0`), `grow` (not `flex-grow`), `shadow-xs` / `blur-xs` (not `shadow-sm` / `blur-sm` when xs is intended), and `scrollbar-none` instead of `[scrollbar-width:none]`.
- *(Note: Font-size tokens like `text-[10px]` / `text-[11px]` are fine because Tailwind v4 font sizes are not on the 4px spacing scale.)*
