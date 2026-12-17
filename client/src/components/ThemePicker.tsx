'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronUp, Palette } from 'lucide-react';
import { applyTheme, DEFAULT_THEME, resolveTheme, THEMES, THEME_STORAGE_KEY, type ThemeId } from '@/lib/theme';

export default function ThemePicker({ collapsed }: { collapsed: boolean }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<ThemeId>(DEFAULT_THEME);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selectedOption = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setSelected(resolveTheme(root.dataset.theme));
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    sync();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    selectedOption.current?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function selectTheme(theme: ThemeId) {
    applyTheme(theme);
    setSelected(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // The document still reflects the selected theme for this visit.
    }
  }

  const selectedName = THEMES.find(theme => theme.id === selected)?.name;

  return (
    <div
      ref={container}
      className="relative"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-label={`Theme: ${selectedName}`}
        aria-expanded={open}
        aria-controls={id}
        title={collapsed ? 'Change theme' : undefined}
        onClick={() => setOpen(value => !value)}
        className={`flex min-h-9 w-full items-center gap-2 rounded-lg border border-rail-control bg-rail-surface text-rail-ink hover:border-rail-accent ${collapsed ? 'justify-center' : 'px-2.5'}`}
      >
        <Palette aria-hidden="true" className="size-4 shrink-0 text-rail-accent" />
        {!collapsed && <><span className="flex-1 truncate text-left text-xs font-semibold">{selectedName}</span><ChevronUp aria-hidden="true" className={`size-3.5 ${open ? 'rotate-180' : ''}`} /></>}
      </button>
      <fieldset
        id={id}
        hidden={!open}
        className={`absolute z-30 w-56 max-w-[calc(100vw-6rem)] space-y-0.5 rounded-xl border border-rail-control bg-rail-surface p-2 shadow-lg ${collapsed ? 'bottom-0 left-full ml-3' : 'inset-x-0 bottom-full mb-2'}`}
      >
        <legend className="sr-only">Theme</legend>
        {THEMES.map(theme => (
          <label key={theme.id} className="relative flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 text-xs font-medium text-rail-ink hover:bg-sidebar-bg has-focus-visible:outline-2 has-focus-visible:outline-rail-accent">
            <input
              ref={theme.id === selected ? selectedOption : undefined}
              type="radio"
              name={`theme-${id}`}
              value={theme.id}
              checked={theme.id === selected}
              onChange={() => selectTheme(theme.id)}
              className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
            />
            <span aria-hidden="true" data-theme={theme.id} className="grid h-4 w-8 shrink-0 grid-cols-4 overflow-hidden rounded-sm border border-rail-control bg-sidebar-bg forced-color-adjust-none">
              <span className="h-full bg-sidebar-bg" />
              <span className="h-full bg-rail-accent" />
              <span className="h-full bg-bg-main" />
              <span className="h-full bg-accent" />
            </span>
            <span className="flex-1">{theme.name}</span>
            {theme.id === selected && <Check aria-hidden="true" className="size-3.5 shrink-0 text-rail-accent" />}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
