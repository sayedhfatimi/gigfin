"use client";

import { useEffect, useState } from "react";
import { localDateOf, msUntilNextLocalMidnight } from "@/lib/local-day";

// Today's local date (YYYY-MM-DD) that updates at local midnight, so screens
// left open overnight move on to the new day, week and month (R3-15, R4-11).
// Timers can be throttled or paused in background tabs and sleeping devices,
// so the date is also re-checked whenever the page becomes visible again.
export function useToday(): string {
  const [today, setToday] = useState(() => localDateOf(new Date()));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      setToday(localDateOf(new Date()));
      clearTimeout(timer);
      // A little past midnight, so the new date has definitely begun.
      timer = setTimeout(refresh, msUntilNextLocalMidnight(new Date()) + 1000);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  return today;
}
