import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { shortId } from "@/lib/auditLabels";
import { errorMessage } from "@/lib/errors";
import { apiRequest } from "@/lib/queryClient";
import { formatBytes, formatRelativeTime } from "@/lib/utils";
import { useFocusReturn } from "@/lib/focusReturn";
import type { DanglingImage, DanglingImages, DiskUsage, HostSummary, ImageCleanupResult } from "@shared/monitoring";

const ROWS: Array<{ key: keyof DiskUsage; label: string; active: string }> = [
  { key: "images", label: "Images", active: "in use" },
  { key: "containers", label: "Containers", active: "running" },
  { key: "volumes", label: "Volumes", active: "in use" },
  { key: "buildCache", label: "Build cache", active: "in use" },
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * What Docker keeps on disk, and the removal of dangling images. Loaded when
 * the page opens and on "Refresh", never in the background: Docker reads every
 * volume to answer.
 */
export function DiskCard({ host }: { host: HostSummary }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const usage = useQuery<DiskUsage>({ queryKey: ["/api/hosts", host.id, "disk"], staleTime: 0 });
  const dangling = useQuery<DanglingImages>({ queryKey: ["/api/hosts", host.id, "images/dangling"], staleTime: 0 });
  // The list on screen in the dialog is the list that is sent.
  const [preview, setPreview] = useState<DanglingImages | null>(null);
  const [kept, setKept] = useState<ImageCleanupResult[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    setKept([]);
    void usage.refetch();
    void dangling.refetch();
  };

  // B8: give focus back to the preview button when the dialog closes.
  const focusReturn = useFocusReturn();
  const openPreview = async () => {
    focusReturn.capture();
    setBusy(true);
    const { data, error } = await dangling.refetch();
    setBusy(false);
    if (error || !data) {
      toast({ title: "Could not list the images", description: errorMessage(error), variant: "destructive" });
    } else if (data.images.length > 0) {
      setPreview(data);
    }
  };

  const remove = async (images: DanglingImage[]) => {
    setBusy(true);
    try {
      const res = await apiRequest("POST", `/api/hosts/${encodeURIComponent(host.id)}/images/cleanup`, {
        ids: images.map((image) => image.id),
      });
      const { results } = (await res.json()) as { results: ImageCleanupResult[] };
      const notRemoved = results.filter((r) => r.outcome !== "removed");
      setKept(notRemoved);
      toast({
        title: `${plural(results.length - notRemoved.length, "image")} removed`,
        description:
          notRemoved.length > 0 ? `${plural(notRemoved.length, "image")} stayed, see the disk card.` : undefined,
        variant: results.some((r) => r.outcome === "failed") ? "destructive" : "default",
      });
    } catch (error) {
      toast({ title: "Clean-up failed", description: errorMessage(error), variant: "destructive" });
    } finally {
      setBusy(false);
      void usage.refetch();
      void dangling.refetch();
      void queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
    }
  };

  const count = dangling.data?.total ?? 0;
  return (
    <Card data-testid="disk-card">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">Disk on {host.name}</CardTitle>
        <Button
          size="sm"
          variant="outline"
          onClick={refresh}
          disabled={usage.isFetching || busy}
          data-testid="button-refresh-disk"
        >
          <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" /> Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {usage.isError ? (
          <p className="text-sm text-status-danger" role="alert" data-testid="disk-error">
            Docker did not report its disk usage: {errorMessage(usage.error)}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="disk-table">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-2 font-medium">Type</th>
                  <th className="px-2 py-2 text-right font-medium">Count</th>
                  <th className="px-2 py-2 text-right font-medium">Size</th>
                  <th className="py-2 pl-2 text-right font-medium">Unused</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map(({ key, label, active }) => {
                  const entry = usage.data?.[key];
                  return (
                    <tr key={key} className="border-b last:border-0" data-testid={`disk-row-${key}`}>
                      <th scope="row" className="py-2 pr-2 text-left font-medium">
                        {label}
                      </th>
                      {entry ? (
                        <>
                          <td className="px-2 py-2 text-right">
                            {entry.total}
                            {entry.active !== null && (
                              <span className="block text-xs text-muted-foreground sm:ml-1.5 sm:inline">
                                {entry.active} {active}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums">{formatBytes(entry.size)}</td>
                          <td className="py-2 pl-2 text-right font-mono tabular-nums">
                            {formatBytes(entry.reclaimable)}
                          </td>
                        </>
                      ) : (
                        <td colSpan={3} className="py-2 pl-2">
                          <Skeleton className="ml-auto h-5 w-40" />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-3 py-2">
          <div className="min-w-0 flex-1 basis-60">
            <p className="text-sm font-medium">Dangling images</p>
            <p className="text-xs text-muted-foreground" data-testid="dangling-summary">
              {dangling.isError
                ? `Docker did not list them: ${errorMessage(dangling.error)}`
                : !dangling.data
                  ? "Looking for them…"
                  : count === 0
                    ? "None. Every image has a name or a container."
                    : `${plural(count, "image")} without a name that no container uses, usually left over from builds.`}
            </p>
          </div>
          {count > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void openPreview()}
              disabled={busy}
              data-testid="button-preview-cleanup"
            >
              <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> Review and remove
            </Button>
          )}
        </div>

        {kept.length > 0 && (
          <div
            className="rounded-md border border-status-warning/40 px-3 py-2 text-sm"
            role="status"
            data-testid="cleanup-kept"
          >
            <p className="font-medium">Not removed</p>
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {kept.map((r) => (
                <li key={r.id}>
                  <span className="font-mono">{shortId(r.id)}</span>: {r.reason ?? r.outcome}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          ContainerYard never deletes volumes, named images or the build cache.
        </p>
      </CardContent>

      <AlertDialog open={preview !== null} onOpenChange={(open) => !open && setPreview(null)}>
        <AlertDialogContent data-testid="dialog-cleanup" onCloseAutoFocus={focusReturn.onCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {plural(preview?.images.length ?? 0, "dangling image")}</AlertDialogTitle>
            <AlertDialogDescription>
              Exactly these images are removed from {host.name}. This cannot be undone.
              {preview &&
                preview.total > preview.images.length &&
                ` These are the oldest ${preview.images.length} of ${preview.total}; repeat this for the rest.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* Focusable, so the list scrolls with the keyboard too. */}
          <ul
            tabIndex={0}
            aria-label="Images to remove"
            className="max-h-[40vh] divide-y overflow-y-auto rounded-md border text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="cleanup-list"
          >
            {preview?.images.map((image) => (
              <li
                key={image.id}
                className="flex items-center justify-between gap-3 px-3 py-2"
                data-testid="cleanup-item"
                data-image-id={image.id}
              >
                <span className="font-mono" title={image.id}>
                  {shortId(image.id)}
                </span>
                <span className="text-xs text-muted-foreground">{formatRelativeTime(image.createdAt)}</span>
                <span className="font-mono tabular-nums">{formatBytes(image.size)}</span>
              </li>
            ))}
          </ul>
          {preview && <FreedHint images={preview.images} />}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="button-confirm-cleanup"
              onClick={() => preview && void remove(preview.images)}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** Images share layers, so the sizes in the list do not add up to what becomes free. */
function FreedHint({ images }: { images: DanglingImage[] }) {
  if (images.some((image) => image.uniqueSize === null)) return null;
  const least = images.reduce((sum, image) => sum + (image.uniqueSize ?? 0), 0);
  return (
    <p className="text-xs text-muted-foreground" data-testid="cleanup-freed">
      Frees at least {formatBytes(least)}. Images share layers, so the sizes above do not add up.
    </p>
  );
}
