import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { CircleAlertIcon } from 'lucide-react'
import { AuthShell } from '#/components/auth-shell'
import { Alert, AlertTitle } from '#/components/ui/alert'
import { $api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { meQueryOptions } from '#/lib/auth'
import type { Schemas } from '#/lib/api'
import type { CurrentUser } from '#/lib/auth'

// The pages a one-time link opens (ADR-132): /join/<token> and
// /reset/<token>, laid out as the login page is, ledger paper beside the
// form.

/** The link behind a token, or why it cannot be used. */
export function useLink(token: string) {
  return $api.useQuery(
    'get',
    '/auth/links/{token}',
    { params: { path: { token } } },
    { retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
  )
}

/** After a link logged someone in: forget the last user's data and go home. */
export function useEnterApp() {
  const router = useRouter()
  const queryClient = useQueryClient()
  return (user: CurrentUser) => {
    queryClient.clear()
    queryClient.setQueryData(meQueryOptions.queryKey, user)
    router.history.push('/')
  }
}

export function LinkPage({
  title,
  intro,
  link,
  error,
  children,
}: {
  title: string
  intro: React.ReactNode
  link: ReturnType<typeof useLink>
  error: string
  children: (link: Schemas['LinkInfo']) => React.ReactNode
}) {
  // Someone logged in who follows a link becomes the user it makes.
  const me = useQuery(meQueryOptions).data
  return (
    <AuthShell blink>
      <h2 className="text-xl font-semibold">{title}</h2>
      {link.isPending ? (
        <p className="mt-4 text-sm text-muted-foreground">讀取連結中…</p>
      ) : link.isError ? (
        <Alert variant="destructive" role="alert" className="mt-4">
          <CircleAlertIcon />
          <AlertTitle>{apiErrorMessage(link.error)}</AlertTitle>
        </Alert>
      ) : (
        <>
          <div className="mt-1 text-sm text-muted-foreground">{intro}</div>
          {me && (
            <p className="mt-2 text-sm text-muted-foreground">
              你現在以 {me.displayName} 登入；完成後會換成這個帳號。
            </p>
          )}
          {error && (
            <Alert variant="destructive" role="alert" className="mt-4">
              <CircleAlertIcon />
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          )}
          {children(link.data)}
        </>
      )}
    </AuthShell>
  )
}

/** When the link expires, as people say it. */
export function expiresText(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
