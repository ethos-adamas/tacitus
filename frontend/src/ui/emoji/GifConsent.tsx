import { useId, useLayoutEffect, useRef } from 'react';
import { Button } from '../kit/Button';

type Props = {
  hasQuery: boolean;
  onAccept: () => void;
  onCancel: () => void;
};

export const GifConsent = ({ hasQuery, onAccept, onCancel }: Props) => {
  const description = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);
  return (
    <div className="gif-consent">
      <h3 ref={heading} tabIndex={-1} aria-describedby={description}>
        Cercare GIF online?
      </h3>
      <p id={description}>
        Il proxy Tacitus vede i termini di ricerca e può inoltrarli a Wikimedia
        Commons. Solo il proxy contatta Wikimedia, che vede l’indirizzo IP del
        server e non riceve l’identificativo della chat. Il proxy non registra
        le ricerche.
      </p>
      <p>
        La ricerca online resta attiva fino alla chiusura della scheda GIF.
        {hasQuery && ' Con l’attivazione invii anche la ricerca corrente.'}
      </p>
      <div>
        <Button onClick={onCancel}>Annulla</Button>
        <Button variant="primary" onClick={onAccept}>
          Attiva ricerca online
        </Button>
      </div>
    </div>
  );
};
