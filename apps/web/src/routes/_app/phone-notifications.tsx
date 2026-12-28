import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { PageLoading } from '#/components/loading'
import { NotificationGrid } from '#/components/notifications/notification-grid'
import { phoneNotificationsQuery } from '#/components/notifications/notifications-query'
import { PageHead } from '#/components/page-title'
import { PhoneNotificationList } from '#/components/phone/phone-notification-list'
import { FilterBar } from '#/components/register/filter-bar'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import { phoneFacts } from '#/lib/phone-notifications'
import { useKeymap, useStandardMode } from '#/lib/preferences'
import { PHONE_STATES, parseQuery, phoneMatcher } from '#/lib/query'
import type { PhoneNotification } from '#/lib/phone-notifications'

interface NotificationsSearch {
  /** The filter; every notification without one. */
  q?: string
}

export const Route = createFileRoute('/_app/phone-notifications')({
  staticData: { crumb: '手機通知', wide: true, phone: true },
  validateSearch: (search: Record<string, unknown>): NotificationsSearch => ({
    q:
      typeof search.q === 'string' && search.q.trim() !== ''
        ? search.q
        : undefined,
  }),
  component: NotificationsPage,
})

/** Below 768px a page of its own (ADR-234). */
function NotificationsPage() {
  const { budgets } = Route.useRouteContext()
  return useIsMobile() ? (
    <PhoneNotificationList budgets={budgets} />
  ) : (
    <DesktopNotifications />
  )
}

/** The keys go to the grid again. */
function toGrid() {
  document
    .querySelector<HTMLElement>('[data-pane="notifications"]')
    ?.focus({ preventScroll: true })
}

function read(q: string) {
  const parsed = parseQuery(q, new Date(), PHONE_STATES)
  return 'error' in parsed ? parsed : phoneMatcher(parsed)
}

// What the user's phone sent (ADR-242, ADR-243) and what became of it: to
// see what Claude has left to record, delete what is none of the budget's
// business (ADR-244), and find the transaction one was recorded on. The phones and
// their tokens are set up under 設定.
function DesktopNotifications() {
  const { user, budgets } = Route.useRouteContext()
  const { q = '' } = Route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const list = useQuery(phoneNotificationsQuery)
  const keymap = useKeymap()
  const standard = useStandardMode()
  const filterInput = useRef<HTMLInputElement>(null)

  if (!list.data) {
    if (!list.isError) return <PageLoading />
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(list.error)}
      </p>
    )
  }

  const items = list.data
  // Without a filter, or with one that cannot be read, all but the deleted.
  const matcher = read(q)
  const error = 'error' in matcher ? matcher.error : null
  const shows = (n: PhoneNotification) =>
    typeof matcher === 'function'
      ? matcher(phoneFacts(n))
      : n.status !== 'dismissed'
  const waiting = items.filter((n) => n.status === 'waiting').length
  const deleted = items.filter((n) => n.status === 'dismissed').length

  /** Applies a query: it goes into the address, so it is kept and linked. */
  function onFilter(text: string): string | null {
    const m = read(text)
    if ('error' in m) return m.error
    void navigate({
      to: '/phone-notifications',
      search: text ? { q: text } : {},
    })
    return null
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <PageHead
        title="手機通知"
        hint={
          <>
            手機傳來的通知和它們記成了哪一筆。跟 Claude
            說「看一下手機通知幫我記帳」，待記帳的就會變成交易；
            {standard
              ? '不用記的按 Delete 刪除，Enter 開啟記好的交易，改完自動儲存。'
              : '不用記的按 dd 刪除，gx 開啟記好的交易，:w 儲存。'}
            刪除的平常不顯示，用 is:deleted 找得回來。通知保留 90
            天，只有你看得到。
          </>
        }
        sub={
          <>
            {q && !error && `符合 ${items.filter(shows).length} 則，`}
            {waiting > 0 ? `${waiting} 則待記帳` : '沒有待記帳的'}，共{' '}
            {items.length - deleted} 則
            {deleted > 0 && (
              <Link
                to="/phone-notifications"
                search={{ q: 'is:deleted' }}
                onClick={toGrid}
                className="ml-2 text-foreground underline-offset-4 hover:underline"
              >
                已刪除 {deleted} 則
              </Link>
            )}
            <Link
              to="/settings/phone-notifications"
              className="ml-2 text-foreground underline-offset-4 hover:underline"
            >
              設定手機
            </Link>
          </>
        }
      >
        <FilterBar
          key={q}
          text={q}
          error={error}
          summary={null}
          minorUnits={0}
          label="篩選手機通知"
          placeholder="篩選：App、標題或內容，is:todo date:today（/）"
          sources={{
            fields: ['is', 'date'],
            states: PHONE_STATES,
            categories: [],
            labels: [],
            accounts: [],
            payees: [],
          }}
          onApply={onFilter}
          onLeave={toGrid}
          inputRef={filterInput}
        />
      </PageHead>
      <NotificationGrid
        userId={user.id}
        items={items}
        budgets={new Map(budgets.map((b) => [b.id, b]))}
        keymap={keymap}
        match={shows}
        filtered={q !== '' && !error}
        filterInput={filterInput}
        reload={() =>
          queryClient.fetchQuery({ ...phoneNotificationsQuery, staleTime: 0 })
        }
        onQuit={() => void navigate({ to: '/' })}
      />
    </div>
  )
}
