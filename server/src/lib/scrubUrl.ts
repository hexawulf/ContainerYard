/**
 * Removes URL userinfo (scheme://user:pass@) from free text such as error
 * messages: Node's fetch rejects credentialed URLs with a message that repeats
 * the whole URL. Used by the logger so credentials never reach a log line,
 * whatever the call site interpolated into the message. Up to the last
 * "@", because a password can contain one. Scheme and userinfo are limited in
 * length: without that, a long word costs quadratic time.
 */
export function scrubUrlCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/]{0,1000}@/gi, "$1");
}
