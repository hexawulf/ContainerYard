import { FormEvent, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Copy, Eye, EyeOff, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  extractApiErrorMessage,
  generateRandomPassword,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_CHARS,
  validateClientPassword,
} from "./headerUtils";
import { copyPassword, EYE_TOGGLE_CLASS, type ManagedUser } from "./userAdminShared";

interface AddUserFormProps {
  /** Report a form or server error to the dialog-level error alert. */
  onError: (message: string | null) => void;
}

/** The "Add User" form inside the user administration dialog. */
export function AddUserForm({ onError }: AddUserFormProps) {
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"ADMIN" | "VIEWER">("VIEWER");
  const [newPassword, setNewPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);

  const createUserMutation = useMutation({
    mutationFn: async (payload: {
      email: string;
      role: "ADMIN" | "VIEWER";
      password: string;
    }) => {
      const res = await apiRequest("POST", "/users", payload);
      return (await res.json()) as ManagedUser;
    },
    onSuccess: (created) => {
      onError(null);
      setNewEmail("");
      setNewRole("VIEWER");
      setNewPassword("");
      setShowNewPassword(false);
      void queryClient.invalidateQueries({ queryKey: ["/api/users"] });
      toast({
        title: "User created",
        description: `${created.email} (${created.role}) has been added.`,
      });
    },
    onError: (err) => {
      onError(extractApiErrorMessage(err, "Failed to create user."));
    },
  });

  const handleCreateUser = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    onError(null);

    const trimmedEmail = newEmail.trim();
    if (!trimmedEmail) {
      onError("Email is required.");
      return;
    }
    const pwdError = validateClientPassword(newPassword);
    if (pwdError) {
      onError(pwdError);
      return;
    }

    createUserMutation.mutate({
      email: trimmedEmail,
      role: newRole,
      password: newPassword,
    });
  };

  return (
    <form
      onSubmit={handleCreateUser}
      data-testid="form-create-user"
      className="space-y-3 rounded-md border border-border/80 bg-muted/20 p-4"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-foreground">
        <UserPlus className="h-3.5 w-3.5 text-primary" />
        Add User
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="space-y-1 sm:col-span-5">
          <Label htmlFor="new-user-email" className="text-xs">
            Email
          </Label>
          <Input
            id="new-user-email"
            data-testid="input-new-user-email"
            type="email"
            placeholder="user@example.com"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            disabled={createUserMutation.isPending}
            required
          />
        </div>

        <div className="space-y-1 sm:col-span-3">
          <Label htmlFor="new-user-role" className="text-xs">
            Role
          </Label>
          <Select
            value={newRole}
            onValueChange={(v) => setNewRole(v as "ADMIN" | "VIEWER")}
            disabled={createUserMutation.isPending}
          >
            <SelectTrigger
              id="new-user-role"
              data-testid="select-new-user-role"
              className="font-mono text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="VIEWER">VIEWER</SelectItem>
              <SelectItem value="ADMIN">ADMIN</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1 sm:col-span-4">
          <Label htmlFor="new-user-password" className="text-xs">
            Initial Password ({PASSWORD_MIN_CHARS}–{PASSWORD_MAX_BYTES} B)
          </Label>
          <div className="relative">
            <Input
              id="new-user-password"
              data-testid="input-new-user-password"
              type={showNewPassword ? "text" : "password"}
              autoComplete="new-password"
              placeholder="At least 12 chars"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              disabled={createUserMutation.isPending}
              required
              className="pr-9"
            />
            <button
              type="button"
              className={EYE_TOGGLE_CLASS}
              aria-label={
                showNewPassword ? "Hide initial password" : "Show initial password"
              }
              onClick={() => setShowNewPassword((v) => !v)}
            >
              {showNewPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            data-testid="button-generate-new-password"
            onClick={() => {
              const generated = generateRandomPassword(16);
              setNewPassword(generated);
              setShowNewPassword(true);
            }}
          >
            Generate password
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            data-testid="button-copy-new-password"
            disabled={!newPassword}
            onClick={() => void copyPassword(newPassword, "Initial password")}
          >
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            Copy
          </Button>
        </div>

        <Button
          type="submit"
          size="sm"
          data-testid="button-create-user"
          disabled={createUserMutation.isPending}
        >
          {createUserMutation.isPending ? "Adding…" : "Add User"}
        </Button>
      </div>
    </form>
  );
}
