import { parseContainerStatus, type ContainerSummary } from "./containers";

export interface StackSummary {
  name: string;
  containers: ContainerSummary[];
  containerCount: number;
  runningCount: number;
  stoppedCount: number;
  restartingCount: number;
  pausedCount: number;
  healthStatus: "healthy" | "unhealthy" | "partial" | "unknown";
}

export function groupContainersByStack(containers: ContainerSummary[]): {
  stacks: StackSummary[];
  standaloneContainers: ContainerSummary[];
} {
  const stackMap = new Map<string, ContainerSummary[]>();
  const standaloneContainers: ContainerSummary[] = [];

  // Group containers by compose project
  for (const container of containers) {
    if (container.composeProject) {
      const existing = stackMap.get(container.composeProject) || [];
      existing.push(container);
      stackMap.set(container.composeProject, existing);
    } else {
      standaloneContainers.push(container);
    }
  }

  // Create stack summaries
  const stacks: StackSummary[] = [];
  for (const [name, stackContainers] of Array.from(stackMap.entries())) {
    const runningCount = stackContainers.filter((c: ContainerSummary) => c.state === "running").length;
    const stoppedCount = stackContainers.filter((c: ContainerSummary) => c.state === "exited").length;
    const restartingCount = stackContainers.filter((c: ContainerSummary) => c.state === "restarting").length;
    const pausedCount = stackContainers.filter((c: ContainerSummary) => c.state === "paused").length;

    // Health comes from Docker, not just from running counts:
    // - a member whose healthcheck fails (or that exited non-zero, or is
    //   dead) makes the stack unhealthy;
    // - a crash-looping, paused or health-starting member makes it partial;
    // - a finished one-shot (exited 0) is a completed job, not a degradation;
    // - all-exited stacks whose exit codes cannot be parsed keep the legacy
    //   fallback (nothing running -> unhealthy).
    const parsed = stackContainers.map((c) => ({
      state: c.state,
      health: c.health ?? parseContainerStatus(c.status).health,
      exitCode: parseContainerStatus(c.status).exitCode,
    }));
    const anyUnhealthy = parsed.some(
      (p) =>
        p.health === "unhealthy" ||
        p.state === "dead" ||
        (p.state === "exited" && p.exitCode !== null && p.exitCode !== 0),
    );
    const anyDegraded = parsed.some(
      (p) =>
        p.state === "restarting" ||
        p.state === "paused" ||
        (p.state === "running" && p.health === "starting"),
    );
    const allRunningOrFinished = parsed.every(
      (p) => p.state === "running" || (p.state === "exited" && p.exitCode === 0),
    );

    let healthStatus: "healthy" | "unhealthy" | "partial" | "unknown";
    if (anyUnhealthy) {
      healthStatus = "unhealthy";
    } else if (anyDegraded) {
      healthStatus = "partial";
    } else if (allRunningOrFinished) {
      healthStatus = "healthy";
    } else if (runningCount === 0) {
      healthStatus = "unhealthy";
    } else {
      healthStatus = "partial";
    }

    stacks.push({
      name,
      containers: stackContainers,
      containerCount: stackContainers.length,
      runningCount,
      stoppedCount,
      restartingCount,
      pausedCount,
      healthStatus,
    });
  }

  return { stacks, standaloneContainers };
}

export function getStackByName(
  containers: ContainerSummary[],
  stackName: string
): StackSummary | undefined {
  const { stacks } = groupContainersByStack(containers);
  return stacks.find((stack) => stack.name === stackName);
}
