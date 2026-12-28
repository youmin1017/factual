import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { SettingsIcon } from 'lucide-react'
import { useState } from 'react'
import { phoneNotificationsQuery } from '#/components/notifications/notifications-query'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  BarButton,
  Chips,
  Empty,
  LoadingRows,
  PageError,
  PhonePage,
} from '#/components/phone/page'
import { OFFLINE } from '#/components/phone/saving'
import { SwipeRow } from '#/components/phone/swipe-row'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import {
  notificationBatches,
  notificationLines,
  notificationLink,
  notificationName,
  notificationProblemMessages,
  oneLine,
  receivedText,
  recordHint,
  recordText,
  statusLabels,
  toggleDismissed,
  unlinkNotifications,
} from '#/lib/phone-notifications'
import { cn } from '#/lib/utils'
import type { Budget } from '#/lib/budget'
import type {
  BudgetsById,
  NotificationLine,
  NotificationStatus,
} from '#/lib/phone-notifications'

type Show = 'all' | NotificationStatus

const shows: Array<Show> = ['all', 'waiting', 'recorded', 'dismissed']

/** So many are drawn at first, and as many more at a time. */
const DRAWN = 100

const tone: Record<NotificationStatus, string> = {
  waiting: 'text-kraft-ink',
  recorded: 'text-positive',
  dismissed: 'text-muted-foreground',
}

/**
 * 手機通知 on the phone (ADR-243, ADR-234): what the phone sent and what
 * became of it. Swiping left deletes one or brings it back (ADR-244: the
 * deleted are under a chip of their own); a tap opens
 * it in full, with the transaction it was recorded on. Each change is saved
 * at once through the page's batch.
 */
export function PhoneNotificationList({ budgets }: { budgets: Array<Budget> }) {
  const navigate = useNavigate()
  const list = useQuery(phoneNotificationsQuery)
  const [show, setShow] = useState<Show>('all')
  const [drawn, setDrawn] = useState(DRAWN)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const byId: BudgetsById = new Map(budgets.map((b) => [b.id, b]))
  const lines = notificationLines(list.data ?? [])
  const inShow = (s: Show) =>
    lines.filter((l) =>
      s === 'all' ? l.status !== 'dismissed' : l.status === s,
    )
  const shown = inShow(show)

  /** Saves a change of the lines; `done` says it, with a way back. */
  async function save(
    next: Array<NotificationLine> | string,
    done: string,
    back?: () => void,
  ): Promise<void> {
    if (typeof next === 'string') return say(next, 'error')
    setBusy(true)
    try {
      for (const body of notificationBatches(next)) {
        const { error, response } = await api.POST(
          '/phone-notifications/batch',
          { body },
        )
        if (response.status === 422 && error && 'errors' in error) {
          const code = error.errors[0]?.code ?? ''
          say(
            notificationProblemMessages[code] ?? errorCodeMessage(code),
            'error',
          )
          void list.refetch()
          return
        }
        if (error) return say(apiErrorMessage(error), 'error')
      }
      await list.refetch()
      setOpen(null)
      say(done, 'info', back && { label: '復原', run: back })
    } catch {
      say(OFFLINE, 'error')
    } finally {
      setBusy(false)
    }
  }

  function toggle(l: NotificationLine) {
    if (l.status === 'dismissed')
      return void save(toggleDismissed([l]), '已恢復待記帳')
    const deleted = { ...l.base, status: 'dismissed' as const }
    void save(toggleDismissed([l]), '已刪除', () =>
      toggle({ ...l, base: deleted, status: 'dismissed' }),
    )
  }

  return (
    <PhonePage
      title="手機通知"
      back={{ to: '/more' }}
      hint="手機傳來的通知和它們記成了哪一筆。跟 Claude 說「看一下手機通知幫我記帳」，待記帳的就會變成交易；不用記的往左滑刪除，在「已刪除」裡找得回來。通知保留 90 天，只有你看得到。"
      actions={
        <BarButton
          label="設定手機"
          onClick={() => void navigate({ to: '/settings/phone-notifications' })}
        >
          <SettingsIcon />
        </BarButton>
      }
      header={
        lines.length > 0 && (
          <Chips
            className="px-4 pb-3"
            label="看哪些通知"
            value={show}
            onChange={(next) => {
              setShow(next)
              setDrawn(DRAWN)
            }}
            options={shows.map((s) => ({
              value: s,
              label: `${s === 'all' ? '全部' : statusLabels[s]} ${inShow(s).length}`,
            }))}
          />
        )
      }
    >
      {!list.data ? (
        list.isError ? (
          <PageError error={list.error} />
        ) : (
          <LoadingRows />
        )
      ) : (
        <>
          {shown.slice(0, drawn).map((l) => (
            <SwipeRow
              key={l.id}
              onTap={() => setOpen(l.id)}
              end={
                l.status === 'recorded'
                  ? undefined
                  : {
                      label: l.status === 'dismissed' ? '恢復' : '刪除',
                      className:
                        l.status === 'dismissed'
                          ? 'bg-muted text-foreground'
                          : 'bg-destructive text-white',
                      onAction: () => toggle(l),
                    }
              }
              className="border-b border-rule"
            >
              <div className="px-4 py-2.5">
                <div className="flex items-baseline gap-3">
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate',
                      l.status === 'dismissed' && 'text-muted-foreground',
                    )}
                  >
                    {notificationName(l.base)}
                    {l.base.title && l.base.app && (
                      <span className="ml-1.5 text-xs text-muted-foreground">
                        {l.base.app}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">
                    {receivedText(l.base.receivedAt)}
                  </span>
                </div>
                <div className="line-clamp-2 text-xs break-words text-muted-foreground">
                  {oneLine(l.base.text)}
                </div>
                <div className={cn('mt-0.5 truncate text-xs', tone[l.status])}>
                  {recordText(l, byId)}
                </div>
              </div>
            </SwipeRow>
          ))}
          {shown.length > drawn && (
            <div className="px-4 py-3">
              <Button
                variant="outline"
                className="h-12 w-full text-base"
                onClick={() => setDrawn(drawn + DRAWN)}
              >
                顯示更早的（還有 {shown.length - drawn} 則）
              </Button>
            </div>
          )}
          {shown.length === 0 && (
            <Empty
              action={
                lines.length === 0 && (
                  <Button asChild className="h-11">
                    <Link to="/settings/phone-notifications">設定手機</Link>
                  </Button>
                )
              }
            >
              {lines.length === 0
                ? '設定好之後，手機收到的通知會自動出現在這裡。'
                : show === 'waiting'
                  ? '沒有待記帳的通知。'
                  : show === 'all'
                    ? '都刪除了，沒有要記帳的通知。'
                    : '沒有這樣的通知。'}
            </Empty>
          )}
          <NotificationSheet
            line={lines.find((l) => l.id === open) ?? null}
            budgets={byId}
            busy={busy}
            onClose={() => setOpen(null)}
            onToggle={toggle}
            onUnlink={(l) =>
              void save(unlinkNotifications([l]), '已取消記帳，交易留著')
            }
          />
        </>
      )}
    </PhonePage>
  )
}

function NotificationSheet({
  line,
  budgets,
  busy,
  onClose,
  onToggle,
  onUnlink,
}: {
  line: NotificationLine | null
  budgets: BudgetsById
  busy: boolean
  onClose: () => void
  onToggle: (l: NotificationLine) => void
  onUnlink: (l: NotificationLine) => void
}) {
  // The last one stays while the sheet slides out.
  const [kept, setKept] = useState(line)
  if (line && kept !== line) setKept(line)
  const now = line ?? kept
  const link = now && notificationLink(now.base)
  return (
    <BottomSheet
      open={line !== null}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={now && notificationName(now.base)}
      description={
        now &&
        [
          now.base.title && now.base.app,
          receivedText(now.base.receivedAt),
          now.base.times > 1 && `收到 ${now.base.times} 次`,
        ]
          .filter(Boolean)
          .join('，')
      }
    >
      {now && (
        <div className="space-y-4 px-4 pb-3">
          <p className="max-h-[45dvh] overflow-y-auto leading-relaxed break-words whitespace-pre-wrap">
            {now.base.text}
          </p>
          <p className={cn('text-sm', tone[now.status])}>
            {recordHint(now, budgets)}
          </p>
          <div className="space-y-2">
            {link && (
              <Button asChild className="h-12 w-full text-base">
                <Link
                  to="/b/$budgetId/accounts/$accountId"
                  params={{
                    budgetId: link.budgetId,
                    accountId: link.accountId,
                  }}
                  search={{ q: link.q }}
                >
                  開啟交易
                </Link>
              </Button>
            )}
            <Button
              variant="outline"
              className="h-12 w-full text-base"
              disabled={busy}
              onClick={() =>
                now.status === 'recorded' ? onUnlink(now) : onToggle(now)
              }
            >
              {now.status === 'recorded'
                ? '取消記帳（交易留著）'
                : now.status === 'dismissed'
                  ? '恢復待記帳'
                  : '刪除'}
            </Button>
          </div>
        </div>
      )}
    </BottomSheet>
  )
}
