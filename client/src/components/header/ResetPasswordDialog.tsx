import { FormEvent, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Copy, Eye, EyeOff } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { toast } from "@/hooks/use-toast";
import { useFocusReturn } from "@/lib/focusReturn";
import { apiRequest } from "@/lib/queryClient";
import {
  extractApiErrorMessage,
  generateRandomPassword,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_CHARS,
  validateClientPassword,
} from "./headerUtils";
import { copyPassword, EYE_TOGGLE_CLASS, type ManagedUser } from "./userAdminShared";

interface ResetPasswordDialogProps {
  target: ManagedUser | null;
  onClose: () => void;
}

/** The "Reset Password" sub-dialog. Rendered with key={target.id} so each
 *  target starts with fresh form state. */
export function ResetPasswordDialog({ target, onClose }: ResetPasswordDialogProps) {
  const focusReturn = useFocusReturn();
  const [resetPasswordValue, setResetPasswordValue] = useState("");
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const resetPasswordMutation = useMutation({
    mutationFn: async ({
      userId,
      newPassword: pwd,
    }: {
      userId: string;
      newPassword: string;
    }) => {
      const res = await apiRequest("POST", `/users/${userId}/reset-password`, {
        newPassword: pwd,
      });
      return res.json();
    },
    onSuccess: () => {
      const email = target?.email ?? "user";
      resetAndClose();
      toast({
        title: "Password reset",
        description: `Password updated for ${email}. Their active sessions were revoked.`,
      });
    },
    onError: (err) => {
      setResetError(extractApiErrorMessage(err, "Failed to reset password."));
    },
  });

  const handleResetPasswordSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!target) return;
    setResetError(null);

    const pwdError = validateClientPassword(resetPasswordValue);
    if (pwdError) {
      setResetError(pwdError);
      return;
    }

    resetPasswordMutation.mutate({
      userId: target.id,
      newPassword: resetPasswordValue,
    });
  };

  const resetAndClose = () => {
    setResetPasswordValue("");
    setShowResetPassword(false);
    setResetError(null);
    onClose();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetAndClose();
    }
  };

  return (
    <Dialog open={Boolean(target)} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="reset-password-dialog" className="sm:max-w-md" {...focusReturn.contentProps}>
        <DialogHeader className="text-left">
          <DialogTitle>Reset Password</DialogTitle>
          <DialogDescription>
            Set a new password for{" "}
            <span className="font-medium text-foreground">{target?.email}</span>. All of
            their active sessions will be signed out.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
          {resetError && (
            <Alert variant="destructive" data-testid="reset-password-error">
              <AlertDescription>{resetError}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="reset-user-password">
              New password ({PASSWORD_MIN_CHARS}–{PASSWORD_MAX_BYTES} bytes)
            </Label>
            <div className="relative">
              <Input
                id="reset-user-password"
                data-testid="input-reset-password"
                type={showResetPassword ? "text" : "password"}
                autoComplete="new-password"
                value={resetPasswordValue}
                onChange={(e) => setResetPasswordValue(e.target.value)}
                disabled={resetPasswordMutation.isPending}
                required
                className="pr-10"
              />
              <button
                type="button"
                className={EYE_TOGGLE_CLASS}
                aria-label={
                  showResetPassword ? "Hide reset password" : "Show reset password"
                }
                onClick={() => setShowResetPassword((v) => !v)}
              >
                {showResetPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              data-testid="button-generate-reset-password"
              onClick={() => {
                const generated = generateRandomPassword(16);
                setResetPasswordValue(generated);
                setShowResetPassword(true);
              }}
            >
              Generate
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              data-testid="button-copy-reset-password"
              disabled={!resetPasswordValue}
              onClick={() => void copyPassword(resetPasswordValue, "Reset password")}
            >
              <Copy className="mr-1.5 h-3.5 w-3.5" />
              Copy
            </Button>
          </div>

          <DialogFooter className="gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={resetAndClose}
              disabled={resetPasswordMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              data-testid="button-submit-reset-password"
              disabled={resetPasswordMutation.isPending}
            >
              {resetPasswordMutation.isPending ? "Saving…" : "Save Password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
