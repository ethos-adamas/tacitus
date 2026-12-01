import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Lock } from 'lucide-react';
import type { IdentitaLocale } from '../../domain/identitaLocale';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import Brand from '../shell/Brand';
import { Button } from '../kit/Button';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { TextInput } from '../kit/Fields';

type AppLockScreenProps = {
  identita: IdentitaLocale;
};

const AppLockScreen = ({ identita }: AppLockScreenProps) => {
  const { cancella, sblocca } = useGestioneIdentitaLocale();
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string>();
  const [unlocking, setUnlocking] = useState(false);

  const handlePasscodeChange = (event: ChangeEvent<HTMLInputElement>) => {
    setPasscode(event.target.value);
    if (error) setError(undefined);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!passcode) {
      setError('Inserisci il passcode per sbloccare.');
      return;
    }
    setUnlocking(true);
    setError(undefined);
    try {
      await sblocca(passcode);
      setPasscode('');
    } catch (reason) {
      setError(
        reason instanceof Error && reason.message
          ? reason.message
          : 'Passcode non valido.',
      );
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <main className="landing">
      <div className="setup app-lock-card">
        <Brand />
        <div className="app-lock-identity">
          <span className="avatar" aria-hidden="true">
            {identita.nickname[0].toUpperCase()}
          </span>
          <div>
            <strong>{identita.nickname}</strong>
            <p className="muted">
              <Lock size={14} aria-hidden="true" /> Tacitus è bloccato in locale
            </p>
          </div>
        </div>
        <form className="app-lock-form" onSubmit={handleSubmit}>
          <label htmlFor="app-lock-passcode">Passcode locale</label>
          <TextInput
            id="app-lock-passcode"
            type="password"
            value={passcode}
            onChange={handlePasscodeChange}
            autoComplete="current-password"
            placeholder="Inserisci il passcode"
            autoFocus
            disabled={unlocking}
          />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <Button
            variant="primary"
            type="submit"
            disabled={unlocking || passcode.length === 0}>
            {unlocking ? 'Sblocco…' : 'Sblocca'}
          </Button>
        </form>
        <div className="app-lock-footer">
          <ConfirmDialog
            trigger={
              <Button variant="ghost" type="button" disabled={unlocking}>
                Passcode dimenticato? Cancella dati locali
              </Button>
            }
            title="Cancella tutti i dati locali"
            description="Rimuove definitivamente identità, chat, foto e file salvati su questo dispositivo per ripartire da zero."
            confirmLabel="Cancella tutto"
            onConfirm={cancella}
          />
        </div>
      </div>
    </main>
  );
};

export default AppLockScreen;
