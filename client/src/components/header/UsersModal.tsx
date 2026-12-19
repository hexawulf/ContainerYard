import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useAuth } from "@/components/AuthGate";
import { HEADER_ICON_BUTTON_CLASS } from "@/components/theme-toggle";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { extractApiErrorMessage } from "./headerUtils";
import { AddUserForm } from "./AddUserForm";
import { DeleteUserDialog } from "./DeleteUserDialog";
import { ResetPasswordDialog } from "./ResetPasswordDialog";
import { UsersTable } from "./UsersTable";
import type { ManagedUser } from "./userAdminShared";

export type { ManagedUser } from "./userAdminShared";

/**
 * User administration dialog (ADMIN only): lists accounts and composes the
 * add-user form, the users table, the reset-password dialog and the
 * delete confirmation. Each piece lives in its own file.
 */
export function UsersModal() {
  const { user: currentUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  // Reset-password and delete confirmation targets
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);

  const usersQuery = useQuery<ManagedUser[]>({
    queryKey: ["/api/users"],
    enabled: open && currentUser?.role === "ADMIN",
    staleTime: 0,
  });

  const users = usersQuery.data ?? [];
  const adminCount = users.filter((u) => u.role === "ADMIN").length;

  const deleteUserMutation = useMutation({
    mutationFn: async (userId: string) => {
      const res = await apiRequest("DELETE", `/users/${userId}`);
      return res.json();
    },
    onSuccess: () => {
      const email = deleteTarget?.email ?? "User";
      setDeleteTarget(null);
      setInlineError(null);
      void queryClient.invalidateQueries({ queryKey: ["/api/users"] });
      toast({
        title: "User deleted",
        description: `${email} has been removed.`,
      });
    },
    onError: (err) => {
      setDeleteTarget(null);
      setInlineError(extractApiErrorMessage(err, "Failed to delete user."));
    },
  });

  const changeRoleMutation = useMutation({
    mutationFn: async ({
      userId,
      role,
    }: {
      userId: string;
      role: "ADMIN" | "VIEWER";
    }) => {
      const res = await apiRequest("PATCH", `/users/${userId}`, { role });
      return (await res.json()) as ManagedUser;
    },
    onSuccess: (updated) => {
      setInlineError(null);
      void queryClient.invalidateQueries({ queryKey: ["/api/users"] });
      toast({
        title: "Role updated",
        description: `${updated.email} is now ${updated.role}.`,
      });
    },
    onError: (err) => {
      setInlineError(extractApiErrorMessage(err, "Failed to update role."));
    },
  });

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setInlineError(null);
          }
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Manage users"
                title="Manage users"
                data-testid="button-users"
                className={HEADER_ICON_BUTTON_CLASS}
              >
                <Users className="h-4 w-4 text-foreground" />
                <span className="sr-only">Manage users</span>
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent>Manage users</TooltipContent>
        </Tooltip>

        <DialogContent
          data-testid="users-dialog"
          className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"
        >
          <DialogHeader className="text-left">
            <DialogTitle>User Administration</DialogTitle>
            <DialogDescription>
              Create accounts, change roles, reset passwords, or remove users. Role changes
              and password resets immediately revoke the user&apos;s active sessions. Google
              sign-in requires a ContainerYard user account with the matching email address.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5">
            {inlineError && (
              <Alert variant="destructive" data-testid="users-modal-error">
                <AlertDescription>{inlineError}</AlertDescription>
              </Alert>
            )}

            <UsersTable
              users={users}
              currentUserId={currentUser?.id}
              adminCount={adminCount}
              isLoading={usersQuery.isLoading}
              isError={usersQuery.isError}
              error={usersQuery.error}
              isFetching={usersQuery.isFetching}
              onRefresh={() => void usersQuery.refetch()}
              onChangeRole={(userId, role) => changeRoleMutation.mutate({ userId, role })}
              changeRolePending={changeRoleMutation.isPending}
              onResetPassword={(u) => setResetTarget(u)}
              onDelete={(u) => setDeleteTarget(u)}
              deletePending={deleteUserMutation.isPending}
            />

            <AddUserForm onError={setInlineError} />
          </div>
        </DialogContent>
      </Dialog>

      <ResetPasswordDialog
        key={resetTarget?.id ?? "none"}
        target={resetTarget}
        onClose={() => setResetTarget(null)}
      />

      <DeleteUserDialog
        target={deleteTarget}
        isPending={deleteUserMutation.isPending}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            deleteUserMutation.mutate(deleteTarget.id);
          }
        }}
      />
    </>
  );
}
