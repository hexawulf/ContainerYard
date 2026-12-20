// client/src/lib/storageKeys.ts
// One place for the localStorage keys of the app. The prefix is "cy." in the
// real app; a demo tab switches it to "cy.demo." before the first render, so
// the demo never touches the storage of the real app (and the theme key is
// deliberately not prefixed: the theme is shared).

let prefix = "cy.";

export function setStoragePrefix(p: string): void {
  prefix = p;
}

export function storageKey(name: string): string {
  return prefix + name;
}
