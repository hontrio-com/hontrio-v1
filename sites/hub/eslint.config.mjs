import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // Third-party code, kept as published (LICENSES.md in each folder)
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'components/backgrounds/**']),
])
