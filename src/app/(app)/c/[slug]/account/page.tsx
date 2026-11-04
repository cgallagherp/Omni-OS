import { getCompanyContext } from "@/lib/auth";
import { PageHeader } from "@/components/os/page";
import { PasswordForm } from "@/components/account/password-form";

export default async function AccountPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  return (
    <div className="fade-in max-w-3xl">
      <PageHeader eyebrow="Account" title={ctx.viewer.fullName} description={ctx.viewer.email} />
      <section className="rounded-lg border bg-card p-5">
        <h2 className="mb-4 text-sm font-semibold">Change password</h2>
        <PasswordForm />
      </section>
    </div>
  );
}
