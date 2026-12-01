import { useSelector } from '../application/store/hooks';
import AuthenticatedApplication from './shell/AuthenticatedApplication';
import OtherTabActiveScreen from './shell/OtherTabActiveScreen';
import AppLockScreen from './identity/AppLockScreen';
import IdentitySetup from './identity/IdentitySetup';

const LoadingView = () => (
  <main className="landing">
    <p>Caricamento…</p>
  </main>
);

const ApplicationView = () => {
  const identita = useSelector(state => state.identitaLocale);

  if (identita.stato === 'caricamento') return <LoadingView />;
  if (identita.stato === 'assente') return <IdentitySetup />;
  if (identita.stato === 'bloccata') {
    return <AppLockScreen identita={identita.identita} />;
  }
  if (identita.stato === 'altra-scheda') {
    return <OtherTabActiveScreen identita={identita.identita} />;
  }
  return <AuthenticatedApplication />;
};

export default ApplicationView;
