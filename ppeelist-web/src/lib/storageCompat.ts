const LEGACY_PREFIX = "tgvio-web:";
const CURRENT_PREFIX = "ppeelist:";

function migrateStorageArea(storage: Storage | undefined): void {
  if (!storage) return;
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(LEGACY_PREFIX)) legacyKeys.push(k);
    }
    for (const oldKey of legacyKeys) {
      const newKey = CURRENT_PREFIX + oldKey.slice(LEGACY_PREFIX.length);
      const oldVal = storage.getItem(oldKey);
      if (oldVal !== null && storage.getItem(newKey) === null) {
        storage.setItem(newKey, oldVal);
      }
      storage.removeItem(oldKey);
    }
  } catch {
    /* private mode or storage unavailable */
  }
}

let migratedOnce = false;

/**
 * Idempotently migrates legacy `tgvio-web:*` keys in `localStorage` and
 * `sessionStorage` to `ppeelist:*` so users keep playback progress, theme,
 * player preferences, and profile state across the rename without leaving
 * stale legacy keys behind on sign-out.
 */
export function migrateLegacyWebStorage(force = false): void {
  if (migratedOnce && !force) return;
  migratedOnce = true;
  if (typeof window === "undefined") return;
  migrateStorageArea(window.localStorage);
  migrateStorageArea(window.sessionStorage);
}
