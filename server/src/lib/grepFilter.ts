/** Longest search text a log route accepts. */
export const MAX_GREP_CHARS = 200;

/** Line filter for a search text: upper and lower case are the same, no patterns. */
export function grepFilter(text: string | undefined): (line: string) => boolean {
  if (!text) return () => true;
  const lower = text.slice(0, MAX_GREP_CHARS).toLowerCase();
  return (line) => line.toLowerCase().includes(lower);
}
