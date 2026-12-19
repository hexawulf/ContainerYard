import { prisma } from "../db/client";
import type { ContainerSummary } from "../models/containers";
import { log } from "../../vite";

interface RestartEvent {
  hostId: string;
  containerId: string;
  containerName: string;
  timestamp: Date;
  previousState: string;
  currentState: string;
}

/** Containers whose last state is remembered; the ones not seen for longest go first. */
const TRACKED_CONTAINERS_MAX = 5000;

class RestartTrackerService {
  private trackedContainers = new Map<string, string>(); // containerKey -> state

  /**
   * Track container state changes and record restart events
   */
  async trackContainers(containers: ContainerSummary[]): Promise<RestartEvent[]> {
    const restartEvents: RestartEvent[] = [];
    const currentTime = new Date();

    for (const container of containers) {
      const containerKey = `${container.hostId}:${container.id}`;
      const previousState = this.trackedContainers.get(containerKey);
      const currentState = container.state;

      if (previousState && previousState !== currentState) {
        if (this.isRestartEvent(previousState, currentState)) {
          const event: RestartEvent = {
            hostId: container.hostId,
            containerId: container.id,
            containerName: container.name,
            timestamp: currentTime,
            previousState,
            currentState,
          };

          restartEvents.push(event);
          await this.saveRestartEvent(event);
        }
      }

      this.trackedContainers.delete(containerKey); // moves it to the end
      this.trackedContainers.set(containerKey, currentState);
    }
    const surplus = this.trackedContainers.size - TRACKED_CONTAINERS_MAX;
    if (surplus > 0) {
      for (const key of Array.from(this.trackedContainers.keys()).slice(0, surplus)) this.trackedContainers.delete(key);
    }

    return restartEvents;
  }

  /**
   * B4: record a restart detected from the Docker events stream (start and
   * restart actions). Keeps the ContainerRestart readers (alert rules,
   * restart counts) working now that polling-based detection only covers
   * hosts without a Docker socket.
   */
  async recordRestart(row: { hostId: string; containerId: string; containerName: string }): Promise<void> {
    await this.saveRestartEvent({
      hostId: row.hostId,
      containerId: row.containerId,
      containerName: row.containerName,
      timestamp: new Date(),
      previousState: "exited",
      currentState: "running",
    });
  }

  private async saveRestartEvent(event: RestartEvent): Promise<void> {
    if (!prisma) return;
    try {
      await prisma.containerRestart.create({
        data: {
          hostId: event.hostId,
          containerId: event.containerId,
          containerName: event.containerName,
          restartReason: `State changed from ${event.previousState} to ${event.currentState}`,
        },
      });
    } catch (error) {
      log(`Failed to record restart for ${event.containerName}`, "error", error);
    }
  }

  private isRestartEvent(previousState: string, currentState: string): boolean {
    // Unpause (paused -> running) is deliberately NOT a restart: the container
    // never stopped. Only real stop/start cycles count.
    const restartPatterns = [
      { from: "exited", to: "running" },
      { from: "restarting", to: "running" },
    ];

    return restartPatterns.some(
      (pattern) => pattern.from === previousState && pattern.to === currentState,
    );
  }

  /**
   * Get restart count for a container in the specified time window
   */
  async getRestartCount(hostId: string, containerId: string, minutes: number): Promise<number> {
    if (!prisma) return 0;
    try {
      const cutoffTime = new Date(Date.now() - minutes * 60 * 1000);
      return await prisma.containerRestart.count({
        where: {
          hostId,
          containerId,
          createdAt: { gte: cutoffTime },
        },
      });
    } catch (error) {
      log(`Failed to get restart count for ${containerId}`, "error", error);
      return 0;
    }
  }

  /**
   * Clean up old restart records (older than 30 days)
   */
  async cleanupOldRestarts(): Promise<void> {
    if (!prisma) return;
    try {
      const cutoffTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      await prisma.containerRestart.deleteMany({
        where: { createdAt: { lte: cutoffTime } },
      });
      log("Cleaned up old restart records");
    } catch (error) {
      log("Failed to cleanup old restart records", "error", error);
    }
  }

  /**
   * Get containers with recent restarts
   */
  async getContainersWithRecentRestarts(hostId: string, minutes: number): Promise<Array<{
    containerId: string;
    containerName: string;
    restartCount: number;
    lastRestart: Date;
  }>> {
    if (!prisma) return [];
    try {
      const cutoffTime = new Date(Date.now() - minutes * 60 * 1000);
      const restarts = await prisma.containerRestart.findMany({
        where: {
          hostId,
          createdAt: { gte: cutoffTime },
        },
        orderBy: { createdAt: "asc" },
      });

      const containerMap = new Map<string, {
        containerId: string;
        containerName: string;
        restartCount: number;
        lastRestart: Date;
      }>();

      for (const restart of restarts) {
        const key = restart.containerId;
        const existing = containerMap.get(key);

        if (existing) {
          existing.restartCount++;
          if (restart.createdAt > existing.lastRestart) {
            existing.lastRestart = restart.createdAt;
          }
        } else {
          containerMap.set(key, {
            containerId: restart.containerId,
            containerName: restart.containerName,
            restartCount: 1,
            lastRestart: restart.createdAt,
          });
        }
      }

      return Array.from(containerMap.values())
        .sort((a, b) => b.restartCount - a.restartCount);
    } catch (error) {
      log(`Failed to get containers with recent restarts for host ${hostId}`, "error", error);
      return [];
    }
  }
}

export const restartTracker = new RestartTrackerService();
