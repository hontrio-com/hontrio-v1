import { pageTitle } from '@/components/app/page-title'

export const generateMetadata = pageTitle('admin.nav_attention')

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
