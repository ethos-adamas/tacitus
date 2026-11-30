import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useIdentitaLocale } from './application/hooks/useIdentitaLocale';
import { useNotifications } from './application/hooks/useNotifications';
import { useRelayConnection } from './application/hooks/useRelayConnection';
import { useTheme } from './application/hooks/useTheme';
import {
  forceCacheBustingReload,
  startAppVersionCheck,
} from './infrastructure/version/appVersionCheck';
import ApplicationView from './ui/ApplicationView';
import UpdateRequiredDialog from './ui/shell/UpdateRequiredDialog';

const App = () => {
  useIdentitaLocale();
  useRelayConnection();
  useTheme();
  useNotifications();
  const [updateRequired, setUpdateRequired] = useState(false);

  useEffect(() => {
    if (import.meta.env.DEV || isTauri()) return undefined;
    const showFallback = () => setUpdateRequired(true);
    return startAppVersionCheck({
      currentBuildId: __APP_BUILD_ID__,
      onFallbackRequired: showFallback,
    });
  }, []);

  return (
    <>
      <ApplicationView />
      <UpdateRequiredDialog
        open={updateRequired}
        onReload={forceCacheBustingReload}
      />
    </>
  );
};

export default App;
