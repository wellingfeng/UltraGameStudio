import { create } from 'zustand';
import type { SplitLayoutMode, SplitPreset } from '@/store/splitLayout';

interface SplitLayoutBridgeState {
  currentPreset: SplitPreset | null;
  leafCount: number;
  isDefaultSingle: boolean;
  selectMode: ((mode: SplitLayoutMode) => void) | null;
  equalize: (() => void) | null;
  sync: (patch: {
    currentPreset: SplitPreset | null;
    leafCount: number;
    isDefaultSingle: boolean;
    selectMode: (mode: SplitLayoutMode) => void;
    equalize: () => void;
  }) => void;
  clear: () => void;
}

export const useSplitLayoutBridge = create<SplitLayoutBridgeState>((set) => ({
  currentPreset: 'focus',
  leafCount: 1,
  isDefaultSingle: true,
  selectMode: null,
  equalize: null,
  sync: (patch) => set(patch),
  clear: () => set({
    currentPreset: 'focus',
    leafCount: 1,
    isDefaultSingle: true,
    selectMode: null,
    equalize: null,
  }),
}));
