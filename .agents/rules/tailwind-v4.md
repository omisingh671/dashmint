---
description: Enforce Tailwind CSS v4 canonical utility classes across Dashmint client components
---

# Tailwind CSS v4 Canonical Class Guide

Dashmint (`client/`) uses Tailwind CSS v4 (`@import "tailwindcss";`). Whenever writing or editing JSX `className` strings:

1. **Always use `bg-linear-to-*`**, never `bg-gradient-to-*`.
2. **Convert pixel widths/heights on the 4px scale (`N / 4`) to standard numeric utilities** instead of `-[Npx]` (e.g. `w-75` instead of `w-[300px]`, `max-w-37.5` instead of `max-w-[150px]`, `max-h-95` instead of `max-h-[380px]`, `min-h-62.5` instead of `min-h-[250px]`).
3. **Use `scrollbar-none`** instead of `[scrollbar-width:none]`.
4. **Use `shrink-0`, `shadow-xs`, `backdrop-blur-xs`** cleanly per v4 naming.
