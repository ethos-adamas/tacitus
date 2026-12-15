import { useId, useState, type ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useChangelog } from '../../application/hooks/useChangelog';
import {
  isVersioneNuova,
  type VersioneChangelog,
} from '../../domain/changelog';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

type ChangelogDialogProps = {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  hadUnreadOnOpen: boolean;
  lastReadBeforeOpen?: string;
};

const INLINE_MARKDOWN_PATTERN =
  /\*\*((?:(?!\*\*).)+?)\*\*|`([^`]+)`|\*([^\s*](?:[^*]*[^\s*])?)\*/g;

const renderInlineMarkdown = (text: string, keyPrefix: string): ReactNode[] => {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIndex = 0;

  for (const match of text.matchAll(INLINE_MARKDOWN_PATTERN)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      nodes.push(text.slice(lastIndex, matchIndex));
    }

    const boldContent = match[1];
    const codeContent = match[2];
    const italicContent = match[3];
    const key = `${keyPrefix}-${tokenIndex}`;
    tokenIndex += 1;

    if (boldContent !== undefined) {
      nodes.push(
        <strong key={key}>
          {renderInlineMarkdown(boldContent, `${key}-b`)}
        </strong>,
      );
    } else if (codeContent !== undefined) {
      nodes.push(<code key={key}>{codeContent}</code>);
    } else if (italicContent !== undefined) {
      nodes.push(
        <em key={key}>{renderInlineMarkdown(italicContent, `${key}-i`)}</em>,
      );
    }

    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
};

type ChangelogReleaseItemProps = {
  release: VersioneChangelog;
  expanded: boolean;
  isNewRelease: boolean;
  onToggle: (versione: string, nextExpanded: boolean) => void;
};

const ChangelogReleaseItem = ({
  expanded,
  isNewRelease,
  onToggle,
  release,
}: ChangelogReleaseItemProps) => {
  const panelId = useId();
  const handleToggle = () => onToggle(release.versione, !expanded);

  return (
    <article className="changelog-release">
      <h3 className="changelog-release-header">
        <button
          type="button"
          className="changelog-release-toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={handleToggle}>
          <span className="changelog-release-heading">
            <span className="changelog-release-version">
              v{release.versione}
            </span>
            {release.data && (
              <>
                {' '}
                <span className="changelog-release-date">{release.data}</span>
              </>
            )}
            {isNewRelease && (
              <>
                {' '}
                <span className="changelog-release-new">Nuova</span>
              </>
            )}
          </span>
          <span className="changelog-release-toggle-icon" aria-hidden="true">
            {expanded ? (
              <Minus size={16} aria-hidden="true" />
            ) : (
              <Plus size={16} aria-hidden="true" />
            )}
          </span>
        </button>
      </h3>
      {expanded && (
        <div id={panelId} className="changelog-release-panel">
          {release.riepilogo &&
            release.riepilogo.split('\n\n').map((paragraph, index) => (
              <p
                key={`${release.versione}-summary-${index}`}
                className="changelog-release-summary">
                {renderInlineMarkdown(
                  paragraph,
                  `${release.versione}-summary-${index}`,
                )}
              </p>
            ))}
          {release.voci.length > 0 && (
            <ul className="changelog-release-items">
              {release.voci.map((voce, index) => (
                <li key={`${release.versione}-item-${index}`}>
                  {voce.titolo && (
                    <strong>
                      {renderInlineMarkdown(
                        voce.titolo,
                        `${release.versione}-title-${index}`,
                      )}
                      :{' '}
                    </strong>
                  )}
                  {renderInlineMarkdown(
                    voce.testo,
                    `${release.versione}-text-${index}`,
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
};

const ChangelogDialogBody = ({
  open,
  onClose,
  onCloseAutoFocus,
  hadUnreadOnOpen,
  lastReadBeforeOpen,
}: ChangelogDialogProps) => {
  const { caricamentoVersioni, versioni, versioneCorrente, nonLetto } =
    useChangelog({ caricaVersioni: true });
  const [expandedOverrides, setExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      onClose();
    }
  };

  const handleToggleRelease = (versione: string, nextExpanded: boolean) => {
    setExpandedOverrides(current => ({
      ...current,
      [versione]: nextExpanded,
    }));
  };

  const statusText = hadUnreadOnOpen
    ? `Versione ${versioneCorrente} — novità lette ora`
    : nonLetto
      ? `Versione ${versioneCorrente} — da leggere`
      : `Versione ${versioneCorrente} — già letta`;
  const badgeLabel = hadUnreadOnOpen
    ? 'Nuova'
    : nonLetto
      ? 'Non letto'
      : 'Letto';
  const badgeUnread = hadUnreadOnOpen || nonLetto;

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Novità e versioni"
      footer={
        <div className="changelog-footer">
          <Button type="button" onClick={onClose}>
            Chiudi
          </Button>
        </div>
      }>
      <div className="changelog-dialog-status" role="status">
        <span>{statusText}</span>
        <span
          className={
            badgeUnread
              ? 'changelog-status-badge unread'
              : 'changelog-status-badge read'
          }
          data-status={badgeUnread ? 'unread' : 'read'}>
          {badgeLabel}
        </span>
      </div>
      <div className="changelog-list">
        {caricamentoVersioni ? (
          <p className="contact-settings-description" role="status">
            Caricamento cronologia…
          </p>
        ) : (
          versioni.map((release, index) => {
            const expanded = expandedOverrides[release.versione] ?? index === 0;
            const isNewRelease =
              hadUnreadOnOpen &&
              isVersioneNuova(
                release.versione,
                versioneCorrente,
                lastReadBeforeOpen,
              );
            return (
              <ChangelogReleaseItem
                key={release.versione}
                release={release}
                expanded={expanded}
                isNewRelease={isNewRelease}
                onToggle={handleToggleRelease}
              />
            );
          })
        )}
      </div>
    </Modal>
  );
};

export const ChangelogDialog = (props: ChangelogDialogProps) => {
  if (!props.open) return null;
  return <ChangelogDialogBody {...props} />;
};

export default ChangelogDialog;
