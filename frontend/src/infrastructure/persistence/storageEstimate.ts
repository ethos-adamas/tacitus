export const estimateStorage = async () => {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (
      usage !== undefined &&
      quota !== undefined &&
      Number.isFinite(usage) &&
      usage >= 0 &&
      Number.isFinite(quota) &&
      quota >= 0
    )
      return { usage, available: Math.max(0, quota - usage) };
  } catch {
    // A denied estimate does not mean writes will fail.
  }
  return undefined;
};

export const ensureLocalSpace = async (bytes: number): Promise<void> => {
  const storage = await estimateStorage();
  if (storage && storage.available < bytes)
    throw new DOMException(
      'Spazio locale insufficiente. Libera spazio in Dati e archiviazione e riprova.',
      'QuotaExceededError',
    );
};

// While finalising, both staged blocks and the completed copy are present.
// Account for base64 expansion and reserve room for metadata and GCM tags.
export const ensureAttachmentSpace = (bytes: number): Promise<void> =>
  ensureLocalSpace(Math.ceil((bytes * 4) / 3) + 64 * 1024);
