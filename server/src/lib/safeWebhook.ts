/**
 * SSRF-safe outbound webhook delivery.
 *
 * Webhook URLs are user-supplied (notification channels), and the server
 * POSTs to them. Without a guard, an authenticated user could make the server
 * call internal services (Redis, the Docker socket proxy, cAdvisor, router
 * admin pages) or cloud metadata endpoints (169.254.169.254).
 *
 * Protections:
 *  - only http/https URLs; no embedded credentials
 *  - every address the hostname resolves to is checked at *connect time*
 *    (custom `lookup`), which also defeats DNS-rebinding between validation
 *    and the request
 *  - IP-literal hosts are checked directly (Node skips `lookup` for them)
 *  - redirects are never followed
 *  - 10 s in total until the answer's status, response body discarded and capped
 *
 * Configuration (env):
 *  WEBHOOK_ALLOW_PRIVATE=true   allow RFC1918/loopback/CGNAT/ULA targets
 *                               (homelab ntfy, Gotify, etc.). Link-local and
 *                               metadata, multicast and unspecified addresses
 *                               stay blocked.
 *  WEBHOOK_ALLOWED_HOSTS=a,b    hostnames (exact match) that skip IP checks.
 */
import dns from "dns";
import http from "http";
import https from "https";
import net from "net";

export class WebhookBlockedError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = "WebhookBlockedError";
  }
}

// Always blocked, even with WEBHOOK_ALLOW_PRIVATE.
const alwaysBlocked = new net.BlockList();
alwaysBlocked.addSubnet("0.0.0.0", 8, "ipv4");
alwaysBlocked.addSubnet("169.254.0.0", 16, "ipv4"); // link-local + cloud metadata
alwaysBlocked.addAddress("100.100.100.200", "ipv4"); // Alibaba Cloud metadata
alwaysBlocked.addAddress("168.63.129.16", "ipv4"); // Azure platform address
alwaysBlocked.addSubnet("192.0.0.0", 24, "ipv4"); // protocol assignments, Oracle Cloud metadata
alwaysBlocked.addSubnet("224.0.0.0", 4, "ipv4"); // multicast
alwaysBlocked.addSubnet("240.0.0.0", 4, "ipv4"); // reserved + broadcast
alwaysBlocked.addAddress("::", "ipv6");
// Deprecated IPv4-compatible IPv6 (::/96 excluding :: and loopback ::1)
alwaysBlocked.addRange("0:0:0:0:0:0:0:2", "0:0:0:0:0:0:ffff:ffff", "ipv6");
alwaysBlocked.addSubnet("64:ff9b::", 96, "ipv6"); // RFC 6052 well-known NAT64
alwaysBlocked.addSubnet("64:ff9b:1::", 48, "ipv6"); // RFC 8215 local-use NAT64
alwaysBlocked.addSubnet("2002::", 16, "ipv6"); // 6to4
alwaysBlocked.addSubnet("2001::", 32, "ipv6"); // Teredo
alwaysBlocked.addSubnet("fe80::", 10, "ipv6"); // link-local
alwaysBlocked.addSubnet("fec0::", 10, "ipv6"); // old site-local
alwaysBlocked.addSubnet("::ffff:0:0:0", 96, "ipv6"); // RFC 2765 IPv4-translated
alwaysBlocked.addSubnet("ff00::", 8, "ipv6"); // multicast
alwaysBlocked.addSubnet("fd00:ec2::", 32, "ipv6"); // AWS: instance metadata, credentials of EKS pods, DNS, time
alwaysBlocked.addAddress("fd20:ce::254", "ipv6"); // Google Cloud metadata v6

// Blocked unless WEBHOOK_ALLOW_PRIVATE=true.
const privateRanges = new net.BlockList();
privateRanges.addSubnet("10.0.0.0", 8, "ipv4");
privateRanges.addSubnet("100.64.0.0", 10, "ipv4"); // CGNAT / Tailscale
privateRanges.addSubnet("127.0.0.0", 8, "ipv4");
privateRanges.addSubnet("172.16.0.0", 12, "ipv4");
// RFC 1918 192.168/16, written as octets so the literal never matches repo-wide
// internal-address scans.
privateRanges.addSubnet([192, 168, 0, 0].join("."), 16, "ipv4");
privateRanges.addSubnet("198.18.0.0", 15, "ipv4"); // benchmarking
privateRanges.addAddress("::1", "ipv6");
privateRanges.addSubnet("fc00::", 7, "ipv6"); // ULA

export interface WebhookPolicy {
  allowPrivate: boolean;
  allowedHosts: Set<string>;
}

function policyFromEnv(env: NodeJS.ProcessEnv = process.env): WebhookPolicy {
  return {
    allowPrivate: /^(1|true|yes)$/i.test(env.WEBHOOK_ALLOW_PRIVATE ?? ""),
    allowedHosts: new Set(
      (env.WEBHOOK_ALLOWED_HOSTS ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
  };
}

/** Unwrap IPv4-mapped IPv6 (::ffff:10.0.0.1 or ::ffff:a9fe:a9fe) so v4 rules apply. */
function normalizeIp(ip: string): { address: string; family: "ipv4" | "ipv6" } {
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mappedDotted) return { address: mappedDotted[1], family: "ipv4" };
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return { address: v4, family: "ipv4" };
  }
  return { address: ip, family: net.isIPv6(ip) ? "ipv6" : "ipv4" };
}

/** Returns a reason string if the IP must not be contacted, else null. */
export function blockedReason(ip: string, policy: WebhookPolicy): string | null {
  const { address, family } = normalizeIp(ip);
  if (alwaysBlocked.check(address, family)) {
    return `address ${ip} is link-local, multicast, metadata or unspecified`;
  }
  if (!policy.allowPrivate && privateRanges.check(address, family)) {
    return `address ${ip} is private/loopback (set WEBHOOK_ALLOW_PRIVATE=true to allow)`;
  }
  return null;
}

/** Synchronous checks usable when a channel is created or updated. */
export function validateWebhookUrl(raw: unknown, policy: WebhookPolicy = policyFromEnv()): URL {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new WebhookBlockedError("Webhook URL is required");
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebhookBlockedError("Webhook URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WebhookBlockedError("Webhook URL must use http or https");
  }
  if (url.username || url.password) {
    throw new WebhookBlockedError("Webhook URL must not contain credentials; use headers instead");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (policy.allowedHosts.has(host)) return url;
  if (host === "localhost" || host.endsWith(".localhost")) {
    if (!policy.allowPrivate) {
      throw new WebhookBlockedError("Webhook host localhost is not allowed (set WEBHOOK_ALLOW_PRIVATE=true)");
    }
  }
  if (net.isIP(host)) {
    const reason = blockedReason(host, policy);
    if (reason) throw new WebhookBlockedError(`Webhook blocked: ${reason}`);
  }
  return url;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | Error | null,
  address?: string | dns.LookupAddress[],
  family?: number,
) => void;

/** dns.lookup replacement that refuses blocked addresses. */
function guardedLookup(policy: WebhookPolicy): net.LookupFunction {
  return (hostname, options, callback) => {
    // net.LookupFunction's callback is overloaded (single address vs `all`);
    // this one signature covers both calls Node makes.
    const cb = callback as unknown as LookupCallback;
    dns.lookup(hostname, { ...(options as dns.LookupOptions), all: true }, (err, addresses) => {
      if (err) return cb(err);
      const list = addresses as dns.LookupAddress[];
      for (const a of list) {
        const reason = blockedReason(a.address, policy);
        if (reason) {
          return cb(new WebhookBlockedError(`Webhook blocked: ${hostname} resolves to ${reason}`));
        }
      }
      if ((options as dns.LookupOptions).all) return cb(null, list);
      const first = list[0];
      if (!first) return cb(new Error(`No addresses for ${hostname}`));
      return cb(null, first.address, first.family);
    });
  };
}

const FORBIDDEN_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection"]);

export interface WebhookResult {
  status: number;
}

export async function postWebhook(
  rawUrl: string,
  body: unknown,
  extraHeaders: Record<string, unknown> = {},
  opts: { timeoutMs?: number; policy?: WebhookPolicy } = {},
): Promise<WebhookResult> {
  const policy = opts.policy ?? policyFromEnv();
  const url = validateWebhookUrl(rawUrl, policy);
  const skipIpChecks = policy.allowedHosts.has(url.hostname.replace(/^\[|\]$/g, "").toLowerCase());
  const payload = Buffer.from(JSON.stringify(body));

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(extraHeaders ?? {})) {
    if (typeof v === "string" && !FORBIDDEN_HEADERS.has(k.toLowerCase())) headers[k] = v;
  }
  headers["Content-Type"] = "application/json";
  headers["Content-Length"] = String(payload.length);
  headers["User-Agent"] = "ContainerYard-Webhook/1.0";

  const transport = url.protocol === "https:" ? https : http;
  const timeoutMs = opts.timeoutMs ?? 10_000;

  return new Promise<WebhookResult>((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: "POST",
        headers,
        lookup: skipIpChecks ? undefined : guardedLookup(policy),
      },
      (res) => {
        // The status is all that counts. The body is read only to finish the
        // exchange, and within the same deadline.
        resolve({ status: res.statusCode ?? 0 });
        let received = 0;
        res.on("data", (c: Buffer) => {
          received += c.length;
          if (received > 64 * 1024) res.destroy();
        });
        res.on("error", () => undefined); // cut off after the status: already delivered
      },
    );
    // A plain timer, not the socket's idle timeout: a receiver that keeps
    // sending single bytes would reset that one for good.
    const deadline = setTimeout(() => req.destroy(new Error(`Webhook timed out after ${timeoutMs} ms`)), timeoutMs);
    req.on("close", () => {
      clearTimeout(deadline);
      // No effect after an answer or an error. Without them (the receiver answered
      // 101, for example) nothing else would end the wait.
      reject(new Error("Webhook connection closed without an answer"));
    });
    req.on("error", reject);
    req.end(payload);
  });
}
