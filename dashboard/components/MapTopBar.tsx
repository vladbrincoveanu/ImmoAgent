'use client';

import { ReactNode, useEffect, useRef } from 'react';
import { ViewSwitch } from './ViewSwitch';

const FILTER_SVG = (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d="M2 4h12M4.5 8h7M7 12h2" />
  </svg>
);

const LAYERS_SVG = (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
    <path d="M8 2L14 5 8 8 2 5z" />
    <path d="M2 8.5L8 11.5 14 8.5" opacity="0.55" />
    <path d="M2 11.5L8 14.5 14 11.5" opacity="0.3" />
  </svg>
);

interface MapTopBarProps {
  mobile: boolean;
  activeFilterCount: number;
  filtersOpen: boolean;
  onFiltersClick: () => void;
  layersOpen: boolean;
  onLayersClick: () => void;
  genossenschaftOnly: boolean;
  onGenossenschaftClick: () => void;
  profileSlot: ReactNode;
  filterPopover: ReactNode;
  layersPopover: ReactNode;
}

export function MapTopBar({
  mobile,
  activeFilterCount,
  filtersOpen,
  onFiltersClick,
  layersOpen,
  onLayersClick,
  genossenschaftOnly,
  onGenossenschaftClick,
  profileSlot,
  filterPopover,
  layersPopover,
}: MapTopBarProps) {
  const toolbar = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!filtersOpen && !layersOpen) return;
    const dismiss = filtersOpen ? onFiltersClick : onLayersClick;
    function outside(event: PointerEvent) {
      if (!toolbar.current?.contains(event.target as Node)) dismiss();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') dismiss();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [filtersOpen, layersOpen, onFiltersClick, onLayersClick]);

  return (
    <header
      ref={toolbar}
      data-testid="map-top-bar"
      className="map-toolbar"
    >
      <h1>{genossenschaftOnly ? 'Vienna co-op flats' : 'Vienna apartments'}</h1>
      <ViewSwitch view="map" />
      {!mobile && profileSlot}
      <button data-testid="genossenschaft-btn" aria-pressed={genossenschaftOnly}
        onClick={onGenossenschaftClick}>
        Co-op
      </button>
      <button data-testid="layers-btn" aria-expanded={layersOpen} onClick={onLayersClick}>
        {LAYERS_SVG}
        Layers
      </button>
      <button data-testid="filters-btn" className="map-filter-toggle"
        aria-label={mobile ? 'Open filters' : undefined}
        aria-expanded={filtersOpen} onClick={onFiltersClick}>
        {FILTER_SVG}
        Filters
        {activeFilterCount > 0 && <span data-testid="filter-count-badge">{activeFilterCount}</span>}
      </button>
      {filterPopover}
      {layersPopover}
    </header>
  );
}
