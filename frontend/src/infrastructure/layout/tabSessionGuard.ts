import type { TacitusId } from '../../domain/tacitusId';

const CHANNEL_NAME = 'tacitus-active-tab-v1';
const STORAGE_KEY = 'tacitus.active-tab.v1';

type TabClaimMessage = {
  type: 'claim';
  tabId: string;
  tacitusId: TacitusId;
  claimedAt: number;
};

const isTabClaimMessage = (value: unknown): value is TabClaimMessage => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    obj.type === 'claim' &&
    typeof obj.tabId === 'string' &&
    obj.tabId.length > 0 &&
    typeof obj.tacitusId === 'string' &&
    obj.tacitusId.length > 0 &&
    typeof obj.claimedAt === 'number'
  );
};

export type TabSessionGuardOptions = {
  tacitusId: TacitusId;
  onSuperseded: () => void;
};

export const startTabSessionGuard = ({
  onSuperseded,
  tacitusId,
}: TabSessionGuardOptions): (() => void) => {
  const tabId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let active = true;
  let channel: BroadcastChannel | undefined;

  const cleanup = () => {
    if (!active) return;
    active = false;
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore close errors.
      }
      channel = undefined;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorage);
    }
  };

  const handleIncomingClaim = (raw: unknown) => {
    if (!active || !isTabClaimMessage(raw)) return;
    if (raw.tacitusId !== tacitusId || raw.tabId === tabId) return;
    cleanup();
    onSuperseded();
  };

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try {
      handleIncomingClaim(JSON.parse(event.newValue));
    } catch {
      // Ignore malformed storage events.
    }
  };

  const claim: TabClaimMessage = {
    type: 'claim',
    tabId,
    tacitusId,
    claimedAt: Date.now(),
  };

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = event => {
        handleIncomingClaim(event.data);
      };
      channel.postMessage(claim);
    } catch {
      channel = undefined;
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorage);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(claim));
    } catch {
      // Ignore restricted storage environments.
    }
  }

  return cleanup;
};
