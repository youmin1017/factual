import { useQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { BadgeCheckIcon, CircleAlertIcon, ShieldCheckIcon } from 'lucide-react'
import { useState } from 'react'
import { AuthShell } from '#/components/auth-shell'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Label } from '#/components/ui/label'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { meQueryOptions } from '#/lib/auth'
import type { Schemas } from '#/lib/api'

// The OAuth consent page (ADR-186): an MCP client such as claude.ai sends
// the browser here to be allowed to use the caller's budgets through the
// connector at /api/mcp. Behind the login (back here afterwards); the
// request is checked by the API, which says who asks and where the browser
// returns, and the answer (allow, with writing or not, or refuse) sends the
// browser back to the client with a code or an error.

export const Route = createFileRoute('/oauth/authorize')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQueryOptions)
    if (!me)
      throw redirect({
        to: '/login',
        // The query as it came (the router would read values like 123 as numbers).
        search: { redirect: window.location.pathname + window.location.search },
      })
  },
  component: ConsentPage,
})

/** The authorization request in the page's query, as the API takes it. */
function requestOf(query: string): Schemas['OAuthRequest'] {
  const q = new URLSearchParams(query)
  const opt = (k: string) => q.get(k) ?? undefined
  return {
    clientId: q.get('client_id') ?? '',
    redirectUri: q.get('redirect_uri') ?? '',
    responseType: opt('response_type'),
    codeChallenge: opt('code_challenge'),
    codeChallengeMethod: opt('code_challenge_method'),
    state: opt('state'),
    scope: opt('scope'),
    resource: opt('resource'),
  }
}

/** Why a client's metadata document was refused (ADR-187), as the API said it. */
function documentReason(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown } | null
  return e?.code === 'oauth_client_document' && typeof e.message === 'string'
    ? e.message
    : ''
}

function ConsentPage() {
  const [request] = useState(() => requestOf(window.location.search))
  const me = useQuery(meQueryOptions).data
  const [write, setWrite] = useState<boolean | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const check = useQuery({
    queryKey: ['oauth-check', request],
    queryFn: async () => {
      const { data, error: refused } = await api.POST(
        '/oauth/authorize/check',
        { body: request },
      )
      if (refused) throw refused
      // A faulty request goes back to the client with its error at once.
      if (data.redirect) window.location.replace(data.redirect)
      return data
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  const allowWrite = write ?? check.data?.write ?? true

  async function answer(allow: boolean) {
    setSending(true)
    setError('')
    const { data, error: refused } = await api.POST('/oauth/authorize', {
      body: { request, allow, write: allow && allowWrite },
    })
    if (refused) {
      setSending(false)
      return setError(apiErrorMessage(refused))
    }
    window.location.assign(data.redirect)
  }

  const info = check.data
  return (
    <AuthShell>
      <h2 className="flex items-center gap-2 text-xl font-semibold">
        <ShieldCheckIcon className="size-5 text-kraft-ink" />
        允許連線
      </h2>
      {check.isPending || info?.redirect ? (
        <p className="mt-4 text-sm text-muted-foreground">讀取中…</p>
      ) : check.isError ? (
        <Alert variant="destructive" role="alert" className="mt-4">
          <CircleAlertIcon />
          <AlertTitle>{apiErrorMessage(check.error)}</AlertTitle>
          {documentReason(check.error) && (
            <AlertDescription>{documentReason(check.error)}</AlertDescription>
          )}
        </Alert>
      ) : (
        info && (
          <>
            <p className="mt-3 text-sm leading-6">
              <span className="font-medium">
                {info.clientName || '一個應用程式'}
              </span>{' '}
              想用你的帳號{' '}
              <span className="font-medium">
                {me?.displayName}
                {me?.username && me.username !== me.displayName
                  ? `（@${me.username}）`
                  : ''}
              </span>{' '}
              讀取你的帳本：預算、帳戶、交易、排程、目標和分帳。
            </p>
            {info.verifiedBy && (
              <p className="mt-3 flex items-center gap-1.5 text-sm text-positive">
                <BadgeCheckIcon className="size-4" />
                已由{' '}
                <span className="font-mono font-medium">
                  {info.verifiedBy}
                </span>{' '}
                確認身分
              </p>
            )}
            <p className="mt-3 rounded-md border border-rule bg-background px-3 py-2 text-sm">
              允許後會回到{' '}
              <span className="font-mono font-medium">{info.redirectHost}</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                允許後，它會透過 MCP
                以你的身分使用帳本，看得到的和你在網頁上一樣；不認得這個網址就拒絕。
              </span>
            </p>
            <div className="mt-4 flex items-start gap-2">
              <Checkbox
                id="oauth-write"
                checked={allowWrite}
                onCheckedChange={(v) => setWrite(v === true)}
                className="mt-0.5"
              />
              <Label htmlFor="oauth-write" className="block leading-5">
                允許記帳
                <span className="block text-xs font-normal text-muted-foreground">
                  新增、修改、刪除交易，分配預算，管理排程，記分帳
                </span>
              </Label>
            </div>
            {error && (
              <Alert variant="destructive" role="alert" className="mt-4">
                <CircleAlertIcon />
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            )}
            <div className="mt-6 flex gap-2">
              <Button
                className="flex-1"
                disabled={sending}
                onClick={() => void answer(true)}
              >
                允許
              </Button>
              <Button
                variant="outline"
                className="flex-1"
                disabled={sending}
                onClick={() => void answer(false)}
              >
                拒絕
              </Button>
            </div>
            <p className="mt-4 text-xs leading-5 text-muted-foreground">
              之後可以在「設定 → MCP」改成只能讀取或撤銷。
            </p>
          </>
        )
      )}
    </AuthShell>
  )
}
