import { OMNI, OMNI_DEFAULT_BRANDING } from "@/lib/domain/brand";

/**
 * Product identity. The instance belongs to the company: its own name, colours and logo come from
 * company_branding (Settings → Appearance & Branding). These are only the framework defaults used
 * before a company sets its own branding; the operating method's tagline is kept.
 */
export const brand = {
  name: "Operating System",
  product: "Operating System",
  tagline: "Begin with the buyer. Focus on less. Execute every week.",
  palette: OMNI,
  defaults: OMNI_DEFAULT_BRANDING,
};

/** Shows demonstration sign-in shortcuts and banners when the instance runs on simulated data. */
export const isDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
