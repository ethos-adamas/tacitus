import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  anteprimaImpostata,
  ultraPrivacyImpostata,
} from '../../application/store/preferenzeChatSlice';
import { CheckboxField } from '../kit/Fields';

export const ChatSettings = () => {
  const dispatch = useDispatch();
  const { ultraPrivacy, anteprimaUltimoMessaggio } = useSelector(
    state => state.preferenzeChat,
  );
  const changePrivacy = (checked: boolean) =>
    dispatch(ultraPrivacyImpostata(checked));
  const changePreview = (checked: boolean) =>
    dispatch(anteprimaImpostata(checked));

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
        label="Anteprima ultimo messaggio"
        checked={anteprimaUltimoMessaggio}
        onCheckedChange={changePreview}
      />
    </>
  );
};
