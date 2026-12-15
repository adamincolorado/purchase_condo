import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import "./globals.css";

const ui = IBM_Plex_Sans({
  variable: "--font-ui",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const figures = IBM_Plex_Mono({
  variable: "--font-figures",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Condo Scout",
  description:
    "Find condos and apartments for sale near a ZIP code, remove unsafe areas, highway frontage and rail lines, then review a deal analysis of every property left.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f5f0e4",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${ui.variable} ${figures.variable} h-full`}>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
