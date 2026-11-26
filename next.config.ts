import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cache Components with Partial Prefetching, as the Next.js docs recommend for new apps
  // (docs/01-app/01-getting-started/08-caching.md) and as the app this was found in runs.
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
