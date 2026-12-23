import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Lock } from 'lucide-react';
import type { IdentitaLocale } from '../../domain/identitaLocale';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import { peekPendingContactLink } from '../../infrastructure/contacts/contactLink';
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
  const unlockingRef = useRef(false);
  const mountedRef = useRef(true);
  const [pendingLinkId, setPendingLinkId] = useState(() =>
    peekPendingContactLink(),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      setPendingLinkId(peekPendingContactLink());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handlePasscodeChange = (event: ChangeEvent<HTMLInputElement>) => {
    setPasscode(event.target.value);
    if (error) setError(undefined);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (unlocking || unlockingRef.current) return;
    if (!passcode) {
      setError('Inserisci il passcode per sbloccare.');
      return;
    }
    unlockingRef.current = true;
    setUnlocking(true);
    setError(undefined);
    try {
      await sblocca(passcode);
      if (mountedRef.current) {
        setPasscode('');
      }
    } catch (reason) {
      if (mountedRef.current) {
        setError(
          reason instanceof Error && reason.message
            ? reason.message
            : 'Passcode non valido.',
        );
      }
    } finally {
      unlockingRef.current = false;
      if (mountedRef.current) {
        setUnlocking(false);
      }
    }
  };

  return (
    <main className="landing">
      <div className="identity-card app-lock-card">
        <Brand />
        <h1>Sblocca Tacitus</h1>
        <div className="app-lock-identity">
          <span className="avatar" aria-hidden="true">
            {Array.from(identita.nickname)[0]?.toUpperCase() ?? '?'}
          </span>
          <div>
            <strong>{identita.nickname}</strong>
            <p className="settings-help">
              <Lock size={14} aria-hidden="true" /> Tacitus è bloccato
            </p>
          </div>
        </div>
        {pendingLinkId && (
          <p className="identity-link-hint" role="status">
            Sblocca per aggiungere il contatto dal link aperto.
          </p>
        )}
        <form className="app-lock-form" onSubmit={handleSubmit}>
          <label htmlFor="app-lock-passcode">Passcode</label>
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
                Passcode dimenticato? Cancella i dati
              </Button>
            }
            title="Cancella tutti i dati"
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
