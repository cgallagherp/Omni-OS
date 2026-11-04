"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { signIn as sessionSignIn, signOut as sessionSignOut } from "@/lib/auth/session";

const schema = z.object({ email: z.string().trim().email(), password: z.string().min(1), next: z.string().optional() });

export async function signIn(_prev: { error?: string } | undefined, fd: FormData): Promise<{ error?: string }> {
  const parsed = schema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { error: "Enter a valid email address and password." };
  if (!(await sessionSignIn(parsed.data.email, parsed.data.password))) return { error: "Incorrect email or password." };
  const next = parsed.data.next && parsed.data.next.startsWith("/") && !parsed.data.next.startsWith("//") ? parsed.data.next : "/";
  redirect(next);
}

export async function signOut() {
  await sessionSignOut();
  redirect("/login");
}
