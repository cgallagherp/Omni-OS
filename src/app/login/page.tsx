import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCompany, getViewer } from "@/lib/auth";
import { brand } from "@/config/brand";
import { one, pool, q } from "@/lib/db";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (await getViewer()) redirect("/");
  const { next } = await searchParams;
  const company = await getCompany();
  const b = await one<{ primary_color: string | null }>(pool("app"), "select primary_color from company_branding");
  // Demonstration accounts (shared password) are offered only on simulated data AND only in local
  // development or when explicitly enabled. Never on a deployment others can reach.
  const demoLogins = process.env.NODE_ENV !== "production" || process.env.OS_DEMO_LOGINS === "true";
  const personas = company?.is_demo && demoLogins
    ? (await q<{ email: string; name: string; role: string }>(pool("app"), "select email, name, role from users where active and email like '%@infoshare.example' order by role = 'ceo' desc, name"))
        .map((u) => ({ group: company.name, email: u.email, name: u.name, role: u.role.replace("_", " ") }))
    : [];
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-omni-charcoal p-10 text-white lg:flex">
        <span className="flex items-center gap-2.5">
          <span className="text-2xl font-semibold tracking-tight" style={{ color: b?.primary_color ?? undefined }}>{company?.name}</span>
          <span className="border-l border-white/25 pl-2.5 text-lg text-white/70">{brand.product}</span>
        </span>
        <div className="max-w-md">
          <p className="text-[13px] font-medium tracking-wide uppercase" style={{ color: b?.primary_color ?? undefined }}>{company?.name} operating system</p>
          <h1 className="mt-3 text-3xl leading-tight font-semibold tracking-tight text-balance">{brand.tagline}</h1>
          <div className="mt-10 grid grid-cols-2 gap-px overflow-hidden rounded-lg bg-white/10 text-sm">
            {[
              ["North Star", "Where are we going?"],
              ["Flight Plan", "How do we get there?"],
              ["Crew", "Who will deliver it?"],
              ["Mission Control", "How do we ensure execution?"],
            ].map(([t, d]) => (
              <div key={t} className="bg-omni-charcoal p-4">
                <div className="font-medium">{t}</div>
                <div className="mt-0.5 text-white/55">{d}</div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-white/40">Confidential. Access is restricted to authorised {company?.name} users.</p>
      </aside>
      <main className="flex flex-col items-center justify-center px-5 py-12">
        <div className="w-full max-w-sm">
          <p className="mb-8 font-semibold lg:hidden">{company?.name}</p>
          <h2 className="text-xl font-semibold tracking-tight">Sign in</h2>
          <p className="mt-1 text-sm text-muted-foreground">Use your {company?.name} account.</p>
          <LoginForm next={next} personas={personas} demoPassword={personas.length ? "omni-os-demo-2026" : undefined} />
        </div>
      </main>
    </div>
  );
}
