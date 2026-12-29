import { useCallback, useEffect, useRef, useState } from 'react';
import { creaCodiceAccoppiamento } from '../../infrastructure/devices/pairingUri';
import type { TacitusId } from '../../domain/tacitusId';
import {
  copyTextToClipboard,
  extractTacitusIdInput,
} from '../../infrastructure/contacts/contactLink';
import {
  createPendingDevicePairing,
  type BrowserIdentity,
  type PendingDevicePairing,
} from '../../infrastructure/identity/identityProvider';
import {
  probeLinkedDeviceAuthorization,
  publishPairingPrekeyBundle,
} from '../../infrastructure/relay/relayConnection';
import { avvisoMostrato } from '../store/feedbackSlice';
import { useDispatch } from '../store/hooks';

const POLL_INTERVAL_MS = 2_500;

export type UseDevicePairingFlowOptions = {
  enabled?: boolean;
  currentTacitusId?: TacitusId;
  invalidTargetError: string;
  sameIdError?: string;
  generatedStatus: string;
  generateFailureError: string;
  probeFailureError: string;
  copySuccessMessage: string;
  beforeGenerate?: () => Promise<void>;
  onAuthorized: (identity: BrowserIdentity) => Promise<void>;
};

export const useDevicePairingFlow = ({
  beforeGenerate,
  copySuccessMessage,
  currentTacitusId,
  enabled = true,
  generateFailureError,
  generatedStatus,
  invalidTargetError,
  onAuthorized,
  probeFailureError,
  sameIdError,
}: UseDevicePairingFlowOptions) => {
  const dispatch = useDispatch();
  const [pendingDevice, setPendingDevice] = useState<PendingDevicePairing>();
  const [pairingCode, setPairingCode] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const inFlightRef = useRef(false);
  // Authorisation is delivered once. A failed local merge can be retried
  // without requesting another bundle or persisting identity keys in Redux.
  const authorized = useRef<BrowserIdentity | undefined>(undefined);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      authorized.current = undefined;
    };
  }, []);

  const clearError = useCallback(() => {
    setError(undefined);
  }, []);

  const reset = useCallback(() => {
    generationRef.current += 1;
    authorized.current = undefined;
    inFlightRef.current = false;
    setPendingDevice(undefined);
    setPairingCode(undefined);
    setStatus(undefined);
    setError(undefined);
    setBusy(false);
  }, []);

  const generate = useCallback(
    async (targetIdInput: string, deviceLabel: string): Promise<boolean> => {
      setError(undefined);
      setStatus(undefined);
      let parsedTargetId: TacitusId;
      try {
        parsedTargetId = extractTacitusIdInput(targetIdInput);
      } catch {
        setError(invalidTargetError);
        return false;
      }
      if (currentTacitusId && parsedTargetId === currentTacitusId) {
        setError(sameIdError ?? invalidTargetError);
        return false;
      }
      const generation = ++generationRef.current;
      authorized.current = undefined;
      setBusy(true);
      try {
        if (beforeGenerate) {
          await beforeGenerate();
          if (!mountedRef.current || generationRef.current !== generation)
            return false;
        }
        const pairing = await createPendingDevicePairing(
          parsedTargetId,
          deviceLabel.trim() || undefined,
        );
        if (!mountedRef.current || generationRef.current !== generation) {
          return false;
        }
        const published = await publishPairingPrekeyBundle(pairing);
        if (!mountedRef.current || generationRef.current !== generation) {
          return false;
        }
        if (published.commitment !== pairing.commitment) {
          throw new Error(
            'Impronta crittografica del dispositivo non corrispondente.',
          );
        }
        const code = creaCodiceAccoppiamento({
          v: 3,
          tacitusId: pairing.tacitusId,
          deviceId: pairing.deviceId,
          label: pairing.label,
          commitment: published.commitment,
        });
        setPendingDevice(pairing);
        setPairingCode(code);
        setStatus(generatedStatus);
        return true;
      } catch (reason) {
        if (mountedRef.current && generationRef.current === generation) {
          setError(
            reason instanceof Error && reason.message
              ? reason.message
              : generateFailureError,
          );
        }
        return false;
      } finally {
        if (mountedRef.current && generationRef.current === generation) {
          setBusy(false);
        }
      }
    },
    [
      beforeGenerate,
      currentTacitusId,
      generateFailureError,
      generatedStatus,
      invalidTargetError,
      sameIdError,
    ],
  );

  const attemptConnection = useCallback(
    async (silent: boolean): Promise<void> => {
      if (
        !pendingDevice ||
        inFlightRef.current ||
        (silent && authorized.current)
      )
        return;
      const generation = generationRef.current;
      inFlightRef.current = true;
      if (!silent) {
        setBusy(true);
        setError(undefined);
      }
      try {
        if (!authorized.current) {
          const result = await probeLinkedDeviceAuthorization(pendingDevice);
          if (!mountedRef.current || generationRef.current !== generation)
            return;
          if (!result.authorized) {
            if (!silent) setStatus(result.reason);
            return;
          }
          authorized.current = result.identity;
        }
        setBusy(true);
        if (currentTacitusId) setStatus('Unione delle chat in corso…');
        await onAuthorized(authorized.current);
        if (mountedRef.current && generationRef.current === generation) {
          authorized.current = undefined;
          setPendingDevice(undefined);
          setPairingCode(undefined);
          setStatus(undefined);
        }
      } catch (reason) {
        if (
          (!silent || authorized.current) &&
          mountedRef.current &&
          generationRef.current === generation
        ) {
          if (currentTacitusId && authorized.current)
            setStatus(
              'Autorizzazione ricevuta. Premi «Completa unione» per riprovare.',
            );
          setError(
            reason instanceof Error && reason.message
              ? reason.message
              : probeFailureError,
          );
        }
      } finally {
        if (generationRef.current === generation) {
          inFlightRef.current = false;
          if (mountedRef.current) {
            setBusy(false);
          }
        }
      }
    },
    [currentTacitusId, onAuthorized, pendingDevice, probeFailureError],
  );

  useEffect(() => {
    if (!enabled || !pendingDevice) return undefined;
    const timer = window.setInterval(() => {
      void attemptConnection(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [attemptConnection, enabled, pendingDevice]);

  const checkNow = useCallback(() => {
    void attemptConnection(false);
  }, [attemptConnection]);

  const copyCode = useCallback(async (): Promise<void> => {
    if (!pairingCode) return;
    try {
      await copyTextToClipboard(pairingCode);
      dispatch(avvisoMostrato(copySuccessMessage));
    } catch {
      setError('Copia del codice non riuscita.');
    }
  }, [copySuccessMessage, dispatch, pairingCode]);

  return {
    busy,
    checkNow,
    clearError,
    copyCode,
    error,
    generate,
    pairingCode,
    reset,
    status,
  };
};
