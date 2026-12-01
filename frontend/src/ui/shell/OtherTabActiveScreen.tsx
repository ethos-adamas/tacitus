import { RefreshCw } from 'lucide-react';
import type { IdentitaLocale } from '../../domain/identitaLocale';
import { Button } from '../kit/Button';
import Brand from './Brand';

type OtherTabActiveScreenProps = {
  identita: IdentitaLocale;
};

const OtherTabActiveScreen = ({ identita }: OtherTabActiveScreenProps) => {
  const handleTakeOver = () => {
    window.location.reload();
  };

  return (
    <main className="landing">
      <section className="identity-card" role="status" aria-live="polite">
        <Brand />
        <h1>Tacitus è aperto in un’altra scheda.</h1>
        <p>
          La sessione di <strong>{identita.nickname}</strong> è attiva in
          un’altra scheda del browser. Per proteggere le chiavi cifrate e i
          messaggi, questa scheda è stata disconnessa automaticamente.
        </p>
        <Button type="button" variant="primary" onClick={handleTakeOver}>
          <RefreshCw size={16} aria-hidden="true" />
          Usa Tacitus in questa scheda
        </Button>
      </section>
    </main>
  );
};

export default OtherTabActiveScreen;
