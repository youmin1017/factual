import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { SplittingGrid } from '#/components/friends/splitting-grid'
import { InfoHint } from '#/components/page-title'
import { PhoneSplittingList } from '#/components/phone/phone-splitting'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import {
  friendRequestsQuery,
  friendsQuery,
  groupInvitesQuery,
  groupsQuery,
  homeBudget,
} from '#/lib/budget'
import { formatAmount } from '#/lib/money'
import { useKeymap } from '#/lib/preferences'

export const Route = createFileRoute('/_app/friends/')({
  staticData: { crumb: '分帳', wide: true },
  component: FriendsPage,
})

// Groups and friends to split with (ADR-104, ADR-115, ADR-116), as one grid
// saved with :w: friends added by name before they have an account, each
// with a friend account in the default budget whose balance is what they
// owe; groups of them with one group account each.
function FriendsPage() {
  const { budgets, user } = Route.useRouteContext()
  const queryClient = useQueryClient()
  const keymap = useKeymap()
  // The grid owns the lines once loaded; it reloads them after :w.
  const owned = { staleTime: Infinity, refetchOnWindowFocus: false }
  const friends = useQuery({ ...friendsQuery, ...owned })
  const groups = useQuery({ ...groupsQuery, ...owned })
  const requests = useQuery({ ...friendRequestsQuery, ...owned })
  const invites = useQuery({ ...groupInvitesQuery, ...owned })
  const budget = homeBudget(budgets)
  const minorUnits = budget?.minorUnits ?? 0
  // Below 768px a list of groups and friends (ADR-156, ADR-181).
  const phone = useIsMobile()

  const failed = [friends, groups, requests, invites].find((q) => q.isError)
  if (failed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(failed.error)}
      </p>
    )
  }

  async function reload() {
    // Friend and group accounts are listed with the budget's accounts, and
    // a friend's or group's page shows names and members.
    await Promise.all(
      [
        '/budgets/{budgetId}/accounts',
        '/friends/{friendId}/expenses',
        '/groups/{groupId}/expenses',
      ].map((path) =>
        queryClient.invalidateQueries({ queryKey: ['get', path] }),
      ),
    )
    // Moving a friend or group to another budget (ADR-129) changes both
    // budgets' pools and registers.
    await Promise.all(
      ['budget-month', 'register'].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    )
    const [f, g, r, i] = await Promise.all([
      queryClient.fetchQuery({ ...friendsQuery, staleTime: 0 }),
      queryClient.fetchQuery({ ...groupsQuery, staleTime: 0 }),
      queryClient.fetchQuery({ ...friendRequestsQuery, staleTime: 0 }),
      queryClient.fetchQuery({ ...groupInvitesQuery, staleTime: 0 }),
    ])
    return { friends: f, groups: g, requests: r, invites: i }
  }

  if (phone && friends.data && groups.data) {
    return (
      <PhoneSplittingList
        friends={friends.data}
        groups={groups.data}
        minorUnits={minorUnits}
        waiting={
          (requests.data ?? []).filter((r) => r.incoming).length +
          (invites.data ?? []).length
        }
      />
    )
  }

  const all = [...(friends.data ?? []), ...(groups.data ?? [])]
  const owed = all.reduce((sum, x) => sum + Math.max(0, x.balance), 0)
  const owing = all.reduce((sum, x) => sum + Math.min(0, x.balance), 0)

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="border-b pb-4">
        <h1 className="text-2xl font-semibold">分帳</h1>
        <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
          {friends.data && groups.data && (
            <span>
              別人欠我{' '}
              <span className="amount text-positive">
                {formatAmount(owed, minorUnits)}
              </span>
              {' · '}我欠別人{' '}
              <span className="amount amount-negative">
                {formatAmount(-owing, minorUnits)}
              </span>
            </span>
          )}
          <InfoHint label="分帳怎麼記">
            朋友還沒有帳號也能先記：輸入名字就好，只有你看得到；之後用 :invite
            給對方一條連結，註冊後就是這位朋友。已經有帳號的朋友，名稱打 @帳號
            送出朋友邀請。每位朋友和每個群組在「帳本」欄的帳本（預設是「
            {budget?.name ?? '預設帳本'}
            」）有一個往來帳戶，餘額就是對方欠你（負的是你欠對方）多少；你的份照常算進那個帳本的預算。按
            ? 看所有快捷鍵。
          </InfoHint>
        </div>
      </div>

      {!budget ? (
        <p className="text-sm text-muted-foreground">
          先
          <Link to="/setup" className="underline underline-offset-4">
            建立帳本
          </Link>
          ，分帳要記到帳本裡。
        </p>
      ) : !friends.data || !groups.data || !requests.data || !invites.data ? (
        <p className="text-sm text-muted-foreground">載入中…</p>
      ) : (
        <SplittingGrid
          me={user.id}
          groups={groups.data}
          friends={friends.data}
          requests={requests.data}
          invites={invites.data}
          budgets={budgets}
          minorUnits={minorUnits}
          keymap={keymap}
          reload={reload}
        />
      )}
    </div>
  )
}
