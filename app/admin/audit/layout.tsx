import { pageTitle } from '@/components/app/page-title'

export const generateMetadata = pageTitle('admin.nav_audit')

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
