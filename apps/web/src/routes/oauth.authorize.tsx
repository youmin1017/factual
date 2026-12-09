import { useQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { BadgeCheckIcon, CircleAlertIcon, ShieldCheckIcon } from 'lucide-react'
import { useState } from 'react'
import { Logo } from '#/components/logo'
import { ThemeToggle } from '#/components/theme'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Label } from '#/components/ui/label'
import { Wordmark } from '#/components/wordmark'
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
    <main className="relative flex min-h-dvh flex-col md:flex-row">
      <div className="ledger-paper flex flex-col justify-center px-10 pt-16 pb-8 [--ledger-margin:1.5rem] sm:px-20 sm:[--ledger-margin:4rem] md:flex-1 md:py-16">
        <h1 className="flex items-center gap-4 text-5xl leading-[4rem] sm:text-6xl">
          <Logo className="size-12 sm:size-14" />
          <Wordmark />
        </h1>
        <p className="leading-8 text-muted-foreground">
          多人記帳與分帳：預算、信用卡、存錢目標和朋友間的帳。
        </p>
      </div>

      <div className="flex shrink-0 items-center border-t border-rule bg-card px-10 py-12 sm:px-20 md:w-[28rem] md:border-t-0 md:border-l md:px-12">
        <div className="mx-auto w-full max-w-sm">
          <h2 className="flex items-center gap-2 text-xl font-semibold">
            <ShieldCheckIcon className="size-5 text-kraft" />
            允許連線
          </h2>
          {check.isPending || info?.redirect ? (
            <p className="mt-4 text-sm text-muted-foreground">讀取中…</p>
          ) : check.isError ? (
            <Alert variant="destructive" role="alert" className="mt-4">
              <CircleAlertIcon />
              <AlertTitle>{apiErrorMessage(check.error)}</AlertTitle>
              {documentReason(check.error) && (
                <AlertDescription>
                  {documentReason(check.error)}
                </AlertDescription>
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
                  <span className="font-mono font-medium">
                    {info.redirectHost}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    只有在你剛從 Claude 按下連線時才允許；不認得這個網址就拒絕。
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
                    也允許記帳
                    <span className="block text-xs font-normal text-muted-foreground">
                      新增、修改、刪除交易，分配預算，記分帳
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
                  之後可以在「設定 →
                  使用者」自己那一列的「存取權杖」裡改成只能讀取或撤銷。
                </p>
              </>
            )
          )}
        </div>
      </div>

      <div className="absolute top-3 right-3">
        <ThemeToggle />
      </div>
    </main>
  )
}
