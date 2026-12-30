import { useDispatch, useSelector } from '../../application/store/hooks';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import { setGifSearchPermission } from '../../infrastructure/persistence/gifSearchPrivacy';
import {
  anteprimaImpostata,
  ricercaGifOnlineImpostata,
  ultraPrivacyImpostata,
} from '../../application/store/preferenzeChatSlice';
import { CheckboxField } from '../kit/Fields';
import ThemeSelector from './ThemeSelector';

export const ChatSettings = () => {
  const dispatch = useDispatch();
  const preview = useSelector(
    state => state.preferenzeChat.anteprimaUltimoMessaggio,
  );
  const changePreview = (checked: boolean) =>
    dispatch(anteprimaImpostata(checked));

  return (
    <>
      <ThemeSelector />
      <CheckboxField
        label="Anteprima ultimo messaggio"
        checked={preview}
        onCheckedChange={changePreview}
      />
    </>
  );
};

export const PrivacySettings = () => {
  const dispatch = useDispatch();
  const { ultraPrivacy, ricercaGifOnline } = useSelector(
    state => state.preferenzeChat,
  );
  const changePrivacy = (checked: boolean) =>
    dispatch(ultraPrivacyImpostata(checked));
  const changeGifSearch = (checked: boolean) => {
    const enabled = setGifSearchPermission(checked);
    dispatch(ricercaGifOnlineImpostata(enabled));
    if (checked && !enabled)
      dispatch(
        erroreMostrato(
          'Il browser non consente di salvare la preferenza. La ricerca GIF resta sul dispositivo.',
        ),
      );
  };

  return (
    <>
      <CheckboxField
        label="Ultra Privacy"
        checked={ultraPrivacy}
        onCheckedChange={changePrivacy}
        descriptionId={ultraPrivacy ? 'ultra-privacy-help' : undefined}
      />
      {ultraPrivacy && (
        <p id="ultra-privacy-help" className="settings-help">
          Nasconde il contenuto dei messaggi nella chat aperta. Tocca un
          messaggio o premi Invio per leggerlo per 12 secondi.
        </p>
      )}
      <CheckboxField
        label="Ricerca GIF online"
        checked={ricercaGifOnline !== false}
        onCheckedChange={changeGifSearch}
        descriptionId="gif-search-help"
      />
      <p id="gif-search-help" className="settings-help">
        Dopo una breve pausa, le parole che scrivi in «Cerca GIF» vengono
        inviate a Tacitus, che può inoltrarle a Wikimedia Commons senza indicare
        la chat. Disattiva per cercare solo sul dispositivo.
      </p>
    </>
  );
};
