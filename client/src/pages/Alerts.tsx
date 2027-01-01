import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Plus, Send, Trash2 } from "lucide-react";
import { useAuth } from "@/components/AuthGate";
import { StatusPill } from "@/components/StatusPill";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiRequest, getQueryFn } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { channelConfig, filterNames, otherFilterParts, parseConfig, withNames } from "@/lib/alertForms";
import { useFocusReturn } from "@/lib/focusReturn";
import type { AlertConditionType, NotificationChannelType } from "@shared/schema";

/**
 * B5/F1: the /alerts page — channels, rules and history with acknowledge.
 * ADMIN edits; VIEWER reads (channel configs arrive redacted from the
 * server). Channel types other than webhook/ntfy (old email/browser rows)
 * are shown as unsupported and cannot be tested.
 */

interface Channel {
  id: number;
  name: string;
  type: string;
  config: string;
  enabled: string;
  createdAt: string;
}

interface Rule {
  id: number;
  name: string;
  description: string | null;
  conditionType: string;
  operator: string;
  threshold: string;
  durationMinutes: number;
  containerFilter: string | null;
  channelId: number;
  enabled: string;
  createdAt: string;
}

interface HistoryRow {
  id: number;
  ruleId: number;
  containerId: string;
  containerName: string;
  message: string;
  severity: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

const CONDITION_TYPES: Array<{ value: AlertConditionType; label: string; thresholdLabel: string; hint: string }> = [
  { value: "container_status", label: "State", thresholdLabel: "State", hint: "running, exited, paused, missing …" },
  { value: "unhealthy", label: "Unhealthy", thresholdLabel: "Health", hint: "unhealthy, healthy, starting …" },
  { value: "restart_count", label: "Restarts", thresholdLabel: "Count", hint: "restarts in the duration window" },
  { value: "cpu_percent", label: "CPU %", thresholdLabel: "Percent", hint: "0–100" },
  { value: "memory_percent", label: "Memory %", thresholdLabel: "Percent", hint: "0–100" },
  { value: "log_pattern", label: "Log text", thresholdLabel: "Text", hint: "substring matched in new log lines" },
];

const OPERATORS = ["==", "!=", ">", ">=", "<", "<=", "contains"];

const SUPPORTED_TYPES = new Set(["webhook", "ntfy"]);

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { hour12: false });
}

export default function AlertsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const channelsQuery = useQuery<Channel[]>({
    queryKey: ["/api/alerts/channels"],
    queryFn: getQueryFn<Channel[]>({ on401: "returnNull" }),
  });
  const rulesQuery = useQuery<Rule[]>({
    queryKey: ["/api/alerts/rules"],
    queryFn: getQueryFn<Rule[]>({ on401: "returnNull" }),
  });
  const historyQuery = useQuery<HistoryRow[]>({
    queryKey: ["/api/alerts/history"],
    queryFn: getQueryFn<HistoryRow[]>({ on401: "returnNull" }),
    // The worker checks every 30 seconds; without this the page never changes.
    refetchInterval: 15_000,
  });

  const channels = useMemo(() => channelsQuery.data ?? [], [channelsQuery.data]);
  const rules = useMemo(() => rulesQuery.data ?? [], [rulesQuery.data]);
  const history = useMemo(() => historyQuery.data ?? [], [historyQuery.data]);

  const [channelDialog, setChannelDialog] = useState<Channel | "new" | null>(null);
  const [ruleDialog, setRuleDialog] = useState<Rule | "new" | null>(null);
  const [toDelete, setToDelete] = useState<{ kind: "channel"; item: Channel } | { kind: "rule"; item: Rule } | null>(
    null,
  );
  // B8: give focus back to the control that opened a dialog when it closes.
  const focusReturn = useFocusReturn();
  const openChannelDialog = (channel: Channel | "new") => {
    focusReturn.capture();
    setChannelDialog(channel);
  };
  const openRuleDialog = (rule: Rule | "new") => {
    focusReturn.capture();
    setRuleDialog(rule);
  };
  const openDelete = (target: { kind: "channel"; item: Channel } | { kind: "rule"; item: Rule }) => {
    focusReturn.capture();
    setToDelete(target);
  };
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["/api/alerts/channels"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/alerts/rules"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/alerts/history"] });
  };

  const removeChannel = async (channel: Channel) => {
    setBusy(true);
    try {
      const res = await apiRequest("DELETE", `/api/alerts/channels/${channel.id}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? `HTTP ${res.status}`);
      toast({ title: "Channel deleted" });
      refresh();
    } catch (e) {
      toast({
        title: "Delete failed",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const removeRule = async (rule: Rule) => {
    setBusy(true);
    try {
      const res = await apiRequest("DELETE", `/api/alerts/rules/${rule.id}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? `HTTP ${res.status}`);
      toast({ title: "Rule deleted" });
      refresh();
    } catch (e) {
      toast({
        title: "Delete failed",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const testChannel = async (channel: Channel) => {
    setBusy(true);
    try {
      const res = await apiRequest("POST", `/api/alerts/channels/${channel.id}/test`);
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; success?: boolean };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      if (body.success === false) throw new Error(body.message ?? "Nothing was sent");
      toast({ title: "Test notification sent", description: body.message });
    } catch (e) {
      toast({ title: "Test failed", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const acknowledge = async (row: HistoryRow) => {
    setBusy(true);
    try {
      const res = await apiRequest("POST", `/api/alerts/history/${row.id}/acknowledge`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? `HTTP ${res.status}`);
      toast({ title: "Alert acknowledged" });
      refresh();
    } catch (e) {
      toast({
        title: "Acknowledge failed",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const rulesUsing = (channelId: number) => rules.filter((r) => r.channelId === channelId).length;

  // B7: turn a rule on and off. Only the changed field is sent (a form sends
  // only what the user changed), so the switch cannot silently reset the
  // rule's filter or channel. The worker already closes a firing alert of a
  // disabled rule without a message; that behaviour is not changed here.
  const toggleRule = async (rule: Rule, enabled: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiRequest("PATCH", `/api/alerts/rules/${rule.id}`, {
        enabled: enabled ? "true" : "false",
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      toast({ title: enabled ? "Rule enabled" : "Rule disabled" });
      refresh();
    } catch (e) {
      toast({
        title: "Update failed",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const loading = channelsQuery.isLoading || rulesQuery.isLoading || historyQuery.isLoading;

  return (
    <div className="mx-auto w-full max-w-container space-y-6 px-3 py-6 sm:px-6" data-testid="alerts-page">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Alerts</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {rules.length} rule{rules.length === 1 ? "" : "s"} · {channels.length} channel
          {channels.length === 1 ? "" : "s"} · {history.filter((h) => !h.resolvedAt).length} firing
        </p>
      </div>

      {loading ? (
        <div className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : (
        <>
          <Card data-testid="channels-card">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">Channels</CardTitle>
              {isAdmin && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openChannelDialog("new")}
                  data-testid="button-new-channel"
                >
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Add channel
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2">
              {channels.length === 0 && (
                <p className="text-sm text-muted-foreground" data-testid="channels-empty">
                  No channels yet. Add a webhook or ntfy channel so rules can notify you.
                </p>
              )}
              {channels.map((channel) => {
                const supported = SUPPORTED_TYPES.has(channel.type);
                return (
                  <div
                    key={channel.id}
                    className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2"
                    data-testid={`channel-row-${channel.id}`}
                  >
                    <span className="text-sm font-medium">{channel.name}</span>
                    <Badge variant="outline" className="text-xs">
                      {channel.type}
                    </Badge>
                    {!supported && (
                      <Badge
                        variant="outline"
                        className="border-status-danger/40 text-xs text-status-danger"
                        data-testid="channel-unsupported"
                      >
                        unsupported
                      </Badge>
                    )}
                    {channel.enabled !== "true" && (
                      <Badge variant="outline" className="text-xs text-muted-foreground">
                        disabled
                      </Badge>
                    )}
                    <span className="ml-auto flex items-center gap-1.5">
                      {isAdmin && supported && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void testChannel(channel)}
                          disabled={busy}
                          data-testid={`button-test-channel-${channel.id}`}
                        >
                          <Send className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> Test
                        </Button>
                      )}
                      {isAdmin && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openChannelDialog(channel)}
                            data-testid={`button-edit-channel-${channel.id}`}
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openDelete({ kind: "channel", item: channel })}
                            disabled={busy}
                            aria-label={`Delete channel ${channel.name}`}
                            data-testid={`button-delete-channel-${channel.id}`}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </>
                      )}
                    </span>
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <Card data-testid="rules-card">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">Rules</CardTitle>
              {isAdmin && (
                <Button size="sm" variant="outline" onClick={() => openRuleDialog("new")} data-testid="button-new-rule">
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Add rule
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2">
              {rules.length === 0 && (
                <p className="text-sm text-muted-foreground" data-testid="rules-empty">
                  No rules yet. A rule watches containers and notifies a channel when its condition holds.
                </p>
              )}
              {rules.map((rule) => {
                const typeLabel =
                  CONDITION_TYPES.find((t) => t.value === rule.conditionType)?.label ?? rule.conditionType;
                const channel = channels.find((c) => c.id === rule.channelId);
                return (
                  <div
                    key={rule.id}
                    className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2"
                    data-testid={`rule-row-${rule.id}`}
                  >
                    <span className="text-sm font-medium">{rule.name}</span>
                    <Badge variant="outline" className="text-xs">
                      {typeLabel}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {rule.operator} {rule.threshold}
                      {rule.durationMinutes > 0 ? ` for ${rule.durationMinutes} min` : ""}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      → {channel?.name ?? `channel ${rule.channelId}`}
                    </span>
                    {rule.enabled !== "true" && (
                      <Badge variant="outline" className="text-xs text-muted-foreground">
                        disabled
                      </Badge>
                    )}
                    <span className="ml-auto flex items-center gap-1.5">
                      {isAdmin && (
                        <Switch
                          checked={rule.enabled === "true"}
                          onCheckedChange={(checked) => void toggleRule(rule, checked)}
                          // Not `disabled`: the browser would drop the focus during the save.
                          aria-disabled={busy}
                          className="aria-disabled:opacity-50"
                          aria-label={`Enable rule ${rule.name}`}
                          data-testid={`switch-rule-${rule.id}`}
                        />
                      )}
                      {isAdmin && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openRuleDialog(rule)}
                            data-testid={`button-edit-rule-${rule.id}`}
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openDelete({ kind: "rule", item: rule })}
                            disabled={busy}
                            aria-label={`Delete rule ${rule.name}`}
                            data-testid={`button-delete-rule-${rule.id}`}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </>
                      )}
                    </span>
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <Card data-testid="history-card">
            <CardHeader>
              <CardTitle className="text-base">History</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {history.length === 0 && (
                <p className="text-sm text-muted-foreground" data-testid="history-empty">
                  Nothing has fired yet.
                </p>
              )}
              {history.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-col gap-1.5 rounded-md border px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2"
                  data-testid={`history-row-${row.id}`}
                >
                  <div className="flex items-center gap-2">
                    <StatusPill
                      tone={row.resolvedAt ? "neutral" : row.severity === "critical" ? "danger" : "warning"}
                      label={row.resolvedAt ? "resolved" : "firing"}
                    />
                    <span className="text-xs text-muted-foreground">{timeLabel(row.createdAt)}</span>
                  </div>
                  <span className="w-full min-w-0 text-sm sm:w-auto sm:flex-1" title={row.message}>
                    {row.message}
                  </span>
                  <div className="flex items-center gap-2">
                    {row.acknowledgedAt ? (
                      <Badge variant="outline" className="text-xs" data-testid="history-acknowledged">
                        acknowledged
                      </Badge>
                    ) : (
                      isAdmin && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void acknowledge(row)}
                          disabled={busy}
                          data-testid={`button-acknowledge-${row.id}`}
                        >
                          Acknowledge
                        </Button>
                      )
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}

      <AlertDialog open={toDelete !== null} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent data-testid="dialog-delete-alert-item" onCloseAutoFocus={focusReturn.onCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {toDelete?.kind}</AlertDialogTitle>
            <AlertDialogDescription>
              Delete &quot;{toDelete?.item.name}&quot;? This cannot be undone.
              {toDelete?.kind === "channel" &&
                rulesUsing(toDelete.item.id) > 0 &&
                ` ${rulesUsing(toDelete.item.id)} rule(s) use this channel and will no longer notify anyone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="button-confirm-delete"
              onClick={() => {
                if (toDelete?.kind === "channel") void removeChannel(toDelete.item);
                if (toDelete?.kind === "rule") void removeRule(toDelete.item);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {channelDialog !== null && (
        <ChannelDialog
          channel={channelDialog === "new" ? null : channelDialog}
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          onClose={() => setChannelDialog(null)}
          onSaved={() => {
            setChannelDialog(null);
            refresh();
          }}
        />
      )}
      {ruleDialog !== null && (
        <RuleDialog
          rule={ruleDialog === "new" ? null : ruleDialog}
          channels={channels}
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          onClose={() => setRuleDialog(null)}
          onSaved={() => {
            setRuleDialog(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function ChannelDialog({
  channel,
  onClose,
  onSaved,
  onCloseAutoFocus,
}: {
  channel: Channel | null;
  onClose: () => void;
  onSaved: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { toast } = useToast();
  const existing = channel ? parseConfig(channel.config) : {};
  const [name, setName] = useState(channel?.name ?? "");
  const [type, setType] = useState<NotificationChannelType>(
    channel && SUPPORTED_TYPES.has(channel.type) ? (channel.type as NotificationChannelType) : "webhook",
  );
  const [url, setUrl] = useState(typeof existing.url === "string" ? existing.url : "");
  const [topic, setTopic] = useState(typeof existing.topic === "string" ? existing.topic : "");
  const [title, setTitle] = useState(typeof existing.title === "string" ? existing.title : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const config = channelConfig(existing, type, { url, topic, title });
      const res = await apiRequest(
        channel ? "PATCH" : "POST",
        channel ? `/api/alerts/channels/${channel.id}` : "/api/alerts/channels",
        {
          name,
          type,
          config,
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      toast({ title: channel ? "Channel updated" : "Channel created" });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="channel-dialog" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{channel ? "Edit channel" : "Add channel"}</DialogTitle>
          <DialogDescription>
            Webhook and ntfy deliveries both go through the server&apos;s SSRF-safe sender.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="channel-name">Name</Label>
            <Input
              id="channel-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="input-channel-name"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="channel-type">Type</Label>
            <Select value={type} onValueChange={(v) => setType(v as NotificationChannelType)}>
              <SelectTrigger id="channel-type" data-testid="select-channel-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="webhook">Webhook</SelectItem>
                <SelectItem value="ntfy">ntfy</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="channel-url">{type === "ntfy" ? "Server URL" : "Webhook URL"}</Label>
            <Input
              id="channel-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              data-testid="input-channel-url"
            />
          </div>
          {type === "ntfy" && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="channel-topic">Topic</Label>
                <Input
                  id="channel-topic"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  data-testid="input-channel-topic"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="channel-title">Title (optional)</Label>
                <Input
                  id="channel-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  data-testid="input-channel-title"
                />
              </div>
            </>
          )}
          {error && (
            <p className="text-sm text-status-danger" data-testid="channel-error">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => void save()}
            disabled={busy || !name.trim() || !url.trim()}
            data-testid="button-save-channel"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RuleDialog({
  rule,
  channels,
  onClose,
  onSaved,
  onCloseAutoFocus,
}: {
  rule: Rule | null;
  channels: Channel[];
  onClose: () => void;
  onSaved: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(rule?.name ?? "");
  const [conditionType, setConditionType] = useState<AlertConditionType>(
    (rule?.conditionType as AlertConditionType) ?? "container_status",
  );
  const [operator, setOperator] = useState(rule?.operator ?? "==");
  const [threshold, setThreshold] = useState(rule?.threshold ?? "");
  const [durationMinutes, setDurationMinutes] = useState(String(rule?.durationMinutes ?? 0));
  const savedNames = filterNames(rule?.containerFilter ?? null);
  const [names, setNames] = useState(savedNames);
  const extraFilter = otherFilterParts(rule?.containerFilter ?? null);
  const [channelId, setChannelId] = useState(String(rule?.channelId ?? channels[0]?.id ?? ""));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const typeMeta = CONDITION_TYPES.find((t) => t.value === conditionType) ?? CONDITION_TYPES[0];
  // Log text has one meaning ("a new line contains it"), so there is no operator to choose.
  const usesOperator = conditionType !== "log_pattern";
  const usesDuration =
    conditionType === "cpu_percent" || conditionType === "memory_percent" || conditionType === "restart_count";

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest(
        rule ? "PATCH" : "POST",
        rule ? `/api/alerts/rules/${rule.id}` : "/api/alerts/rules",
        {
          name,
          conditionType,
          operator: usesOperator ? operator : "contains",
          threshold,
          // A filter this form did not touch is not sent, so it stays as it is.
          ...(names === savedNames ? {} : { containerFilter: withNames(rule?.containerFilter ?? null, names) }),
          durationMinutes: usesDuration ? Number(durationMinutes) || 0 : 0,
          channelId: Number(channelId),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      toast({ title: rule ? "Rule updated" : "Rule created" });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="rule-dialog" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{rule ? "Edit rule" : "Add rule"}</DialogTitle>
          <DialogDescription>
            The worker checks every 30 seconds. A rule fires once and sends one resolved notice when it clears.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="rule-name">Name</Label>
            <Input
              id="rule-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="input-rule-name"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="rule-type">Condition</Label>
              <Select value={conditionType} onValueChange={(v) => setConditionType(v as AlertConditionType)}>
                <SelectTrigger id="rule-type" data-testid="select-rule-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONDITION_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {usesOperator && (
              <div className="space-y-1.5">
                <Label htmlFor="rule-operator">Operator</Label>
                <Select value={operator} onValueChange={setOperator}>
                  <SelectTrigger id="rule-operator" data-testid="select-rule-operator">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {OPERATORS.map((op) => (
                      <SelectItem key={op} value={op}>
                        {op}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          {(conditionType === "restart_count" || conditionType === "log_pattern") && (
            <p className="text-xs text-muted-foreground" data-testid="rule-docker-only">
              Works on Docker hosts only. cAdvisor hosts report neither restarts nor logs.
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="rule-threshold">{typeMeta.thresholdLabel}</Label>
            <Input
              id="rule-threshold"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              placeholder={typeMeta.hint}
              data-testid="input-rule-threshold"
            />
          </div>
          {usesDuration && (
            <div className="space-y-1.5">
              <Label htmlFor="rule-duration">For how many minutes (0 = immediately)</Label>
              <Input
                id="rule-duration"
                type="number"
                min={0}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                data-testid="input-rule-duration"
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="rule-names">Container names (comma-separated, empty = all)</Label>
            <Input
              id="rule-names"
              value={names}
              onChange={(e) => setNames(e.target.value)}
              placeholder="web, api"
              data-testid="input-rule-names"
            />
            {extraFilter && (
              <p className="text-xs text-muted-foreground" data-testid="rule-extra-filter">
                This rule also filters by {extraFilter}. That part stays as it is.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rule-channel">Channel</Label>
            <Select value={channelId} onValueChange={setChannelId}>
              <SelectTrigger id="rule-channel" data-testid="select-rule-channel">
                <SelectValue placeholder="Choose a channel" />
              </SelectTrigger>
              <SelectContent>
                {channels.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error && (
            <p className="text-sm text-status-danger" data-testid="rule-error">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => void save()}
            disabled={busy || !name.trim() || !threshold.trim() || !channelId}
            data-testid="button-save-rule"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
