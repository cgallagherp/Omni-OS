"use client";
// Small form wrapper around server actions: pending state, error and success feedback.
import { useActionState, useEffect, useRef } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/app/(os)/actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Action = (prev: ActionResult | null, f: FormData) => Promise<ActionResult>;

export function ActionForm({ action, children, className, success, resetOnSuccess }: { action: Action; children: React.ReactNode; className?: string; success?: string; resetOnSuccess?: boolean }) {
  const [state, formAction] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state) return;
    if (state.ok) { if (success) toast.success(success); if (resetOnSuccess) ref.current?.reset(); }
    else toast.error(state.error);
  }, [state, success, resetOnSuccess]);
  return (
    <form ref={ref} action={formAction} className={cn("contents", className)}>
      {children}
      {state && !state.ok ? <p role="alert" className="text-xs text-off-ink basis-full">{state.error}</p> : null}
    </form>
  );
}

export function Submit({ children, variant = "outline", size = "sm", name, value, className }: { children: React.ReactNode; variant?: "brand" | "outline" | "destructive" | "ghost" | "default"; size?: "sm" | "default"; name?: string; value?: string; className?: string }) {
  return <Button type="submit" variant={variant} size={size} name={name} value={value} className={className}>{children}</Button>;
}
