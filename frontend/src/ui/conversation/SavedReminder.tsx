import { useEffect, useMemo, useState } from 'react';
import { Bell } from 'lucide-react';
import { organizzaNota } from '../../application/messaging/organizzaNota';
import { messaggiSalvatiSelezionati } from '../../application/store/eventi';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { navigazioneMessaggioRichiesta } from '../../application/store/navigazioneSlice';
import { Button } from '../kit/Button';

// A single timer per unlocked profile. Nothing is scheduled on the relay.
export const SavedReminder = () => {
  const dispatch = useDispatch();
  const messages = useSelector(s => s.messaggiSalvati.dati.messaggi);
  const ownId = useSelector(s =>
    s.identitaLocale.stato === 'pronta'
      ? s.identitaLocale.identita.tacitusId
      : undefined,
  );
  const next = useMemo(
    () =>
      messages.reduce<(typeof messages)[number] | undefined>((first, note) => {
        const time = note.organizzazione?.promemoria;
        return time && time < (first?.organizzazione?.promemoria ?? Infinity)
          ? note
          : first;
      }, undefined),
    [messages],
  );
  const [now, setNow] = useState(Date.now);
  const time = next?.organizzazione?.promemoria;
  useEffect(() => {
    if (!time || time <= now) return;
    const update = () => setNow(Date.now());
    const timer = setTimeout(
      update,
      Math.min(2_000_000_000, Math.max(1, time - Date.now())),
    );
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [now, time]);
  if (!next || !time || time > now || !ownId) return null;
  const done = () => {
    if (next.organizzazione)
      dispatch(
        organizzaNota(next.id, {
          ...next.organizzazione,
          promemoria: undefined,
        }),
      );
  };
  const read = () => {
    dispatch(messaggiSalvatiSelezionati(true));
    dispatch(
      navigazioneMessaggioRichiesta({ scopeId: ownId, messageId: next.id }),
    );
    done();
  };
  return (
    <aside role="status" className="saved-reminder">
      <Button variant="ghost" onClick={read}>
        <Bell size={16} />
        Apri promemoria
      </Button>
      <Button variant="ghost" onClick={done}>
        Ignora
      </Button>
    </aside>
  );
};
