import type { Metadata } from "next";
import Link from "next/link";
import { Layers3, LayoutGrid } from "lucide-react";
import "@fontsource-variable/dm-sans/wght.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "roister · Campaigns",
  description: "Lead list qualification workspace",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <a href="#content" className="skip">
          Skip to content
        </a>
        <aside className="rail">
          <Link href="/" className="brand">
            <Layers3 aria-hidden="true" />
            roister
          </Link>
          <nav aria-label="Workspace">
            <Link href="/" className="nav-item">
              <LayoutGrid size={17} /> Campaigns
            </Link>
          </nav>
        </aside>
        <main id="content" className="workspace">
          {children}
        </main>
      </body>
    </html>
  );
}
