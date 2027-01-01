import type Docker from "dockerode";
import { IMAGE_CLEANUP_MAX } from "@shared/schema";
import type { DanglingImages, DiskUsage, DiskUsageEntry, ImageCleanupResult } from "@shared/monitoring";
import type { HostConfig } from "../config/hosts";
import { errorInfo } from "../lib/httpError";
import { TtlCache } from "../lib/ttlCache";
import { getDockerClientForHost } from "./docker";

/**
 * Disk usage of a Docker host, and the removal of dangling images.
 *
 * The clean-up removes exactly the image ids it is given, one by one. It never
 * calls a Docker "prune" endpoint, which decides by itself what to delete, and
 * there is no code here that deletes a volume.
 */

/** Docker walks every volume to answer, so callers that arrive together share one answer. */
const usageCache = new TtlCache({ ttlMs: 5_000 });

/** Totals that Docker computes itself (API 1.52 and later). */
interface UsageTotals {
  ActiveCount?: number;
  TotalCount?: number;
  TotalSize?: number;
  Reclaimable?: number;
}

export interface RawDiskUsage {
  ImageUsage?: UsageTotals;
  ContainerUsage?: UsageTotals;
  VolumeUsage?: UsageTotals;
  BuildCacheUsage?: UsageTotals;
  LayersSize?: number;
  Images?: Array<{ Size?: number; SharedSize?: number; Containers?: number }> | null;
  Containers?: Array<{ State?: string; SizeRw?: number }> | null;
  Volumes?: Array<{ UsageData?: { Size?: number; RefCount?: number } | null }> | null;
  BuildCache?: Array<{ Size?: number; InUse?: boolean; Shared?: boolean }> | null;
}

/** Docker writes -1 for a size it did not compute. */
const known = (size: number | undefined): number => (size !== undefined && size > 0 ? size : 0);
const sum = <T>(items: T[], size: (item: T) => number): number => items.reduce((total, item) => total + size(item), 0);

function fromTotals(t: UsageTotals, active: number | null): DiskUsageEntry {
  // Docker leaves out fields that are zero.
  return { total: t.TotalCount ?? 0, active, size: known(t.TotalSize), reclaimable: known(t.Reclaimable) };
}

/** Docker's own totals when it sends them, else the same sums that "docker system df" makes from the lists. */
export function normalizeDiskUsage(raw: RawDiskUsage): DiskUsage {
  const images = raw.Images ?? [];
  const containers = raw.Containers ?? [];
  const volumes = raw.Volumes ?? [];
  const cache = raw.BuildCache ?? [];
  const layers = known(raw.LayersSize);
  const usedImages = images.filter((i) => known(i.Containers) > 0);
  const isRunning = (c: { State?: string }) => ["running", "paused", "restarting"].includes(c.State ?? "");
  const running = containers.filter(isRunning).length;
  const usedVolumes = volumes.filter((v) => known(v.UsageData?.RefCount) > 0);

  return {
    images: raw.ImageUsage
      ? fromTotals(raw.ImageUsage, raw.ImageUsage.ActiveCount ?? 0)
      : {
          total: images.length,
          active: usedImages.length,
          size: layers,
          reclaimable: Math.max(0, layers - sum(usedImages, (i) => known(i.Size) - known(i.SharedSize))),
        },
    containers: raw.ContainerUsage
      ? // The running count is in the list; newer engines may leave the list out.
        fromTotals(raw.ContainerUsage, raw.ContainerUsage.ActiveCount ?? (raw.Containers ? running : null))
      : {
          total: containers.length,
          active: running,
          size: sum(containers, (c) => known(c.SizeRw)),
          reclaimable: sum(
            containers.filter((c) => !isRunning(c)),
            (c) => known(c.SizeRw),
          ),
        },
    volumes: raw.VolumeUsage
      ? fromTotals(raw.VolumeUsage, raw.VolumeUsage.ActiveCount ?? 0)
      : {
          total: volumes.length,
          active: usedVolumes.length,
          size: sum(volumes, (v) => known(v.UsageData?.Size)),
          reclaimable: sum(
            volumes.filter((v) => !usedVolumes.includes(v)),
            (v) => known(v.UsageData?.Size),
          ),
        },
    buildCache: raw.BuildCacheUsage
      ? fromTotals(raw.BuildCacheUsage, raw.BuildCacheUsage.ActiveCount ?? null)
      : {
          total: cache.length,
          active: cache.filter((c) => c.InUse).length,
          size: sum(
            cache.filter((c) => !c.Shared),
            (c) => known(c.Size),
          ),
          reclaimable: sum(
            cache.filter((c) => !c.Shared && !c.InUse),
            (c) => known(c.Size),
          ),
        },
  };
}

export function getDiskUsage(host: HostConfig): Promise<DiskUsage> {
  const docker = getDockerClientForHost(host, "diskUsage");
  return usageCache.get(`df:${host.id}`, async () => normalizeDiskUsage((await docker.df()) as RawDiskUsage));
}

/** Images that a container uses, running or not: Docker would refuse to remove them. */
async function imagesInUse(docker: Docker): Promise<Set<string>> {
  return new Set((await docker.listContainers({ all: true })).map((c) => c.ImageID));
}

/** What a clean-up would remove now: no name, and no container uses it. Oldest first. */
export async function listDanglingImages(host: HostConfig): Promise<DanglingImages> {
  const docker = getDockerClientForHost(host);
  const [listed, inUse] = await Promise.all([
    docker.listImages({ filters: { dangling: ["true"] }, "shared-size": true } as Docker.ListImagesOptions),
    imagesInUse(docker),
  ]);
  const dangling = listed
    .filter((image) => !hasName(image.RepoTags) && !inUse.has(image.Id))
    .sort((a, b) => a.Created - b.Created || a.Id.localeCompare(b.Id));
  return {
    total: dangling.length,
    images: dangling.slice(0, IMAGE_CLEANUP_MAX).map((image) => ({
      id: image.Id,
      createdAt: new Date(image.Created * 1000).toISOString(),
      size: image.Size,
      uniqueSize: image.SharedSize >= 0 ? Math.max(0, image.Size - image.SharedSize) : null,
    })),
  };
}

/** Older engines list a dangling image with the tag "<none>:<none>". */
function hasName(tags: string[] | null | undefined): boolean {
  return (tags ?? []).some((tag) => tag !== "<none>:<none>");
}

/**
 * Remove the given images and nothing else. Time passes between the preview and
 * the click, so each image is looked at again right before it goes: one that got
 * a name or a container in the meantime stays.
 */
export async function removeDanglingImages(
  host: HostConfig,
  ids: string[],
  /** Called before each image, and its answer after it: what is removed must be on record if the app ends half way. */
  begin: (id: string) => Promise<(result: ImageCleanupResult) => Promise<void>> = async () => async () => undefined,
): Promise<ImageCleanupResult[]> {
  const docker = getDockerClientForHost(host, "diskUsage");
  const results: ImageCleanupResult[] = [];
  const inUse = await imagesInUse(docker);
  for (const id of ids) {
    const finish = await begin(id);
    const result = await removeOne(docker, id, inUse);
    results.push(result);
    await finish(result);
  }
  usageCache.invalidate(`df:${host.id}`);
  return results;
}

async function removeOne(docker: Docker, id: string, inUse: Set<string>): Promise<ImageCleanupResult> {
  try {
    if (inUse.has(id)) return { id, outcome: "skipped", reason: "a container uses it" };
    const image = docker.getImage(id);
    const info = await image.inspect();
    // Only an exact id may match, whatever the engine resolves the reference to.
    if (info.Id !== id) return { id, outcome: "skipped", reason: "not the same image" };
    if (hasName(info.RepoTags)) return { id, outcome: "skipped", reason: "it has a name now" };
    // force: false - Docker itself refuses an image that a container uses.
    // noprune: true - untagged parent images stay; they were not in the list.
    await image.remove({ force: false, noprune: true });
    return { id, outcome: "removed" };
  } catch (error) {
    const info = errorInfo(error);
    const status = info.statusCode ?? info.status;
    if (status === 404) return { id, outcome: "skipped", reason: "already gone" };
    if (status === 409) return { id, outcome: "skipped", reason: info.jsonMessage ?? "in use" };
    return { id, outcome: "failed", reason: info.jsonMessage ?? info.message };
  }
}
