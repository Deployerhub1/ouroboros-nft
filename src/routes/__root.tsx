import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { AuthProvider } from "@/lib/auth/provider";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Ouroboros" },
      {
        name: "description",
        content:
          "10,000 seals on Robinhood Chain. You don't pick a picture. You find the seal, then you mint it.",
      },
      { name: "theme-color", content: "#12100c" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "Ouroboros" },
      { property: "og:title", content: "Ouroboros" },
      {
        property: "og:description",
        content:
          "10,000 seals on Robinhood Chain. You don't pick a picture. You find the seal, then you mint it.",
      },
      { property: "og:url", content: "https://ouroborosnft.xyz/" },
      { property: "og:image", content: "https://ouroborosnft.xyz/og.png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Ouroboros — 10,000 seals on Robinhood Chain" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "Ouroboros" },
      {
        name: "twitter:description",
        content:
          "10,000 seals on Robinhood Chain. You don't pick a picture. You find the seal, then you mint it.",
      },
      { name: "twitter:image", content: "https://ouroborosnft.xyz/og.png" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: () => (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-bg font-sans text-bone antialiased">
        <AuthProvider>
          <Outlet />
        </AuthProvider>
        <Scripts />
      </body>
    </html>
  ),
});
