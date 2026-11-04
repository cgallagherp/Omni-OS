import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { company, counts, isSimulated } from "@/lib/app/queries";
import { deriveBrandTokens, tokensToStyle } from "@/lib/brand";
import { logout } from "./actions";
import { Nav } from "@/components/os/nav";

export default async function OsLayout({ children }: { children: React.ReactNode }) {
  const v = await requireViewer();
  const [c, n, sim] = await Promise.all([company(), counts(), isSimulated()]);
  const style = tokensToStyle(deriveBrandTokens({ primary: c?.branding.primary, secondary: c?.branding.secondary, accent: c?.branding.accent }));
  const items = [
    { href: "/", label: "Overview" },
    { href: "/north-star", label: "North Star" },
    { href: "/flight-plan", label: "Flight Plan" },
    { href: "/performance", label: "Performance" },
    { href: "/agents", label: "Agent activity", badge: n?.open },
    { href: "/decisions", label: "Decisions", badge: n?.decisions, urgent: true },
    { href: "/actions", label: "Actions", badge: n?.active },
    { href: "/outcomes", label: "Outcomes" },
    { href: "/integration", label: "Integration" },
    { href: "/settings", label: "Settings" },
  ];
  return (
    <div style={style as React.CSSProperties} className="min-h-dvh md:grid md:grid-cols-[220px_1fr]">
      <aside className="border-b md:border-b-0 md:border-r bg-card md:min-h-dvh px-3 py-4">
        <Link href="/" className="block px-2 mb-4">
          <div className="font-semibold text-brand-ink">{c?.branding.logoText ?? c?.name}</div>
          <div className="text-[11px] text-muted-foreground">Operating system</div>
        </Link>
        <Nav items={items} />
        <div className="mt-6 px-2 text-xs text-muted-foreground border-t pt-3">
          <div className="font-medium text-foreground">{v.name}</div>
          <div className="capitalize">{v.role.replace("_", " ")}</div>
          <form action={logout}><button className="mt-2 underline">Sign out</button></form>
        </div>
      </aside>
      <div className="min-w-0">
        {sim ? (
          <div className="bg-risk-bg text-risk-ink text-xs px-4 py-1.5 border-b">
            Simulated data: business data is synthetic until live read-only connections are approved. Configuration marked “draft” needs management confirmation.
          </div>
        ) : null}
        <main className="px-4 md:px-8 py-6 max-w-[1200px]">{children}</main>
      </div>
    </div>
  );
}
