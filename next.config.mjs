/** @type {import('next').NextConfig} */
const nextConfig = {
  // PGlite backs the dev-only fixture data source (lib/pace/pglite-dev.ts).
  serverExternalPackages: ['@electric-sql/pglite'],
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
