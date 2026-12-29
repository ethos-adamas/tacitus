import { useEffect, useReducer } from 'react';
import { isChatSilenziata, type MuteChat } from '../../domain/preferenze';

export const useMuteStatus = (until?: MuteChat) => {
  const [revision, tick] = useReducer(value => value + 1, 0);
  const muted = isChatSilenziata(until);
  useEffect(() => {
    if (!muted || typeof until !== 'number') return;
    const timeout = window.setTimeout(
      tick,
      Math.min(86_400_000, Math.max(until - Date.now(), 1)),
    );
    return () => window.clearTimeout(timeout);
  }, [muted, until, revision]);
  return muted;
};
