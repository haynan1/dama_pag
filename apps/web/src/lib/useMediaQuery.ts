import { useCallback, useSyncExternalStore } from 'react';

/** Acompanha uma media query, para quando a mudança é de estrutura e o CSS sozinho não resolve. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mql = matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}
