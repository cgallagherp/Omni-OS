import { redirect } from "next/navigation";
import { getViewer, signIn } from "@/lib/auth/session";
import { company, isSimulated } from "@/lib/app/queries";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getViewer()) redirect("/");
  const [c, sim, sp] = await Promise.all([company(), isSimulated(), searchParams]);
  async function login(f: FormData) {
    "use server";
    const ok = await signIn(String(f.get("email") ?? ""), String(f.get("password") ?? ""));
    redirect(ok ? "/" : "/login?error=1");
  }
  return (
    <main className="min-h-dvh grid place-items-center p-6" style={{ ["--brand" as string]: c?.branding.primary }}>
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 shadow-sm">
        <div className="text-lg font-semibold" style={{ color: c?.branding.primary }}>{c?.branding.logoText ?? c?.name}</div>
        <p className="text-sm text-muted-foreground mb-5">Operating system — sign in</p>
        <form action={login} className="space-y-3">
          <Input name="email" type="email" placeholder="Email" required autoComplete="username" aria-label="Email" />
          <Input name="password" type="password" placeholder="Password" required autoComplete="current-password" aria-label="Password" />
          {sp.error ? <p role="alert" className="text-xs text-off-ink">Email or password not recognised.</p> : null}
          <Button type="submit" className="w-full" style={{ background: c?.branding.primary, color: "#fff" }}>Sign in</Button>
        </form>
        {sim ? <p className="text-xs text-muted-foreground mt-5">Simulated instance. Demo sign-in: ceo@infoshare.example / omni-os-demo-2026</p> : null}
      </div>
    </main>
  );
}
