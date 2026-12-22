import { Navigate, createFileRoute } from '@tanstack/react-router'
import { PhoneMore } from '#/components/phone/phone-more'
import { useIsMobile } from '#/hooks/use-mobile'

/** The phone's 更多 tab (ADR-234); on a wider screen the sidebar has it all. */
export const Route = createFileRoute('/_app/more')({
  staticData: { crumb: '更多', phone: true },
  component: MorePage,
})

function MorePage() {
  return useIsMobile() ? <PhoneMore /> : <Navigate to="/" replace />
}
