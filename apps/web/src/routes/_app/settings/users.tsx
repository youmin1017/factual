import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { PageTitle } from '#/components/page-title'
import { PhoneUsers } from '#/components/phone/phone-users'
import { UserGrid } from '#/components/users/user-grid'
import { loadUsers } from '#/components/users/users-data'
import { useIsMobile } from '#/hooks/use-mobile'
import { $api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { can, meQueryOptions } from '#/lib/auth'
import { useKeymap, useStandardMode } from '#/lib/preferences'
import type { Message, UsersData } from '#/components/users/user-grid'

interface UsersSearch {
  /** The provider an identity was just linked with (the link flow's return). */
  linked?: string
  /** An error code from the link flow. */
  error?: string
}

export const Route = createFileRoute('/_app/settings/users')({
  staticData: { crumb: '使用者', section: '設定', wide: true, phone: true },
  validateSearch: (search: Record<string, unknown>): UsersSearch => ({
    linked: typeof search.linked === 'string' ? search.linked : undefined,
    error: typeof search.error === 'string' ? search.error : undefined,
  }),
  component: UsersPage,
})

/** Below 768px a page of its own (ADR-234). */
function UsersPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  // The link flow comes back here with ?linked=<code> or ?error=<code>.
  const [notice] = useState<Message | null>(() =>
    search.linked
      ? { text: '已連結第三方帳號', tone: 'info' }
      : search.error
        ? { text: errorCodeMessage(search.error), tone: 'error' }
        : null,
  )
  useEffect(() => {
    if (search.linked || search.error)
      void navigate({ search: {}, replace: true })
  }, [search.linked, search.error, navigate])
  return useIsMobile() ? (
    <PhoneUsers notice={notice} />
  ) : (
    <DesktopUsers notice={notice} />
  )
}

// The users and the caller's own account in one grid (ADR-131, ADR-132,
// ADR-136): roles, disabling, links to join or to reset a password, and the
// caller's username, display name, password and sign-in accounts.
function DesktopUsers({ notice }: { notice: Message | null }) {
  const { user } = Route.useRouteContext()
  const queryClient = useQueryClient()
  const keymap = useKeymap()
  const standard = useStandardMode()
  const manage = can(user, 'manage_users')
  const invite = can(user, 'invite')
  // The grid owns the lines once loaded; it reloads them after :w.
  const data = useQuery({
    queryKey: ['users-page', user.id],
    queryFn: () => loadUsers(user),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  async function reload(): Promise<UsersData> {
    // A new name or password shows elsewhere too (the sidebar, the status line).
    const me = await queryClient.fetchQuery({ ...meQueryOptions, staleTime: 0 })
    void queryClient.invalidateQueries({
      queryKey: $api.queryOptions('get', '/me/identities').queryKey,
    })
    return loadUsers(me ?? user)
  }

  if (data.isError) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(data.error)}
      </p>
    )
  }
  if (!data.data) {
    return <p className="text-sm text-muted-foreground">載入中…</p>
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="border-b pb-4">
        <PageTitle
          title={manage ? '使用者' : '我的帳號'}
          hint={
            standard ? (
              <>
                自己那一列可以直接改帳號（登入用）和顯示名稱；底下的「密碼」和「第三方帳號」點箭頭展開，改完就自動儲存。
                {manage &&
                  ' 只有收到邀請連結（工具列的「邀請新的使用者」）或預先核准 email（右鍵）的人能註冊；連結用過一次或 7 天後失效。忘記密碼的人：在他那一列按右鍵，產生重設密碼的連結。取消「啟用」的人會被登出、不能再登入。'}
              </>
            ) : (
              <>
                自己那一列可以直接改帳號（登入用）和顯示名稱；底下的「密碼」和「第三方帳號」按
                za 展開，改好按 :w 儲存。
                {manage &&
                  ' 只有收到邀請連結（o）或預先核准 email（:approve）的人能註冊；連結用過一次或 7 天後失效。忘記密碼的人：游標移到他那一列打 :reset。停用（x）的人會被登出、不能再登入。'}
              </>
            )
          }
        />
      </div>
      <UserGrid
        me={user.id}
        manage={manage}
        invite={invite}
        data={data.data}
        keymap={keymap}
        notice={notice}
        reload={reload}
      />
    </div>
  )
}
