/** The search shortcut as it is written on the keyboard of the platform. Cmd+K and Ctrl+K both work everywhere. */
export function shortcutLabel(platform: string): string {
  return /mac|iphone|ipad|ipod/i.test(platform) ? "⌘K" : "Ctrl K";
}
