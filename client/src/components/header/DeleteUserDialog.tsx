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
import { useFocusReturn } from "@/lib/focusReturn";
import type { ManagedUser } from "./userAdminShared";

interface DeleteUserDialogProps {
  target: ManagedUser | null;
  isPending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

/** The "Delete user" confirmation dialog. */
export function DeleteUserDialog({ target, isPending, onClose, onConfirm }: DeleteUserDialogProps) {
  const focusReturn = useFocusReturn();
  return (
    <AlertDialog
      open={Boolean(target)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <AlertDialogContent data-testid="delete-user-dialog" {...focusReturn.contentProps}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete user account?</AlertDialogTitle>
          <AlertDialogDescription>
            Confirm deleting{" "}
            <span className="font-mono font-semibold text-foreground">
              {target?.email}
            </span>
            . Their saved searches, log bookmarks, and active sessions will be
            permanently removed.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            data-testid="button-confirm-delete-user"
            disabled={isPending}
            onClick={onConfirm}
          >
            {isPending ? "Deleting…" : "Delete User"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
