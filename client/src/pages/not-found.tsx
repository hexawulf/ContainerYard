import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="flex min-h-[calc(100vh-8rem)] w-full items-center justify-center bg-background px-4 py-12">
      <title>404 - Page Not Found - ContainerYard</title>
      <Card className="w-full max-w-md border-border/80">
        <CardContent className="pt-6 text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-border bg-card">
            <AlertCircle className="h-6 w-6 text-status-danger" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            404 - Page Not Found
          </h1>
          <p className="text-sm text-muted-foreground">
            The page you are looking for doesn't exist or has been moved.
          </p>
          <div className="pt-2 space-y-2">
            <Link href="/dashboard">
              <Button className="w-full">Return to Dashboard</Button>
            </Link>
            <p className="text-center text-sm text-muted-foreground">
              or{" "}
              <a href="/demo" className="font-medium text-primary underline-offset-2 hover:underline">
                try the live demo
              </a>
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
