import { useSyncExternalStore } from 'react';

/**
 * Global stage state, outside React's tree.
 *
 * The 3D scene is lazy-loaded and lives beside the app rather than inside it,
 * so it cannot read a context the app provides. A tiny external store lets the
 * scene subscribe to which section is active and fly the camera there, without
 * the app knowing the scene exists.
 */

export type Stage = 'boot' | 'lens' | 'console';

export interface StageState {
  stage: Stage;
  /** Index of the destination the camera should be looking at. */
  focus: number;
  /** 0–1, how far through the page the visitor is. Drives the progress ring. */
  progress: number;
}

let state: StageState = { stage: 'boot', focus: 0, progress: 0 };
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function setStage(stage: Stage) {
  if (state.stage === stage) return;
  state = { ...state, stage };
  emit();
}

export function setFocus(focus: number) {
  if (state.focus === focus) return;
  state = { ...state, focus };
  emit();
}

export function setProgress(progress: number) {
  // Snap to 1% steps: a ring redrawing on every scroll pixel is wasted work.
  const p = Math.round(progress * 100) / 100;
  if (state.progress === p) return;
  state = { ...state, progress: p };
  emit();
}

export function getStage(): StageState {
  return state;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useStage(): StageState {
  return useSyncExternalStore(subscribe, getStage, getStage);
}
