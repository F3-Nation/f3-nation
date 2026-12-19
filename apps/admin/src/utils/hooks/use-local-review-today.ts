"use client";

import { useEffect, useState } from "react";

import { localReviewToday } from "@acme/validators/review-date";

export function useLocalReviewToday() {
  const [today, setToday] = useState(localReviewToday);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    const refresh = () => {
      setToday(localReviewToday());

      const now = new Date();
      const nextMidnight = new Date(now);
      nextMidnight.setHours(24, 0, 0, 0);

      timer = setTimeout(refresh, nextMidnight.getTime() - now.getTime());
    };

    refresh();

    return () => clearTimeout(timer);
  }, []);

  return today;
}
