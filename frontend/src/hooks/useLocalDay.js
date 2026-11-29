import { useEffect, useMemo, useState } from 'react';
import { parseAppDate, todayInputValue } from '../utils/dates.js';

export function useLocalDay() {
  const [day, setDay] = useState(() => todayInputValue());
  useEffect(() => {
    let timer;
    const checkDay = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setDay(todayInputValue(now));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(checkDay, Math.max(1, midnight.getTime() - now.getTime()));
    };
    checkDay();
    window.addEventListener('focus', checkDay);
    document.addEventListener('visibilitychange', checkDay);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', checkDay);
      document.removeEventListener('visibilitychange', checkDay);
    };
  }, []);
  return useMemo(() => parseAppDate(day), [day]);
}
