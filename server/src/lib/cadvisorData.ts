import { z } from "zod";
import { readBoundedText } from "./boundedBody";
import { HttpError } from "./httpError";

/**
 * What ContainerYard reads from cAdvisor. The hosts are other machines, so
 * nothing in their answers is taken as it is: a wrong value becomes "no value",
 * and an entry without a usable name is left out.
 */
const text = (max: number) =>
  z
    .string()
    .transform((v) => v.slice(0, max))
    .optional()
    .catch(undefined);
// No real counter comes near 2^70; larger ones would become infinite in a sum.
const count = z
  .number()
  .nonnegative()
  .max(2 ** 70)
  .optional()
  .catch(undefined);
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const isTime = (v: string) => v.length <= 64 && TIME.test(v) && Number.isFinite(Date.parse(v));
const time = z.string().refine(isTime).optional().catch(undefined);
/** Most entries of a list inside one container: disks, network interfaces, names. */
const MAX_LIST = 1000;
// Cut before the check: an answer can hold a million wrong entries, and each one costs time.
const list = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => (Array.isArray(v) ? v.slice(0, MAX_LIST) : v), z.array(item).optional()).catch(undefined);

const sampleSchema = z.object({
  timestamp: z.string().refine(isTime).catch(""),
  cpu: z
    .object({ usage: z.object({ total: count }).optional().catch(undefined) })
    .optional()
    .catch(undefined),
  memory: z.object({ usage: count, working_set: count, limit: count }).optional().catch(undefined),
  network: z
    .object({ interfaces: list(z.object({ rx_bytes: count, tx_bytes: count })) })
    .optional()
    .catch(undefined),
  diskio: z
    .object({
      io_service_bytes: list(
        z.object({
          stats: z.object({ Read: count, Write: count, read: count, write: count }).optional().catch(undefined),
        }),
      ),
      io_service_bytes_recursive: list(z.object({ op: text(32), value: count })),
    })
    .optional()
    .catch(undefined),
});

const MAX_LABELS = 200;

const labelsSchema = z
  .custom<Record<string, unknown>>((v) => typeof v === "object" && v !== null && !Array.isArray(v))
  .transform((labels) =>
    Object.fromEntries(
      Object.entries(labels)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .slice(0, MAX_LABELS)
        .map(([key, value]) => [key.slice(0, 255), value.slice(0, 4096)]),
    ),
  )
  .optional()
  .catch(undefined);

const containerSchema = z.object({
  id: text(255),
  name: z.string().max(1024),
  aliases: list(z.string()),
  spec: z
    .object({
      image: text(512),
      creation_time: time,
      labels: labelsSchema,
      memory: z.object({ limit: count }).optional().catch(undefined),
      cpu: z.object({ limit: count }).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  // The last two samples are enough for all values.
  stats: z.preprocess((v) => (Array.isArray(v) ? v.slice(-2) : []), z.array(sampleSchema).catch([])),
});

export type CadvisorContainer = z.infer<typeof containerSchema>;

export function parseCadvisorContainer(raw: unknown): CadvisorContainer | null {
  return containerSchema.safeParse(raw).data ?? null;
}

/** "No limit" is 0 or a number near 2^63 or 2^64, depending on the cgroup version. No machine has a pebibyte. */
const NO_LIMIT_FROM = 2 ** 50;

const machineSchema = z.object({ memory_capacity: z.number().min(1).max(NO_LIMIT_FROM) });

/** Memory of the machine in bytes, from cAdvisor's machine answer. */
export function parseMachineMemory(raw: unknown): number | undefined {
  return machineSchema.safeParse(raw).data?.memory_capacity;
}

/**
 * What a container can use at most, as Docker reports it: its limit, or the
 * memory of the host when it has no limit or a larger one. 0 when neither is
 * known; then there is no percentage.
 */
export function effectiveMemoryLimit(limit: number | undefined, hostMemory: number | undefined): number {
  const own = limit && limit >= 1 && limit < NO_LIMIT_FROM ? limit : 0;
  if (!hostMemory) return own;
  return own > 0 ? Math.min(own, hostMemory) : hostMemory;
}

/** Largest answer. A small NAS sends 14 MB when it does not know the request for two samples. */
export const MAX_ANSWER_BYTES = 32 * 1024 * 1024;
/** Largest answer about one container, with room for a server that sends all of its 60 samples. */
export const MAX_CONTAINER_BYTES = 4 * 1024 * 1024;
/** Most values in an answer: 32 MB of "[],[],[]" would need far more memory than 32 MB. */
const MAX_ANSWER_VALUES = 1_500_000;

export async function readCadvisorJson(
  response: Response,
  signal: AbortSignal,
  maxBytes = MAX_ANSWER_BYTES,
): Promise<unknown> {
  const tooLarge = () => new HttpError("cAdvisor sent too much data", 502);
  const body = await readBoundedText(response, maxBytes, tooLarge, signal);
  let values = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if ((c === 0x2c || c === 0x5b || c === 0x7b) && ++values > MAX_ANSWER_VALUES) throw tooLarge(); // , [ {
  }
  return JSON.parse(body) as unknown;
}
