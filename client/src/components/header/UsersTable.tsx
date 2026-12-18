import { KeyRound, RefreshCw, Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { extractApiErrorMessage } from "./headerUtils";
import { formatDate, type ManagedUser } from "./userAdminShared";

interface UsersTableProps {
  users: ManagedUser[];
  currentUserId: string | undefined;
  adminCount: number;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  onRefresh: () => void;
  onChangeRole: (userId: string, role: "ADMIN" | "VIEWER") => void;
  changeRolePending: boolean;
  onResetPassword: (user: ManagedUser) => void;
  onDelete: (user: ManagedUser) => void;
  deletePending: boolean;
}

/** The existing-accounts table inside the user administration dialog. */
export function UsersTable({
  users,
  currentUserId,
  adminCount,
  isLoading,
  isError,
  error,
  isFetching,
  onRefresh,
  onChangeRole,
  changeRolePending,
  onResetPassword,
  onDelete,
  deletePending,
}: UsersTableProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Accounts ({users.length})
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={onRefresh}
          disabled={isFetching}
        >
          <RefreshCw
            className={`mr-1.5 h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`}
          />
          Refresh
        </Button>
      </div>

      {isLoading ? (
        <div
          data-testid="users-loading"
          className="rounded-md border border-border/80 bg-muted/20 p-6 text-center text-sm text-muted-foreground"
        >
          Loading users…
        </div>
      ) : isError ? (
        <Alert variant="destructive" data-testid="users-query-error">
          <AlertDescription>
            {extractApiErrorMessage(error, "Failed to load users.")}
          </AlertDescription>
        </Alert>
      ) : users.length === 0 ? (
        <div
          data-testid="users-empty"
          className="rounded-md border border-border/80 bg-muted/20 p-6 text-center text-sm text-muted-foreground"
        >
          No users found.
        </div>
      ) : (
        <div className="rounded-md border border-border/80">
          <Table data-testid="users-table">
            <TableHeader className="hidden sm:table-header-group">
              <TableRow>
                <TableHead className="h-9 px-3 text-xs">Email</TableHead>
                <TableHead className="h-9 px-3 text-xs">Role</TableHead>
                <TableHead className="h-9 px-3 text-xs">Created</TableHead>
                <TableHead className="h-9 px-3 text-right text-xs">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => {
                const isSelf = u.id === currentUserId;
                const isLastAdmin = u.role === "ADMIN" && adminCount <= 1;
                const disableDemoteOrDelete = isSelf || isLastAdmin;
                const protectionReason = isSelf
                  ? "You cannot modify or delete your own admin status here"
                  : isLastAdmin
                    ? "Cannot demote or delete the last remaining ADMIN"
                    : undefined;

                return (
                  <TableRow
                    key={u.id}
                    data-testid={`user-row-${u.email}`}
                    className="flex flex-col gap-2 p-3 sm:table-row sm:p-0"
                  >
                    <TableCell className="p-0 font-medium sm:px-3 sm:py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="break-all text-xs sm:text-sm">{u.email}</span>
                        {isSelf && (
                          <Badge
                            variant="secondary"
                            className="px-1.5 py-0 font-mono text-[10px]"
                            data-testid="badge-current-user"
                          >
                            (you)
                          </Badge>
                        )}
                        <Badge
                          variant="outline"
                          className="px-1.5 py-0 font-mono text-[10px] uppercase"
                        >
                          {u.role}
                        </Badge>
                      </div>
                    </TableCell>

                    <TableCell className="p-0 sm:px-3 sm:py-2.5">
                      <Select
                        value={u.role}
                        disabled={disableDemoteOrDelete || changeRolePending}
                        onValueChange={(val) =>
                          onChangeRole(u.id, val as "ADMIN" | "VIEWER")
                        }
                      >
                        <SelectTrigger
                          data-testid={`select-role-${u.email}`}
                          aria-label={`Role for ${u.email}`}
                          title={protectionReason}
                          className="h-8 w-full text-xs font-mono sm:w-28"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ADMIN">ADMIN</SelectItem>
                          <SelectItem value="VIEWER">VIEWER</SelectItem>
                        </SelectContent>
                      </Select>
                    </TableCell>

                    <TableCell className="whitespace-nowrap p-0 font-mono text-xs text-muted-foreground sm:px-3 sm:py-2.5">
                      <span className="sm:hidden">Created </span>
                      {formatDate(u.createdAt)}
                    </TableCell>

                    <TableCell className="p-0 sm:px-3 sm:py-2.5 sm:text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 px-2.5 text-xs"
                          data-testid={`button-reset-password-${u.email}`}
                          aria-label={`Reset password for ${u.email}`}
                          onClick={() => onResetPassword(u)}
                        >
                          <KeyRound className="mr-1 h-3.5 w-3.5" />
                          Reset
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                          data-testid={`button-delete-user-${u.email}`}
                          aria-label={`Delete ${u.email}`}
                          title={protectionReason}
                          disabled={disableDemoteOrDelete || deletePending}
                          onClick={() => onDelete(u)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
