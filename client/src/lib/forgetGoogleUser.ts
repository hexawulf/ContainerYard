/**
 * Versions before 7.4.0 left the Google user in this database of the Firebase
 * library, with a token that stays valid for months. Nothing uses it now.
 */
export function forgetGoogleUser(storage: IDBFactory | undefined = globalThis.indexedDB): void {
  try {
    storage?.deleteDatabase("firebaseLocalStorageDb");
  } catch {
    // A browser that blocks the storage has nothing in it.
  }
}
