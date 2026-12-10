// src/shared/utils/useMediaQuery.js
//
// True while a CSS media query matches, and re-renders when that changes (a phone
// rotating, a desktop window being dragged narrow). For layouts that have to change
// shape, not just restyle, on a small screen, where a CSS rule alone cannot help.
import { useEffect, useState } from "react";

// Same breakpoint App.jsx uses for its phone layout (window.innerWidth <= 768).
export const PHONE_QUERY = "(max-width: 768px)";

export function useMediaQuery(query) {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}
