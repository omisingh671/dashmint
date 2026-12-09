import { create } from 'zustand';
import { DatePreset, TimeGrain, computeDatePresetRange } from '@/lib/biTypes';

export interface CrossFilterState {
  table: string;
  field: string;
  value: string;
  label: string;
  sourceWidgetId: string;
}

export interface DateRangeState {
  preset: DatePreset;
  from: string;
  to: string;
}

interface BiFilterStore {
  activeDashboardId: string | null;
  dateRange: DateRangeState;
  dropdownSelections: Record<string, string[]>;
  crossFilter: CrossFilterState | null;
  timeGrainOverrides: Record<string, TimeGrain>;

  initForDashboard: (dashboardId: string, defaultPreset?: DatePreset) => void;
  hydrateForDashboard: (
    dashboardId: string,
    initial: {
      dateRange?: DateRangeState;
      dropdownSelections?: Record<string, string[]>;
      crossFilter?: CrossFilterState | null;
      timeGrainOverrides?: Record<string, TimeGrain>;
    },
    defaultPreset?: DatePreset
  ) => void;
  setDatePreset: (preset: DatePreset) => void;
  setCustomDateRange: (from: string, to: string) => void;
  setDropdownValues: (slicerId: string, values: string[]) => void;
  toggleCrossFilter: (cf: CrossFilterState) => void;
  clearCrossFilter: () => void;
  setWidgetTimeGrain: (widgetId: string, grain: TimeGrain) => void;
  resetAllFilters: (defaultPreset?: DatePreset) => void;
}

export const useBiFilterStore = create<BiFilterStore>((set, get) => ({
  activeDashboardId: null,
  dateRange: { preset: 'all', from: '', to: '' },
  dropdownSelections: {},
  crossFilter: null,
  timeGrainOverrides: {},

  initForDashboard: (dashboardId, defaultPreset = 'all') => {
    if (get().activeDashboardId === dashboardId) return;
    const range = computeDatePresetRange(defaultPreset);
    set({
      activeDashboardId: dashboardId,
      dateRange: { preset: defaultPreset, ...range },
      dropdownSelections: {},
      crossFilter: null,
      timeGrainOverrides: {}
    });
  },

  hydrateForDashboard: (dashboardId, initial, defaultPreset = 'all') => {
    const range = computeDatePresetRange(defaultPreset);
    set({
      activeDashboardId: dashboardId,
      dateRange: initial.dateRange ?? { preset: defaultPreset, ...range },
      dropdownSelections: initial.dropdownSelections ?? {},
      crossFilter: initial.crossFilter ?? null,
      timeGrainOverrides: initial.timeGrainOverrides ?? {}
    });
  },

  setDatePreset: (preset) => {
    const range = computeDatePresetRange(preset);
    set({
      dateRange: {
        preset,
        from: preset === 'custom' ? get().dateRange.from : range.from,
        to: preset === 'custom' ? get().dateRange.to : range.to
      }
    });
  },

  setCustomDateRange: (from, to) => {
    set({
      dateRange: { preset: 'custom', from, to }
    });
  },

  setDropdownValues: (slicerId, values) => {
    set((state) => ({
      dropdownSelections: {
        ...state.dropdownSelections,
        [slicerId]: values
      }
    }));
  },

  toggleCrossFilter: (cf) => {
    const current = get().crossFilter;
    if (
      current &&
      current.sourceWidgetId === cf.sourceWidgetId &&
      current.table === cf.table &&
      current.field === cf.field &&
      current.value === cf.value
    ) {
      set({ crossFilter: null });
    } else {
      set({ crossFilter: cf });
    }
  },

  clearCrossFilter: () => set({ crossFilter: null }),

  setWidgetTimeGrain: (widgetId, grain) => {
    set((state) => ({
      timeGrainOverrides: {
        ...state.timeGrainOverrides,
        [widgetId]: grain
      }
    }));
  },

  resetAllFilters: (defaultPreset = 'all') => {
    const range = computeDatePresetRange(defaultPreset);
    set({
      dateRange: { preset: defaultPreset, ...range },
      dropdownSelections: {},
      crossFilter: null
    });
  }
}));
