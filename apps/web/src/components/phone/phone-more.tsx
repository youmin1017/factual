import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import {
  BellIcon,
  BookOpenIcon,
  CalendarClockIcon,
  CalendarOffIcon,
  ChartColumnIcon,
  ChevronsUpDownIcon,
  CircleUserIcon,
  FingerprintIcon,
  HashIcon,
  LandmarkIcon,
  LogOutIcon,
  PlugIcon,
  ReceiptTextIcon,
  SmartphoneIcon,
  StoreIcon,
  SunMoonIcon,
  TargetIcon,
  UsersIcon,
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { usePhoneFrame } from '#/components/phone/context'
import {
  Empty,
  ListHeading,
  PhonePage,
  RowButton,
  RowLink,
} from '#/components/phone/page'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { say } from '#/components/phone/toast'
import { themes } from '#/components/theme'
import { $api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { can, meQueryOptions } from '#/lib/auth'
import { formatAmount } from '#/lib/money'
import { whenText } from '#/lib/notifications'
import { preferencesQuery } from '#/lib/preferences'
import { cn } from '#/lib/utils'

type Open = 'budget' | 'notifications' | 'theme' | 'grouping' | null

/**
 * 更多 (ADR-234): the budget being looked at, its pages that have no tab,
 * the notifications and the settings, as a page of its own.
 */
export function PhoneMore() {
  const { user, budgets, budget } = usePhoneFrame()
  const router = useRouter()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { theme } = useTheme()
  const [open, setOpen] = useState<Open>(null)
  const set = (what: Open) => (o: boolean) => setOpen(o ? what : null)

  const notifications = $api.useQuery('get', '/notifications', {})
  const unread = notifications.data?.unread ?? 0
  const markRead = $api.useMutation('post', '/notifications/read', {
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: $api.queryOptions('get', '/notifications').queryKey,
      }),
  })
  const grouping = useQuery(preferencesQuery()).data?.amountGrouping ?? 3
  const logout = $api.useMutation('post', '/auth/logout', {
    onSettled: async () => {
      queryClient.clear()
      queryClient.setQueryData(meQueryOptions.queryKey, null)
      await router.navigate({ to: '/login' })
    },
  })
  const params = { budgetId: budget?.id ?? '' }

  return (
    <PhonePage title="更多">
      {budget && (
        <>
          <button
            type="button"
            onClick={() => setOpen('budget')}
            className="flex h-16 w-full items-center gap-3 border-b border-rule px-4 text-left active:bg-accent"
          >
            <BookOpenIcon className="size-5 shrink-0 text-kraft-ink" />
            <span className="min-w-0 flex-1 truncate text-lg font-semibold">
              {budget.name}
            </span>
            <span className="text-sm text-muted-foreground">
              {budget.currency}
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
          <RowLink
            to="/b/$budgetId/accounts"
            params={params}
            icon={<LandmarkIcon />}
            label="帳戶"
          />
          <RowLink
            to="/b/$budgetId/schedules"
            params={params}
            icon={<CalendarClockIcon />}
            label="排程"
          />
          <RowLink
            to="/b/$budgetId/goals"
            params={params}
            icon={<TargetIcon />}
            label="目標"
          />
          <RowLink
            to="/b/$budgetId/reports"
            params={params}
            icon={<ChartColumnIcon />}
            label="報表"
          />
          <RowLink
            to="/b/$budgetId/payees"
            params={params}
            icon={<StoreIcon />}
            label="收付款對象"
          />
          <RowLink
            to="/b/$budgetId/invoices"
            params={params}
            icon={<ReceiptTextIcon />}
            label="發票"
          />
          <RowLink
            to="/phone-notifications"
            icon={<SmartphoneIcon />}
            label="手機通知"
          />
        </>
      )}

      <ListHeading className="static">個人</ListHeading>
      <div className="border-t border-rule">
        <RowButton
          onClick={() => setOpen('notifications')}
          icon={<BellIcon />}
          label="通知"
          value={
            unread > 0 ? (
              <span className="rounded-full bg-kraft px-2 py-0.5 font-mono text-xs text-primary-foreground">
                {unread > 99 ? '99+' : unread}
              </span>
            ) : undefined
          }
          chevron
        />
        <RowLink
          to="/settings/users"
          icon={can(user, 'manage_users') ? <UsersIcon /> : <CircleUserIcon />}
          label={can(user, 'manage_users') ? '帳號和使用者' : '我的帳號'}
          value={user.displayName || user.username}
        />
        <RowButton
          onClick={() => setOpen('theme')}
          icon={<SunMoonIcon />}
          label="外觀"
          value={themes.find((t) => t.value === theme)?.label}
          chevron
        />
        <RowButton
          onClick={() => setOpen('grouping')}
          icon={<HashIcon />}
          label="金額格式"
          value={
            <span className="amount">{formatAmount(1234567, 0, grouping)}</span>
          }
          chevron
        />
        <RowLink
          to="/settings/invoices"
          icon={<ReceiptTextIcon />}
          label="發票存摺"
        />
        <RowLink
          to="/settings/connector"
          icon={<PlugIcon />}
          label="連接 Claude（MCP）"
        />
        <RowLink
          to="/settings/phone-notifications"
          icon={<SmartphoneIcon />}
          label="設定手機通知"
        />
      </div>

      {(can(user, 'manage_holidays') || can(user, 'manage_providers')) && (
        <>
          <ListHeading className="static">管理</ListHeading>
          <div className="border-t border-rule">
            {can(user, 'manage_holidays') && (
              <RowLink
                to="/settings/holidays"
                icon={<CalendarOffIcon />}
                label="國定假日"
              />
            )}
            {can(user, 'manage_providers') && (
              <RowLink
                to="/settings/oidc-providers"
                icon={<FingerprintIcon />}
                label="第三方登入"
              />
            )}
          </div>
        </>
      )}

      <div className="mt-6 border-t border-rule">
        <RowButton
          onClick={() => logout.mutate({})}
          disabled={logout.isPending}
          icon={<LogOutIcon />}
          label="登出"
          detail={`@${user.username}`}
        />
      </div>

      <PickerSheet
        open={open === 'budget'}
        onOpenChange={set('budget')}
        title="帳本"
        selected={budget?.id}
        options={() => [
          ...budgets.map((b) => ({
            id: b.id,
            label: b.name,
            hint: b.currency,
          })),
          { id: 'new', label: '新增帳本…' },
        ]}
        onPick={(id) =>
          void (id === 'new'
            ? navigate({ to: '/setup' })
            : navigate({ to: '/b/$budgetId', params: { budgetId: id } }))
        }
      />
      <ThemePicker open={open === 'theme'} onOpenChange={set('theme')} />
      <GroupingPicker
        open={open === 'grouping'}
        onOpenChange={set('grouping')}
        chosen={grouping}
      />
      <BottomSheet
        open={open === 'notifications'}
        onOpenChange={(o) => {
          setOpen(o ? 'notifications' : null)
          // Read once closed, so the new ones stand out while it is open.
          if (!o && unread > 0) markRead.mutate({})
        }}
        title="通知"
        size="tall"
      >
        {(notifications.data?.items ?? []).length === 0 ? (
          <Empty>還沒有通知。朋友記了分帳、送來邀請時會出現在這裡。</Empty>
        ) : (
          <ul>
            {notifications.data?.items.map((n) => (
              <li
                key={n.id}
                className="flex gap-3 border-b border-rule px-4 py-3"
              >
                <span
                  aria-hidden
                  className={cn(
                    'mt-2 size-1.5 shrink-0 rounded-full',
                    n.read ? 'bg-transparent' : 'bg-kraft',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block leading-snug break-words',
                      n.read && 'text-muted-foreground',
                    )}
                  >
                    {n.text}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {whenText(n.createdAt, new Date())}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </BottomSheet>
    </PhonePage>
  )
}

function ThemePicker(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { theme, setTheme } = useTheme()
  return (
    <PickerSheet
      {...props}
      title="外觀"
      selected={theme}
      options={() => themes.map((t) => ({ id: t.value, label: t.label }))}
      onPick={setTheme}
    />
  )
}

/** How amounts are grouped, everywhere. */
function GroupingPicker({
  chosen,
  ...props
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  chosen: 3 | 4
}) {
  const queryClient = useQueryClient()
  const save = $api.useMutation('patch', '/me/preferences', {
    onSuccess: (data) => {
      queryClient.setQueryData(preferencesQuery().queryKey, data)
      say('金額格式已儲存')
    },
    onError: (e) => say(apiErrorMessage(e), 'error'),
  })
  return (
    <PickerSheet
      {...props}
      title="金額格式"
      description="金額的逗號怎麼分，每一頁都一樣。"
      selected={String(chosen)}
      options={() => [
        { id: '3', label: '每三位', hint: formatAmount(123456789, 0, 3) },
        { id: '4', label: '每四位（萬）', hint: formatAmount(123456789, 0, 4) },
      ]}
      onPick={(id) =>
        save.mutate({ body: { amountGrouping: id === '4' ? 4 : 3 } })
      }
    />
  )
}
