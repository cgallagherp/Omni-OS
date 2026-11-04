import type { Metadata } from "next";
import { Toaster } from "sonner";
import "./globals.css";

export const metadata: Metadata = { title: "Operating System", description: "The company's autonomous operating system" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-GB">
      <body className="min-h-dvh font-sans bg-background text-foreground">
        {children}
        <Toaster position="bottom-right" toastOptions={{ className: "!font-sans !text-sm" }} />
      </body>
    </html>
  );
}
