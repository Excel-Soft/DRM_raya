import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

// useState that survives leaving the page and coming back in the same tab (filters,
// search, page number). Stored in sessionStorage, so it is per tab and cleared on logout
// / tab close. Values must be JSON-serialisable.
export function useSessionState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const storageKey = `ui-state:${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      return raw != null ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // storage full / disabled: keep working without persistence
    }
  }, [storageKey, value]);
  return [value, setValue];
}
