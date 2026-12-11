import { forwardRef } from 'react';
import { ScrollText } from 'lucide-react';
import { Button } from '../kit/Button';
import { GitHubLink } from './GitHubLink';

type ChangelogTriggerButtonProps = {
  unread: boolean;
  onClick: () => void;
};

export const ChangelogTriggerButton = forwardRef<
  HTMLButtonElement,
  ChangelogTriggerButtonProps
>(({ onClick, unread }, ref) => (
  <Button
    ref={ref}
    type="button"
    variant="ghost"
    className="icon-button changelog-trigger"
    onClick={onClick}
    aria-label={
      unread
        ? 'Novità della versione (nuove da leggere)'
        : 'Novità e cronologia delle versioni'
    }
    title={
      unread
        ? 'Nuova versione disponibile — clicca per leggere le novità'
        : 'Novità e cronologia delle versioni'
    }
    data-unread={unread ? 'true' : 'false'}>
    <ScrollText size={20} aria-hidden="true" />
    {unread && <span className="changelog-unread-dot" aria-hidden="true" />}
  </Button>
));
ChangelogTriggerButton.displayName = 'ChangelogTriggerButton';

type SettingsFooterProps = {
  version: string;
  unread: boolean;
  onOpenChangelog: () => void;
};

export const SettingsFooter = ({
  onOpenChangelog,
  unread,
  version,
}: SettingsFooterProps) => (
  <div className="settings-footer">
    <Button
      type="button"
      variant="ghost"
      className="settings-changelog-button"
      onClick={onOpenChangelog}
      data-unread={unread ? 'true' : 'false'}>
      <span>Tacitus v{version}</span>
      <span
        className={
          unread
            ? 'changelog-status-badge unread'
            : 'changelog-status-badge read'
        }
        data-status={unread ? 'unread' : 'read'}>
        {unread ? 'Novità' : 'Letto'}
      </span>
    </Button>
    <div className="settings-footer-actions">
      <GitHubLink />
    </div>
  </div>
);
