import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { BrandIcon } from '#/components/brand-icon'
import {
  LinkPage,
  expiresText,
  useEnterApp,
  useLink,
} from '#/components/link-page'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { $api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { oidcJoinUrl } from '#/lib/auth'

interface JoinSearch {
  /** Error code from registering with a sign-in identity. */
  error?: string
}

export const Route = createFileRoute('/join/$token')({
  validateSearch: (search: Record<string, unknown>): JoinSearch => ({
    error: typeof search.error === 'string' ? search.error : undefined,
  }),
  component: JoinPage,
})

// Registering through a join or claim link (ADR-132): a username, the name
// others see, and a password; the new user is logged in and goes on to make
// their first budget. A claim link registers as a placeholder friend
// (ADR-016): the shared expenses recorded with that name come along, and the
// first budget opens their friend and group accounts from them (ADR-105).
// Instead of a password, a sign-in identity can be linked on the spot: the
// browser leaves for the provider with the names typed and comes back
// logged in (or here with ?error=).
function JoinPage() {
  const { token } = Route.useParams()
  const search = Route.useSearch()
  const link = useLink(token)
  const enter = useEnterApp()
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState(
    search.error ? errorCodeMessage(search.error) : '',
  )
  const providers = $api.useQuery(
    'get',
    '/auth/oidc/providers',
    {},
    { retry: false },
  )

  const join = $api.useMutation('post', '/auth/join', {
    onSuccess: enter,
    onError: (e) => setError(apiErrorMessage(e)),
  })

  /** The display name when none is typed: the claimed name, or the username. */
  const fallbackName = link.data?.displayName || username.trim()

  /** Registering with a provider: the names first, then off to it. */
  function joinWith(code: string) {
    setError('')
    const name = username.trim()
    if (!name) return setError('先填帳號，再選要連結的第三方帳號')
    if (/\s/.test(name)) return setError('帳號不能有空白')
    window.location.assign(
      oidcJoinUrl(code, token, name, displayName.trim() || fallbackName),
    )
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (password.length < 8) return setError('密碼至少 8 個字元')
    if (password !== again) return setError('兩次輸入的密碼不一樣')
    join.mutate({
      body: {
        token,
        username: username.trim(),
        displayName: displayName.trim() || fallbackName,
        password,
      },
    })
  }

  return (
    <LinkPage
      title="加入 Factual"
      link={link}
      error={error}
      intro={
        link.data &&
        (link.data.purpose === 'claim' ? (
          <>
            {link.data.invitedBy}{' '}
            邀請你加入。用這個連結註冊，你就是對方分帳裡的「
            {link.data.displayName}
            」，你們之前記的分帳會跟著你。這個連結只能用一次，
            {expiresText(link.data.expiresAt)} 前有效。
          </>
        ) : (
          <>
            {link.data.invitedBy} 邀請你加入。這個連結只能用一次，
            {expiresText(link.data.expiresAt)} 前有效。
          </>
        ))
      }
    >
      {() => (
        <form className="mt-6 space-y-4" onSubmit={onSubmit}>
          <div className="space-y-2">
            <Label htmlFor="username">帳號</Label>
            <Input
              id="username"
              autoComplete="username"
              autoFocus
              required
              maxLength={64}
              className="font-mono"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              登入時輸入的名稱，不能有空白；朋友也用它找到你。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="display-name">顯示名稱</Label>
            <Input
              id="display-name"
              autoComplete="nickname"
              maxLength={64}
              placeholder={fallbackName || undefined}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              其他人在分帳裡看到的名字；不填就用
              {link.data?.displayName ? `「${link.data.displayName}」` : '帳號'}
              。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">密碼</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={256}
              className="font-mono"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="again">再輸入一次密碼</Label>
            <Input
              id="again"
              type="password"
              autoComplete="new-password"
              required
              maxLength={256}
              className="font-mono"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </div>
          <Button type="submit" className="w-full" disabled={join.isPending}>
            {join.isPending ? '建立中…' : '建立帳號'}
          </Button>
          {providers.data && providers.data.length > 0 && (
            <div className="space-y-3 border-t pt-6">
              <p className="text-sm text-muted-foreground">
                或不設密碼，填好帳號後連結第三方帳號，以後用它登入
              </p>
              {providers.data.map((p) => (
                <Button
                  key={p.code}
                  type="button"
                  variant="outline"
                  className="w-full justify-start"
                  onClick={() => joinWith(p.code)}
                >
                  <BrandIcon slug={p.icon} />用 {p.name} 註冊
                </Button>
              ))}
            </div>
          )}
        </form>
      )}
    </LinkPage>
  )
}
