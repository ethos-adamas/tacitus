// The relay counts all device.sync.send frames on a connection against the
// same 600-message, 16 MiB rolling window of ten seconds. A 16,000-byte chunk
// takes about 29 kB after both base64 encodings. Allow a short burst, then
// leave room for conversations and other sync traffic, including on loopback.
const FRAME_INTERVAL_MS = 23;
const BURST_FRAMES = 24;

export const createAssetFramePacing = () => {
  let nextFrame = 0;
  let pending = Promise.resolve();

  const reserve = async () => {
    const now = performance.now();
    const slot = Math.max(
      nextFrame,
      now - (BURST_FRAMES - 1) * FRAME_INTERVAL_MS,
    );
    if (slot > now)
      await new Promise<void>(resolve => setTimeout(resolve, slot - now));
    nextFrame = slot + FRAME_INTERVAL_MS;
  };

  // Serialize reservations, never the network or ACK waits. After a tab wakes
  // up, at most one overdue timer can fire before we re-check the clock.
  return () => {
    pending = pending.then(reserve);
    return pending;
  };
};
