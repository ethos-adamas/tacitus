import { useEffect, useState } from 'react';
import { useIdentitaLocale } from './application/hooks/useIdentitaLocale';
import { useNotifications } from './application/hooks/useNotifications';
import { useRelayConnection } from './application/hooks/useRelayConnection';
import { useTheme } from './application/hooks/useTheme';
import { persistBeforeUpdate } from './application/listeners/persistenzaListeners';
import {
  forceCacheBustingReload,
  startAppVersionCheck,
} from './infrastructure/version/appVersionCheck';
import ApplicationView from './ui/ApplicationView';
import UpdateRequiredDialog from './ui/shell/UpdateRequiredDialog';

const reloadForUpdate = async () => {
  if (await persistBeforeUpdate()) forceCacheBustingReload();
};

const App = () => {
  useIdentitaLocale();
  useRelayConnection();
  useTheme();
  useNotifications();
  const [updateRequired, setUpdateRequired] = useState(false);

  useEffect(() => {
    if (import.meta.env.DEV) return undefined;
    const showFallback = () => setUpdateRequired(true);
    return startAppVersionCheck({
      currentBuildId: __APP_BUILD_ID__,
      onFallbackRequired: showFallback,
      beforeReload: persistBeforeUpdate,
    });
  }, []);

  return (
    <>
      <ApplicationView />
      <UpdateRequiredDialog open={updateRequired} onReload={reloadForUpdate} />
    </>
  );
};

export default App;
