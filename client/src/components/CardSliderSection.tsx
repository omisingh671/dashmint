'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronLeft, ChevronRight, LayoutGrid, Rows3 } from 'lucide-react';

interface CardSliderSectionProps<T> {
  title: string;
  subtitle: string;
  viewAllHref: string;
  viewAllLabel: string;
  items: T[];
  getKey: (item: T) => string;
  renderCard: (item: T) => React.ReactNode;
  emptyState: React.ReactNode;
}

export default function CardSliderSection<T>({
  title,
  subtitle,
  viewAllHref,
  viewAllLabel,
  items,
  getKey,
  renderCard,
  emptyState
}: CardSliderSectionProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<'slider' | 'grid'>('slider');
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(true);

  const showSliderControls = items.length > 3;
  const activeSlider = showSliderControls && viewMode === 'slider';

  const syncScrollButtons = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setCanPrev(el.scrollLeft > 4);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || !activeSlider) return;

    const rafId = requestAnimationFrame(syncScrollButtons);
    const ro = new ResizeObserver(() => {
      syncScrollButtons();
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [activeSlider, items.length, syncScrollButtons]);

  const scrollByStep = (direction: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    const step = Math.max(280, Math.round(el.clientWidth * 0.68));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-black text-text-main tracking-tight">{title}</h2>
            {items.length > 0 && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-surface-hover border border-card-border text-text-muted">
                {items.length}
              </span>
            )}
          </div>
          <p className="text-xs text-text-muted font-medium">{subtitle}</p>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          {showSliderControls && (
            <>
              <div className="inline-flex items-center bg-surface-hover p-0.5 rounded-xl border border-card-border">
                <button
                  type="button"
                  onClick={() => setViewMode('slider')}
                  title="Slider View"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                    viewMode === 'slider'
                      ? 'bg-card-bg text-accent shadow-xs'
                      : 'text-text-muted hover:text-text-main'
                  }`}
                >
                  <Rows3 className="h-3 w-3" />
                  Slider
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  title="Grid View"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                    viewMode === 'grid'
                      ? 'bg-card-bg text-accent shadow-xs'
                      : 'text-text-muted hover:text-text-main'
                  }`}
                >
                  <LayoutGrid className="h-3 w-3" />
                  Grid
                </button>
              </div>

              {activeSlider && (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!canPrev}
                    onClick={() => scrollByStep(-1)}
                    aria-label={`Previous ${title}`}
                    className="p-1.5 rounded-xl bg-card-bg border border-card-border text-text-main hover:bg-surface-subtle disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer shadow-xs transition-all"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!canNext}
                    onClick={() => scrollByStep(1)}
                    aria-label={`Next ${title}`}
                    className="p-1.5 rounded-xl bg-card-bg border border-card-border text-text-main hover:bg-surface-subtle disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer shadow-xs transition-all"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </>
          )}

          <Link
            href={viewAllHref}
            className="text-xs font-bold text-accent hover:text-accent flex items-center gap-1 whitespace-nowrap"
          >
            {viewAllLabel} <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {items.length === 0 ? (
        emptyState
      ) : activeSlider ? (
        <div
          ref={trackRef}
          onScroll={syncScrollButtons}
          className="flex gap-5 overflow-x-auto scroll-smooth snap-x snap-mandatory pb-1 scrollbar-none [&::-webkit-scrollbar]:hidden"
        >
          {items.map((item) => (
            <div
              key={getKey(item)}
              className="shrink-0 snap-start w-[88%] sm:w-[72%] md:w-[calc((100%-1.25rem)/2)] xl:w-[calc((100%-2.5rem)/3)] flex"
            >
              <div className="w-full flex flex-col">{renderCard(item)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {items.map((item) => (
            <React.Fragment key={getKey(item)}>{renderCard(item)}</React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
