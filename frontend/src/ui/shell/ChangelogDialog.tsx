import type { ReactNode } from 'react';
import { useChangelog } from '../../application/hooks/useChangelog';
import { isVersioneNuova } from '../../domain/changelog';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import { GitHubLink } from './GitHubLink';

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

const ChangelogDialogBody = ({
  open,
  onClose,
  onCloseAutoFocus,
  hadUnreadOnOpen,
  lastReadBeforeOpen,
}: ChangelogDialogProps) => {
  const { caricamentoVersioni, versioni, versioneCorrente, nonLetto } =
    useChangelog({ caricaVersioni: true });

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      onClose();
    }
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
      description="Cosa è cambiato in Tacitus versione dopo versione."
      footer={
        <div className="changelog-footer">
          <GitHubLink variant="footer" />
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
          versioni.map(release => {
            const isNewRelease =
              hadUnreadOnOpen &&
              isVersioneNuova(
                release.versione,
                versioneCorrente,
                lastReadBeforeOpen,
              );
            return (
              <article className="changelog-release" key={release.versione}>
                <header className="changelog-release-header">
                  <h3 className="changelog-release-version">
                    v{release.versione}
                  </h3>
                  {release.data && (
                    <span className="changelog-release-date">
                      {release.data}
                    </span>
                  )}
                  {isNewRelease && (
                    <span className="changelog-release-new">Nuova</span>
                  )}
                </header>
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
              </article>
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
