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
          Passa il puntatore, tocca o premi Invio per vedere un contatto o un
          messaggio alla volta.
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
