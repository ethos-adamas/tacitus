import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import {
  avvisoNascosto,
  erroreNascosto,
} from '../../application/store/feedbackSlice';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { Button } from '../kit/Button';

const ERROR_AUTO_DISMISS_MS = 5_000;
const ERROR_EXIT_TRANSITION_MS = 280;
const NOTICE_AUTO_DISMISS_MS = 3_500;

const Feedback = () => {
  const dispatch = useDispatch();
  const feedback = useSelector(state => state.feedback);
  const [exitingErrorSequence, setExitingErrorSequence] = useState<number>();
  const errorExiting =
    Boolean(feedback.errore) &&
    exitingErrorSequence === feedback.erroreSequenza;

  const hideError = () => {
    setExitingErrorSequence(undefined);
    dispatch(erroreNascosto());
  };

  useEffect(() => {
    if (!feedback.errore) return;
    let exitTimer: number | undefined;
    const dismissTimer = window.setTimeout(() => {
      setExitingErrorSequence(feedback.erroreSequenza);
      exitTimer = window.setTimeout(
        () => dispatch(erroreNascosto()),
        ERROR_EXIT_TRANSITION_MS,
      );
    }, ERROR_AUTO_DISMISS_MS);

    return () => {
      window.clearTimeout(dismissTimer);
      if (exitTimer !== undefined) {
        window.clearTimeout(exitTimer);
      }
    };
  }, [dispatch, feedback.errore, feedback.erroreSequenza]);

  useEffect(() => {
    if (!feedback.avviso) return;
    const timer = window.setTimeout(
      () => dispatch(avvisoNascosto()),
      NOTICE_AUTO_DISMISS_MS,
    );
    return () => window.clearTimeout(timer);
  }, [dispatch, feedback.avviso]);

  return createPortal(
    <>
      {feedback.errore && (
        <p
          data-private
          className={errorExiting ? 'toast toast-exiting' : 'toast'}
          role="alert"
          data-state={errorExiting ? 'exiting' : 'visible'}>
          {feedback.errore}
          <Button
            variant="ghost"
            className="icon-button"
            aria-label="Chiudi errore"
            onClick={hideError}>
            <X size={20} aria-hidden="true" />
          </Button>
        </p>
      )}
      {feedback.avviso && (
        <p data-private className="toast success" role="status">
          {feedback.avviso}
        </p>
      )}
    </>,
    document.body,
  );
};

export default Feedback;
