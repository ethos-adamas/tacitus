import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  anteprimaImpostata,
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
  const ultraPrivacy = useSelector(state => state.preferenzeChat.ultraPrivacy);
  const changePrivacy = (checked: boolean) =>
    dispatch(ultraPrivacyImpostata(checked));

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
    </>
  );
};
