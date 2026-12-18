import { toast } from "@/hooks/use-toast";

export interface ManagedUser {
  id: string;
  email: string;
  role: "ADMIN" | "VIEWER";
  createdAt: string;
  updatedAt: string;
}

export const EYE_TOGGLE_CLASS =
  "absolute right-0 top-0 flex h-9 w-9 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toISOString().slice(0, 10);
  } catch {
    return iso;
  }
}

/** Copy a generated password to the clipboard, with a toast either way. */
export async function copyPassword(value: string, label: string): Promise<void> {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    toast({ title: `${label} copied to clipboard` });
  } catch {
    toast({
      title: "Couldn't copy password",
      description: "Reveal the field and copy it manually.",
      variant: "destructive",
    });
  }
}
