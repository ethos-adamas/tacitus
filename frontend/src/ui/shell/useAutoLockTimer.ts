import { useEffect, useRef } from 'react';

export const useAutoLockTimer = (
  autoLockMinutes: number,
  onLock: () => void,
): void => {
  const lastActivityRef = useRef(0);

  useEffect(() => {
    if (autoLockMinutes <= 0) return undefined;
    const timeoutMs = autoLockMinutes * 60_000;
    lastActivityRef.current = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const scheduleLock = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        onLock();
      }, timeoutMs);
    };

    const handleActivity = () => {
      lastActivityRef.current = Date.now();
      scheduleLock();
    };

    const handleVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastActivityRef.current >= timeoutMs
      ) {
        onLock();
      }
    };

    scheduleLock();
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('touchstart', handleActivity, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener('pointerdown', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [autoLockMinutes, onLock]);
};
