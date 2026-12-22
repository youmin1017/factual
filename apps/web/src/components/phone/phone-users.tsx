import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  KeyRoundIcon,
  LinkIcon,
  MailPlusIcon,
  UserPlusIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { BrandIcon } from '#/components/brand-icon'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { usePhoneFrame } from '#/components/phone/context'
import {
  FieldButton,
  FieldGroup,
  FieldInput,
  FieldSwitch,
  FormError,
} from '#/components/phone/fields'
import { LinkSheet } from '#/components/phone/link-sheet'
import {
  LoadingRows,
  PageError,
  PhonePage,
  RowButton,
} from '#/components/phone/page'
import { OFFLINE } from '#/components/phone/saving'
import { ConfirmSheet, TextSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { loadUsers } from '#/components/users/users-data'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { can, meQueryOptions, oidcLinkUrl } from '#/lib/auth'
import {
  isLink,
  linkUrl,
  loginText,
  newEmailRow,
  newJoinRow,
  newResetRow,
  noPasswords,
  passwordLabels,
  passwordProblem,
  roleLabels,
  toBatch,
  unlinkProblem,
  userPatch,
  userProblemMessages,
  userRows,
  validateUserRow,
  whenText,
} from '#/lib/users'
import type { Message, UsersData } from '#/components/users/user-grid'
import type {
  AccountLine,
  InstanceSettings,
  PasswordField,
  UserRow,
} from '#/lib/users'

/** A link just made or opened again, to give away. */
interface Given {
  title: string
  description: string
  url: string
  row: UserRow
}

/**
 * The user's own account, and for who manages them the others, the links to
 * join and the emails let in (ADR-131..136, ADR-234), over the users page's
 * lines and requests. Each change is saved at once.
 */
export function PhoneUsers({ notice }: { notice: Message | null }) {
  const { user } = usePhoneFrame()
  const queryClient = useQueryClient()
  const data = useQuery({
    queryKey: ['users-page', user.id],
    queryFn: () => loadUsers(user),
  })
  const [open, setOpen] = useState<string | null>(null)
  const [asking, setAsking] = useState<'invite' | 'email' | null>(null)
  const [given, setGiven] = useState<Given | null>(null)
  const [busy, setBusy] = useState(false)
  const manage = can(user, 'manage_users')
  const invite = can(user, 'invite')

  useEffect(() => {
    if (notice) say(notice.text, notice.tone === 'error' ? 'error' : 'info')
  }, [notice])

  const rows = data.data
    ? userRows(data.data.users, data.data.links, data.data.emails)
    : []
  const others = rows.filter((r) => r.kind === 'user' && r.id !== user.id)
  const links = rows.filter(isLink)
  const emails = rows.filter((r) => r.kind === 'email')
  const shown = others.find((r) => r.id === open)

  /** Runs one request, then loads the page again; what went wrong, or null. */
  async function change(
    send: () => Promise<string | null>,
  ): Promise<string | null> {
    setBusy(true)
    try {
      const error = await send()
      if (error) return error
      // A new name shows elsewhere too.
      await queryClient.invalidateQueries({ queryKey: meQueryOptions.queryKey })
      await queryClient.invalidateQueries({
        queryKey: ['users-page', user.id],
      })
      return null
    } catch {
      return OFFLINE
    } finally {
      setBusy(false)
    }
  }

  /** Saves lines through the users page's batch; the tokens made, by id. */
  async function save(
    next: Array<UserRow>,
    settings: InstanceSettings | null = null,
  ): Promise<{ error: string } | { links: Map<string, string> }> {
    for (const r of next) {
      const why = validateUserRow(r, next)
      if (why) return { error: why.message }
    }
    const made = new Map<string, string>()
    const error = await change(async () => {
      const result = await api.POST('/users/batch', {
        body: toBatch(next, settings),
      })
      if (
        result.response.status === 422 &&
        result.error &&
        'errors' in result.error
      ) {
        const code = result.error.errors.at(0)?.code ?? ''
        return userProblemMessages[code] ?? errorCodeMessage(code)
      }
      if (!result.data) return apiErrorMessage(result.error)
      for (const l of result.data.created) made.set(l.id, l.token)
      return null
    })
    return error ? { error } : { links: made }
  }

  /** A change to one line, said below. */
  async function put(next: Array<UserRow>, done: string) {
    const result = await save(next)
    if ('error' in result) say(result.error, 'error')
    else say(done)
    return !('error' in result)
  }

  function give(row: UserRow, token: string) {
    const name = rows.find((r) => r.id === row.userId)?.username
    setGiven({
      row,
      url: linkUrl(window.location.origin, row, token),
      title: row.kind === 'reset' ? '重設密碼的連結' : '邀請連結',
      description:
        row.kind === 'reset'
          ? `傳給 ${name ?? '對方'}，打開後設定新密碼。用過一次或 7 天後失效。`
          : '傳給要加入的人，打開後註冊。用過一次或 7 天後失效。',
    })
  }

  /** Makes a link and shows it at once. */
  async function make(row: UserRow): Promise<string | undefined> {
    const result = await save([...rows, row])
    if ('error' in result) return result.error
    const token = result.links.get(row.id)
    if (token) give(row, token)
  }

  /** The token of a saved link, which the server may no longer be able to show. */
  const tokenOf = (row: UserRow) =>
    data.data?.links.find((l) => l.id === row.id)?.token ?? null

  return (
    <PhonePage
      title={manage ? '帳號和使用者' : '我的帳號'}
      back={{ to: '/more' }}
      hint={
        manage
          ? '只有拿到邀請連結，或 email 先核准的人能註冊。停用的人會被登出，也不能再登入。'
          : undefined
      }
    >
      {data.isError ? (
        <PageError error={data.error} />
      ) : !data.data ? (
        <LoadingRows />
      ) : (
        <>
          <Own data={data.data} rows={rows} busy={busy} change={change} />
          {others.length > 0 && (
            <FieldGroup title="其他使用者">
              {others.map((r) => (
                <RowButton
                  key={r.id}
                  label={r.displayName || r.username}
                  detail={`@${r.username}，${lastLogin(r)}`}
                  value={r.active ? roleLabels[r.role] : '已停用'}
                  chevron={manage}
                  disabled={!manage}
                  onClick={() => setOpen(r.id)}
                />
              ))}
            </FieldGroup>
          )}
          {invite && (
            <FieldGroup title="邀請">
              {links.map((r) => (
                <RowButton
                  key={r.id}
                  icon={<LinkIcon />}
                  label={
                    r.kind === 'reset'
                      ? `重設 ${rows.find((u) => u.id === r.userId)?.username ?? ''} 的密碼`
                      : r.note || '邀請連結'
                  }
                  detail={whenText(r, true)}
                  onClick={() => {
                    const token = tokenOf(r)
                    if (token) give(r, token)
                    else
                      setGiven({
                        row: r,
                        url: '',
                        title: '這條連結不能再顯示',
                        description:
                          '伺服器沒有設定 FACTUAL_ENCRYPTION_KEY，連結只有建立時看得到。可以作廢，再建一條。',
                      })
                  }}
                />
              ))}
              {emails.map((r) => (
                <RowButton
                  key={r.id}
                  icon={<MailPlusIcon />}
                  label={r.username}
                  detail={[r.note, whenText(r, true)]
                    .filter(Boolean)
                    .join('，')}
                  onClick={() =>
                    setGiven({
                      row: r,
                      url: '',
                      title: r.username,
                      description:
                        '用這個 email 的第三方帳號登入，就會直接註冊。',
                    })
                  }
                />
              ))}
              <RowButton
                icon={<UserPlusIcon />}
                label="產生邀請連結"
                disabled={busy}
                onClick={() => setAsking('invite')}
              />
              {manage && (
                <>
                  <RowButton
                    icon={<MailPlusIcon />}
                    label="先核准一個 email"
                    disabled={busy}
                    onClick={() => setAsking('email')}
                  />
                  <FieldSwitch
                    label="一般使用者也能邀請"
                    checked={data.data.settings.membersCanInvite}
                    disabled={busy}
                    onChange={(membersCanInvite) =>
                      void save([], { membersCanInvite }).then((r) =>
                        say(
                          'error' in r ? r.error : '已儲存',
                          'error' in r ? 'error' : 'info',
                        ),
                      )
                    }
                  />
                </>
              )}
            </FieldGroup>
          )}
        </>
      )}

      <BottomSheet
        open={shown !== undefined}
        onOpenChange={(o) => {
          if (!o) setOpen(null)
        }}
        title={shown?.displayName || shown?.username || ''}
        description={
          shown && `@${shown.username}，登入方式：${loginText(shown)}`
        }
      >
        {shown && (
          <FieldGroup>
            <FieldSwitch
              label="可以登入"
              detail="關掉後他會馬上被登出。"
              checked={shown.active}
              disabled={busy}
              onChange={(active) =>
                void put(
                  rows.map((r) => (r.id === shown.id ? { ...r, active } : r)),
                  active ? '已啟用' : '已停用',
                )
              }
            />
            <FieldSwitch
              label="管理員"
              detail="可以管理使用者、假日和第三方登入。"
              checked={shown.role === 'admin'}
              disabled={busy}
              onChange={(on) =>
                void put(
                  rows.map((r) =>
                    r.id === shown.id
                      ? { ...r, role: on ? 'admin' : 'member' }
                      : r,
                  ),
                  on ? '改成管理員' : '改成一般使用者',
                )
              }
            />
            <RowButton
              icon={<KeyRoundIcon />}
              label="產生重設密碼的連結"
              disabled={busy}
              onClick={() =>
                void make(newResetRow(crypto.randomUUID(), shown.id)).then(
                  (error) => {
                    if (error) say(error, 'error')
                    else setOpen(null)
                  },
                )
              }
            />
          </FieldGroup>
        )}
      </BottomSheet>
      <TextSheet
        open={asking === 'invite'}
        onOpenChange={(o) => setAsking(o ? 'invite' : null)}
        title="給誰的邀請"
        description="只是給自己看的備註，可以不填。"
        initial=""
        placeholder="例如 弟弟"
        maxLength={255}
        doneLabel="產生連結"
        busy={busy}
        onDone={(note) => make(newJoinRow(crypto.randomUUID(), note))}
      />
      <TextSheet
        open={asking === 'email'}
        onOpenChange={(o) => setAsking(o ? 'email' : null)}
        title="核准的 email"
        description="對方用這個 email 的第三方帳號登入，就會直接註冊。"
        initial=""
        type="email"
        placeholder="hua@example.com"
        doneLabel="核准"
        busy={busy}
        onDone={async (text) => {
          const row = userPatch(newEmailRow(crypto.randomUUID()), 'name', text)
          if (typeof row === 'string') return row
          const result = await save([...rows, row])
          if ('error' in result) return result.error
          say(`已核准 ${row.username}`)
        }}
      />
      <LinkSheet
        open={given !== null && given.url !== ''}
        onOpenChange={(o) => {
          if (!o) setGiven(null)
        }}
        title={given?.title ?? ''}
        description={given?.description}
        url={given?.url ?? ''}
      >
        <TakeBack
          label="作廢這條連結"
          busy={busy}
          onClick={() => void takeBack()}
        />
      </LinkSheet>
      <BottomSheet
        open={given !== null && given.url === ''}
        onOpenChange={(o) => {
          if (!o) setGiven(null)
        }}
        title={given?.title}
        description={given?.description}
      >
        <div className="px-4 pb-4">
          <TakeBack
            label={given?.row.kind === 'email' ? '取消核准' : '作廢這條連結'}
            busy={busy}
            onClick={() => void takeBack()}
          />
        </div>
      </BottomSheet>
    </PhonePage>
  )

  async function takeBack() {
    if (!given) return
    const { row } = given
    const ok = await put(
      rows.map((r) => (r.id === row.id ? { ...r, deleted: true } : r)),
      row.kind === 'email' ? '已取消核准' : '連結已作廢',
    )
    if (ok) setGiven(null)
  }
}

/** When a user last logged in, in words. */
function lastLogin(row: UserRow): string {
  const text = whenText(row, true)
  return /^\d/.test(text) ? `上次登入 ${text}` : text
}

function TakeBack({
  label,
  busy,
  onClick,
}: {
  label: string
  busy: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      className="h-11 w-full text-destructive"
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}

// ---------- the user's own account

function Own({
  data,
  rows,
  busy,
  change,
}: {
  data: UsersData
  rows: Array<UserRow>
  busy: boolean
  change: (send: () => Promise<string | null>) => Promise<string | null>
}) {
  const { user } = usePhoneFrame()
  const [asking, setAsking] = useState<
    'username' | 'displayName' | 'password' | null
  >(null)
  const [unlinking, setUnlinking] = useState<AccountLine | null>(null)
  const me = rows.find((r) => r.id === user.id)
  if (!me) return null

  /** A name typed: checked as the page's cell, then saved to the profile. */
  async function rename(column: 'name' | 'detail', text: string) {
    if (!me) return
    const next = userPatch(me, column, text)
    if (typeof next === 'string') return next
    const error = await change(async () => {
      const result = await api.PATCH('/me', {
        body: { username: next.username, displayName: next.displayName },
      })
      return result.error ? apiErrorMessage(result.error) : null
    })
    if (error) return error
    say(column === 'name' ? '帳號已儲存，下次用它登入' : '名稱已儲存')
  }

  function askUnlink(account: AccountLine) {
    if (!account.identity) return
    const why = unlinkProblem(
      data.accounts,
      new Set([account.identity.id]),
      data.hasPassword,
      false,
    )
    if (why) return say(why, 'error')
    setUnlinking(account)
  }

  return (
    <>
      <FieldGroup>
        <FieldButton
          label="顯示名稱"
          value={me.displayName}
          disabled={busy}
          onClick={() => setAsking('displayName')}
        />
        <FieldButton
          label="登入帳號"
          value={me.username}
          disabled={busy}
          onClick={() => setAsking('username')}
        />
        <FieldButton
          label="密碼"
          value={data.hasPassword ? '變更' : ''}
          placeholder="設定密碼"
          disabled={busy}
          onClick={() => setAsking('password')}
        />
      </FieldGroup>
      {data.accounts.length > 0 && (
        <FieldGroup title="用第三方帳號登入">
          {data.accounts.map((a) => (
            <RowButton
              key={a.code}
              icon={<BrandIcon slug={a.icon} />}
              label={a.name}
              detail={a.identity ? a.identity.email || '已連結' : undefined}
              value={a.identity ? '解除' : '連結'}
              disabled={busy}
              onClick={() => {
                if (a.identity) askUnlink(a)
                else window.location.assign(oidcLinkUrl(a.code))
              }}
            />
          ))}
        </FieldGroup>
      )}
      <TextSheet
        open={asking === 'displayName'}
        onOpenChange={(o) => setAsking(o ? 'displayName' : null)}
        title="顯示名稱"
        description="朋友和群組裡看到的名字。"
        initial={me.displayName}
        maxLength={64}
        doneLabel="儲存"
        busy={busy}
        onDone={(text) => rename('detail', text)}
      />
      <TextSheet
        open={asking === 'username'}
        onOpenChange={(o) => setAsking(o ? 'username' : null)}
        title="登入帳號"
        description="登入用，朋友也用它邀請你。"
        initial={me.username}
        maxLength={64}
        doneLabel="儲存"
        busy={busy}
        onDone={(text) => rename('name', text)}
      />
      <BottomSheet
        open={asking === 'password'}
        onOpenChange={(o) => setAsking(o ? 'password' : null)}
        title={data.hasPassword ? '變更密碼' : '設定密碼'}
        description="儲存後，其他裝置會被登出。"
        focus
      >
        {asking === 'password' && (
          <PasswordForm
            hasPassword={data.hasPassword}
            busy={busy}
            change={change}
            onClose={() => setAsking(null)}
          />
        )}
      </BottomSheet>
      <ConfirmSheet
        open={unlinking !== null}
        onOpenChange={(o) => {
          if (!o) setUnlinking(null)
        }}
        title={`解除 ${unlinking?.name ?? ''}？`}
        confirmLabel="解除"
        busy={busy}
        onConfirm={() => {
          const id = unlinking?.identity?.id
          if (!id) return
          void change(async () => {
            const { error } = await api.DELETE('/me/identities/{id}', {
              params: { path: { id } },
            })
            return error ? apiErrorMessage(error) : null
          }).then((error) => {
            say(error ?? '已解除連結', error ? 'error' : 'info')
            if (!error) setUnlinking(null)
          })
        }}
      >
        之後不能再用它登入，要用的話可以重新連結。
      </ConfirmSheet>
    </>
  )
}

function PasswordForm({
  hasPassword,
  busy,
  change,
  onClose,
}: {
  hasPassword: boolean
  busy: boolean
  change: (send: () => Promise<string | null>) => Promise<string | null>
  onClose: () => void
}) {
  const [typed, setTyped] = useState(noPasswords)
  const [problem, setProblem] = useState<{
    field: PasswordField | null
    message: string
  } | null>(null)
  const fields: Array<PasswordField> = hasPassword
    ? ['current', 'next', 'again']
    : ['next', 'again']

  async function save() {
    const why = passwordProblem(typed, hasPassword)
    if (why) return setProblem(why)
    if (!typed.next)
      return setProblem({ field: 'next', message: '請輸入新密碼' })
    const error = await change(async () => {
      const result = await api.PUT('/me/password', {
        body: { currentPassword: typed.current, newPassword: typed.next },
      })
      return result.error ? apiErrorMessage(result.error) : null
    })
    if (error) return setProblem({ field: null, message: error })
    onClose()
    say('密碼已儲存，其他裝置已登出')
  }

  return (
    <form
      className="pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <FieldGroup>
        {fields.map((f) => (
          <FieldInput
            key={f}
            label={passwordLabels[f]}
            type="password"
            autoComplete={f === 'current' ? 'current-password' : 'new-password'}
            flagged={problem?.field === f}
            value={typed[f]}
            onChange={(e) => {
              setTyped({ ...typed, [f]: e.target.value })
              setProblem(null)
            }}
          />
        ))}
      </FieldGroup>
      <FormError>{problem?.message}</FormError>
      <div className="px-4 pt-2">
        <Button type="submit" className="h-12 w-full text-base" disabled={busy}>
          {busy ? '儲存中…' : '儲存'}
        </Button>
      </div>
    </form>
  )
}
