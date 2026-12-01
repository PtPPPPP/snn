import type { Metadata } from "next";
import aiConfigScript from "../public/ai-config.js?raw";
import "./fonts.css";
import "./globals.css";
import fastFonts from "../lib/design/fast-fonts.json";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE } from "../lib/site";

// 部署时通过 NEXT_PUBLIC_SITE_URL 注入正式域名，用于解析 OG 图的绝对地址。
// 规范化去除尾部斜杠，避免与以 / 开头的资源路径拼接产生 //。
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || (process.env.NODE_ENV === "development" ? "http://127.0.0.1:5173" : "https://snnai.cn")).replace(/\/+$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  icons: {
    icon: "/assets/favicon.svg",
    shortcut: "/assets/favicon.svg",
  },
  openGraph: {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    siteName: SITE_NAME,
    locale: "zh_CN",
    type: "website",
    images: [
      {
        url: "/assets/og.png",
        width: 1200,
        height: 630,
        alt: SITE_NAME,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ["/assets/og.png"],
  },
};

import { Nav } from './_sections/UnifiedNav';
import { DocumentNavigationStatus } from './_sections/IntentLink';

// Browsers may warm a public document on hover or touch. Prefetch downloads
// only HTML, so it cannot start a simulation or initialize an AI session.
const navigationRules = JSON.stringify({
  prefetch: [{ where: { selector_matches: 'a[data-snn-document]' }, eagerness: 'moderate' }],
});

// Close the mobile navigation dropdown immediately before JS hydration so
// anchor jumps (e.g. /#projects) never leave the drawer covering the heading.
const preHydrationNavScript = `(function(){function closeNav(){var d=document.querySelector('header[data-site-shell] details[open]');if(d)d.open=false;return d;}document.addEventListener('click',function(e){var t=e.target;if(t&&t.closest&&t.closest('#site-navigation a[href],header[data-site-shell] a[href]'))closeNav();});document.addEventListener('pointerdown',function(e){var s=document.querySelector('header[data-site-shell]');var d=s&&s.querySelector('details[open]');if(d&&e.target instanceof Node&&!s.contains(e.target))d.open=false;});document.addEventListener('keydown',function(e){if(e.key==='Escape'){var d=closeNav();var sum=d&&d.querySelector('summary');if(sum)sum.focus();}});window.addEventListener('hashchange',closeNav);window.addEventListener('pageshow',closeNav);})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <head>
        <script dangerouslySetInnerHTML={{ __html: `try{var t=localStorage.getItem('snn-theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t;}catch(e){}` }} />
        <script dangerouslySetInnerHTML={{ __html: preHydrationNavScript }} />
        <noscript><link rel="stylesheet" href={fastFonts.fallback} /></noscript>
        <script type="speculationrules" dangerouslySetInnerHTML={{ __html: navigationRules }} />
      </head>
      <body>
        <Nav />
        <DocumentNavigationStatus />
        {children}
        {/* The public config stays the single source of truth. Inlining it
            removes a blocking round trip while preserving execution order. */}
        <script dangerouslySetInnerHTML={{ __html: aiConfigScript.replace(/<\/script/gi, "<\\/script") }} />
      </body>
    </html>
  );
}
