import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { getQueryFn, apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/components/AuthGate";
import { ActionConfirmDialog } from "@/components/ActionConfirmDialog";
import { errorMessage } from "./ContainerActions";
import { 
  Server, 
  Play, 
  Square, 
  RotateCw, 
  ChevronDown, 
  ChevronRight,
  Activity,
  AlertCircle,
  CheckCircle2,
  Layers,
  Logs
} from "lucide-react";
import type { ContainerSummary, HostSummary } from "@shared/monitoring";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";

interface StackSummary {
  name: string;
  containers: ContainerSummary[];
  containerCount: number;
  runningCount: number;
  stoppedCount: number;
  restartingCount: number;
  pausedCount: number;
  healthStatus: "healthy" | "unhealthy" | "partial" | "unknown";
}

interface StacksResponse {
  stacks: StackSummary[];
  standaloneContainers: ContainerSummary[];
}

interface StackViewProps {
  hostId: string;
  host: HostSummary | null;
  onContainerSelect: (containerId: string) => void;
  onLogsClick: (containerId: string) => void;
  onInspectClick: (containerId: string) => void;
  selectedContainerId?: string | null;
}

function HealthBadge({ status }: { status: StackSummary["healthStatus"] }) {
  const config = {
    healthy: { icon: CheckCircle2, variant: "default" as const, label: "Healthy", className: "" },
    unhealthy: { icon: AlertCircle, variant: "destructive" as const, label: "Unhealthy", className: "" },
    partial: { icon: Activity, variant: "outline" as const, label: "Partial", className: "text-status-warning border-status-warning/40 bg-status-warning/10" },
    unknown: { icon: AlertCircle, variant: "secondary" as const, label: "Unknown", className: "" },
  };

  const { icon: Icon, variant, label, className } = config[status];

  return (
    <Badge variant={variant} className={`gap-1 ${className}`}>
      <Icon className="h-3 w-3" />
      {label}
    </Badge>
  );
}

function ContainerRow({
  container,
  isSelected,
  onSelect,
  onLogsClick,
  onInspectClick,
}: {
  container: ContainerSummary;
  isSelected: boolean;
  onSelect: () => void;
  onLogsClick: () => void;
  onInspectClick: () => void;
}) {
  const stateColor = {
    running: "text-status-running border-status-running/30 bg-status-running/10",
    exited: "text-muted-foreground border-border bg-muted/50",
    restarting: "text-status-warning border-status-warning/30 bg-status-warning/10",
    paused: "text-status-info border-status-info/30 bg-status-info/10",
  }[container.state] || "text-muted-foreground border-border bg-muted/50";

  return (
    <div
      className={`flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between p-3 rounded-md border cursor-pointer transition-colors ${
        isSelected ? "bg-accent" : "hover:bg-muted/50"
      }`}
      onClick={onSelect}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <Server className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-medium truncate" title={container.name}>{container.name}</span>
          <Badge className={`shrink-0 ${stateColor}`} variant="outline">
            {container.state}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground mt-1 truncate" title={container.image}>{container.image}</p>
      </div>
      <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
        <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); onLogsClick(); }}>
          Logs
        </Button>
        <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); onInspectClick(); }}>
          Inspect
        </Button>
      </div>
    </div>
  );
}

function StackCard({
  stack,
  hostId,
  host,
  onContainerSelect,
  onLogsClick,
  onInspectClick,
  selectedContainerId,
}: {
  stack: StackSummary;
  hostId: string;
  host: HostSummary | null;
  onContainerSelect: (containerId: string) => void;
  onLogsClick: (containerId: string) => void;
  onInspectClick: (containerId: string) => void;
  selectedContainerId?: string | null;
}) {
  const [isOpen, setIsOpen] = useState(true);
  const [confirmAction, setConfirmAction] = useState<"stop" | "restart" | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canAct = user?.role === "ADMIN" && host?.provider === "DOCKER";

  const bulkActionMutation = useMutation({
    mutationFn: async ({ action }: { action: "start" | "stop" | "restart" }) => {
      const response = await apiRequest("POST", `/api/hosts/${hostId}/stacks/${encodeURIComponent(stack.name)}/action`, { action });
      return response.json();
    },
    onSuccess: (_data, { action }) => {
      toast({
        title: "Success",
        description: `${stack.name} stack ${action === "stop" ? "stopped" : `${action}ed`} successfully`,
      });
      // Refresh the stacks data
      queryClient.invalidateQueries({ queryKey: ["/api/hosts", hostId, "stacks"] });
      queryClient.invalidateQueries({ queryKey: ["/api/hosts", hostId, "containers"] });
    },
    onError: (error, { action }) => {
      toast({
        title: "Error",
        description: `Failed to ${action} ${stack.name} stack: ${errorMessage(error)}`,
        variant: "destructive",
      });
    },
  });

  const viewStackLogs = () => {
    // Open stack logs in a new window/tab
    window.open(`/api/hosts/${hostId}/stacks/${stack.name}/logs?tail=1000`, '_blank');
  };

  const handleBulkAction = (action: "start" | "stop" | "restart") => {
    if (action === "start") {
      bulkActionMutation.mutate({ action });
    } else {
      setConfirmAction(action);
    }
  };

  return (
    <Card>
      {confirmAction && (
        <ActionConfirmDialog
          isOpen
          kind="stack"
          action={confirmAction}
          containerName={`${stack.name} (${stack.containerCount} containers)`}
          isLoading={bulkActionMutation.isPending}
          onClose={() => setConfirmAction(null)}
          onConfirm={() => {
            bulkActionMutation.mutate({ action: confirmAction });
            setConfirmAction(null);
          }}
        />
      )}
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="p-0 h-6 w-6 shrink-0" aria-label={isOpen ? `Collapse ${stack.name}` : `Expand ${stack.name}`}>
                  {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </Button>
              </CollapsibleTrigger>
              <Layers className="h-4 w-4 shrink-0 text-muted-foreground" />
              <CardTitle className="text-base truncate">{stack.name}</CardTitle>
              <HealthBadge status={stack.healthStatus} />
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button 
                variant="outline" 
                size="sm" 
                title="View stack logs"
                onClick={viewStackLogs}
              >
                <Logs className="h-4 w-4" />
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                title="Start all"
                onClick={() => handleBulkAction("start")}
                disabled={bulkActionMutation.isPending || !canAct}
              >
                <Play className="h-4 w-4" />
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                title="Stop all"
                onClick={() => handleBulkAction("stop")}
                disabled={bulkActionMutation.isPending || !canAct}
              >
                <Square className="h-4 w-4" />
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                title="Restart all"
                onClick={() => handleBulkAction("restart")}
                disabled={bulkActionMutation.isPending || !canAct}
              >
                <RotateCw className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-sm text-muted-foreground mt-2">
            <span>{stack.containerCount} containers</span>
            <span className="text-status-running font-medium">{stack.runningCount} running</span>
            {stack.stoppedCount > 0 && (
              <span className="text-muted-foreground">{stack.stoppedCount} stopped</span>
            )}
            {stack.restartingCount > 0 && (
              <span className="text-status-warning font-medium">{stack.restartingCount} restarting</span>
            )}
          </div>
        </CardHeader>
        <CollapsibleContent>
          <Separator />
          <CardContent className="pt-4 space-y-2">
            {stack.containers.map((container) => (
              <ContainerRow
                key={container.id}
                container={container}
                isSelected={container.id === selectedContainerId}
                onSelect={() => onContainerSelect(container.id)}
                onLogsClick={() => onLogsClick(container.id)}
                onInspectClick={() => onInspectClick(container.id)}
              />
            ))}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

export function StackView({
  hostId,
  host,
  onContainerSelect,
  onLogsClick,
  onInspectClick,
  selectedContainerId,
}: StackViewProps) {
  const { data, isLoading, error } = useQuery<StacksResponse>({
    queryKey: ["/api/hosts", hostId, "stacks"],
    queryFn: getQueryFn<StacksResponse>({ on401: "throw" }),
    enabled: Boolean(hostId),
    // D1: the stacks view refreshes by itself too (mounted only in stacks
    // mode); no polling in a hidden tab.
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-6 space-y-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p className="text-sm text-destructive">Failed to load stacks</p>
        </CardContent>
      </Card>
    );
  }

  if (!data) {
    return null;
  }

  const { stacks = [], standaloneContainers = [] } = data;

  return (
    <div className="space-y-4">
      {stacks.map((stack) => (
        <StackCard
          key={stack.name}
          stack={stack}
          hostId={hostId}
          host={host}
          onContainerSelect={onContainerSelect}
          onLogsClick={onLogsClick}
          onInspectClick={onInspectClick}
          selectedContainerId={selectedContainerId}
        />
      ))}

      {standaloneContainers.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Server className="h-5 w-5" />
              Standalone Containers
            </CardTitle>
          </CardHeader>
          <Separator />
          <CardContent className="pt-4 space-y-2">
            {standaloneContainers.map((container) => (
              <ContainerRow
                key={container.id}
                container={container}
                isSelected={container.id === selectedContainerId}
                onSelect={() => onContainerSelect(container.id)}
                onLogsClick={() => onLogsClick(container.id)}
                onInspectClick={() => onInspectClick(container.id)}
              />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
