// SPDX-License-Identifier: Apache-2.0
// Phone layout starts below Tailwind's `md` breakpoint. The desktop window has
// a minimum width of 800px, so it never gets this layout.
import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 767px)";

export const isPhone = (): boolean => window.matchMedia?.(QUERY).matches ?? false;

function subscribe(onChange: () => void): () => void {
  const list = window.matchMedia?.(QUERY);
  list?.addEventListener("change", onChange);
  return () => list?.removeEventListener("change", onChange);
}

export const useIsPhone = (): boolean => useSyncExternalStore(subscribe, isPhone);
