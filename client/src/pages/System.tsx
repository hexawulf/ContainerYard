import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthGate";
import { ActivityCard } from "@/features/system/ActivityCard";
import { DiskCard } from "@/features/system/DiskCard";
import { ensureArray } from "@/lib/utils";
import type { HostSummary } from "@shared/monitoring";

/**
 * /system (ADMIN): disk usage of the local Docker host and the audit log. A
 * VIEWER sees a short explanation, and nothing is requested for them.
 */
export default function SystemPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const { data } = useQuery<HostSummary[]>({ queryKey: ["/api/hosts"], enabled: isAdmin });
  const dockerHost = ensureArray<HostSummary>(data).find((host) => host.provider === "DOCKER");

  return (
    <div className="mx-auto w-full max-w-container space-y-6 px-3 py-6 sm:px-6" data-testid="system-page">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">System</h1>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="system-subtitle">
          {isAdmin ? "Disk usage and the record of changes" : "Only administrators can see disk usage and activity."}
        </p>
      </div>
      {isAdmin && (
        <>
          {dockerHost && <DiskCard host={dockerHost} />}
          <ActivityCard />
        </>
      )}
    </div>
  );
}
