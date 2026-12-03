import path from 'node:path'
import type { NextConfig } from 'next'

// The service site (ChatGPT Business Hub setup, US market) lives in its own folder of the
// Hontrio repo and deploys as its own Vercel project. The root stays this folder, so
// Turbopack does not watch the whole platform next to it.
const nextConfig: NextConfig = {
  poweredByHeader: false,
  turbopack: { root: path.join(__dirname) },
}

export default nextConfig
