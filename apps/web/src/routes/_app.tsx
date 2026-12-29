import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Link,
  Outlet,
  createFileRoute,
  redirect,
  useMatches,
  useParams,
  useRouter,
} from '@tanstack/react-router'
import {
  CalendarClockIcon,
  CalendarOffIcon,
  ChartColumnIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CircleUserIcon,
  FingerprintIcon,
  KeyboardIcon,
  LogOutIcon,
  PiggyBankIcon,
  PlugIcon,
  PlusIcon,
  ReceiptTextIcon,
  SettingsIcon,
  SmartphoneIcon,
  StoreIcon,
  TargetIcon,
  UserIcon,
  UsersIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Logo } from '#/components/logo'
import { NotificationBell } from '#/components/notifications'
import { PhoneFrame } from '#/components/phone/frame'
import { sayNews } from '#/components/phone/toast'
import { Statusline, usePlace } from '#/components/statusline'
import { ThemeMenuItems } from '#/components/theme'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '#/components/ui/sidebar'
import { Wordmark } from '#/components/wordmark'
import { useIsMobile } from '#/hooks/use-mobile'
import { isCardGroup, withCardGroups } from '#/lib/account-groups'
import { $api } from '#/lib/api'
import { can, meQueryOptions } from '#/lib/auth'
import {
  accountsQuery,
  budgetsQueryOptions,
  homeBudget,
  splittingKind,
} from '#/lib/budget'
import { useSplittingEvents } from '#/lib/events'
import { formatAmount, setAmountGrouping } from '#/lib/money'
import { useListKeys, usePaneNavigation } from '#/lib/panes'
import { trackPointer } from '#/lib/pointer'
import { preferencesQuery, useKeymap } from '#/lib/preferences'
import { cn } from '#/lib/utils'
import type { LinkProps } from '@tanstack/react-router'
import type { CurrentUser } from '#/lib/auth'
import type { Account, Budget } from '#/lib/budget'

// Everything under this layout needs a session; /login is the only page
// outside it. The check is only for the UI: the API enforces access itself.
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    const user = await context.queryClient.ensureQueryData(meQueryOptions)
    if (!user) {
      throw redirect({ to: '/login', search: { redirect: location.href } })
    }
    const [budgets] = await Promise.all([
      context.queryClient.ensureQueryData(budgetsQueryOptions),
      // How amounts are grouped is needed before the first amount is drawn.
      context.queryClient.ensureQueryData(preferencesQuery()),
    ])
    return { user, budgets }
  },
  component: AppLayout,
})

// The frame of an editor (ADR-130): shadcn's sidebar on the left, the page
// beside it, the status line along the whole bottom, where the sidebar is
// opened and closed. The phone has a frame of its own (ADR-234).
function AppLayout() {
  const { user } = Route.useRouteContext()
  // Below 768px the app has the phone's frame and pages (ADR-156, ADR-234).
  const phone = useIsMobile()
  // What others do that concerns the user, while the app is open (M15).
  useSplittingEvents((text) => (phone ? sayNews(text) : toast(text)))
  const budgets = useQuery(budgetsQueryOptions).data ?? []
  // The budget in the URL, or the one the wordmark leads to.
  const { budgetId, groupId } = useParams({ strict: false })
  // The register takes the whole page and scrolls inside itself.
  const matches = useMatches()
  const wide = matches.some((m) => m.staticData.wide)
  const budget = budgets.find((b) => b.id === budgetId) ?? homeBudget(budgets)
  const keymap = useKeymap()
  // Amounts are formatted with the user's grouping (ADR-122); changing it
  // draws the whole frame again (`key` below).
  const grouping = useQuery(preferencesQuery()).data?.amountGrouping ?? 3
  setAmountGrouping(grouping)
  usePaneNavigation(keymap)
  const onSidebarKeyDown = useListKeys(keymap, 'sidebar')
  // Settings have their own sidebar, apart from the ledger's.
  const inSettings = matches.some((m) => m.staticData.section === '設定')
  // The tab and the browser's history say which page it is.
  const place = usePlace(user, budget)
  const title = [place.page, place.section, 'Factual']
    .filter(Boolean)
    .join(' · ')
  useEffect(() => {
    document.title = title
  }, [title])
  useEffect(() => (phone ? undefined : trackPointer()), [phone])

  if (phone) {
    // Keyed by the grouping too, so every amount is drawn again.
    return <PhoneFrame key={grouping} user={user} budgets={budgets} />
  }

  return (
    // Keyed by the grouping so every amount, the sidebar's too, is drawn
    // again when it changes.
    <SidebarProvider
      key={grouping}
      // On a small window the lines need the room more, until it is opened.
      defaultOpen={window.innerWidth >= ROOM_FOR_SIDEBAR}
      className="h-dvh min-h-0 flex-col"
    >
      <TopBar
        user={user}
        budgets={budgets}
        budget={budget}
        inSettings={inSettings}
      />
      <div className="relative flex min-h-0 flex-1">
        <Sidebar>
          {/* The pane j/k move through (ADR-071); the rail stays out of it. */}
          <div
            data-pane="sidebar"
            data-editor
            onKeyDown={onSidebarKeyDown}
            className="flex min-h-0 flex-1 flex-col"
          >
            <SidebarContent className="gap-0 pt-2">
              {inSettings ? (
                <SettingsNav user={user} budget={budget} />
              ) : (
                <>
                  <SidebarGroup>
                    <SidebarMenu aria-label="主選單">
                      {budget ? (
                        <>
                          <NavItem
                            to="/b/$budgetId"
                            params={{ budgetId: budget.id }}
                            icon={<PiggyBankIcon />}
                            exact
                          >
                            預算
                          </NavItem>
                          <NavItem
                            to="/b/$budgetId/schedules"
                            params={{ budgetId: budget.id }}
                            icon={<CalendarClockIcon />}
                          >
                            排程
                          </NavItem>
                          <NavItem
                            to="/b/$budgetId/goals"
                            params={{ budgetId: budget.id }}
                            icon={<TargetIcon />}
                          >
                            目標
                          </NavItem>
                          <NavItem
                            to="/b/$budgetId/reports"
                            params={{ budgetId: budget.id }}
                            icon={<ChartColumnIcon />}
                          >
                            報表
                          </NavItem>
                          <NavItem
                            to="/friends"
                            icon={<UsersIcon />}
                            // A group's page is under 分帳 too.
                            active={!!groupId}
                          >
                            分帳
                          </NavItem>
                          <NavItem
                            to="/b/$budgetId/payees"
                            params={{ budgetId: budget.id }}
                            icon={<StoreIcon />}
                          >
                            收付款對象
                          </NavItem>
                          <NavItem
                            to="/b/$budgetId/invoices"
                            params={{ budgetId: budget.id }}
                            icon={<ReceiptTextIcon />}
                          >
                            發票
                          </NavItem>
                          <NavItem
                            to="/phone-notifications"
                            icon={<SmartphoneIcon />}
                          >
                            手機通知
                          </NavItem>
                        </>
                      ) : (
                        <NavItem to="/setup" icon={<PlusIcon />}>
                          建立帳本
                        </NavItem>
                      )}
                    </SidebarMenu>
                  </SidebarGroup>

                  {budget && <AccountsNav budget={budget} />}
                </>
              )}
            </SidebarContent>
          </div>
          <SidebarRail />
        </Sidebar>

        <SidebarInset
          data-pane="main"
          tabIndex={-1}
          className={cn(
            'min-w-0 outline-none',
            wide ? 'overflow-hidden' : 'overflow-y-auto',
          )}
        >
          <div
            className={
              // Titles are at the same place on every page.
              cn(
                'w-full px-4 pt-5 md:px-8',
                wide
                  ? 'h-full pb-2'
                  : // Settings put a description beside each setting.
                    cn('pb-10', inSettings ? 'max-w-5xl' : 'max-w-4xl'),
              )
            }
          >
            <Outlet />
          </div>
        </SidebarInset>
      </div>

      <Statusline place={place} />
    </SidebarProvider>
  )
}

/** The window's width from which the sidebar starts open. */
const ROOM_FOR_SIDEBAR = 1120

// The kraft bar marks the current place, like a cursor in the margin, on a
// tint of its own; the keyboard focus is a kraft tint, as the selection in
// the register is. The router sets data-status="active" on the current link.
const navLinkClass =
  'rounded-md border-l-2 border-transparent text-muted-foreground focus-visible:bg-kraft/20 focus-visible:text-foreground focus-visible:ring-0 data-[status=active]:rounded-l-none data-[status=active]:border-kraft data-[status=active]:bg-sidebar-accent data-[status=active]:font-medium data-[status=active]:text-foreground data-[status=active]:focus-visible:bg-kraft/20'

/** A page in the sidebar's menu. */
function NavItem({
  to,
  params,
  exact = false,
  icon,
  active = false,
  children,
}: {
  to: LinkProps['to']
  params?: LinkProps['params']
  icon: React.ReactNode
  /** Also the current place when the address is not under `to`. */
  active?: boolean
  /** Active only on this page itself, not the pages under it. */
  exact?: boolean
  children: React.ReactNode
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild className={navLinkClass}>
        <Link
          to={to}
          params={params}
          activeOptions={
            exact ? { exact: true, includeSearch: false } : undefined
          }
          {...(active && { 'data-status': 'active' })}
        >
          {icon}
          <span>{children}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

/**
 * The accounts, as in Actual: all of them, the budget accounts and the
 * tracking accounts, each a register one click away (ADR-071). Friend and
 * group accounts (ADR-106, ADR-115) count on budget but are not the user's
 * own money: they come after the budget's own accounts, under 分帳往來,
 * which folds away as the list grows (ADR-127). Those settled (a zero
 * balance, nothing to review) are left out, and 分帳往來 with them when
 * all are; the one open stays. Cards sharing a limit fold away the same way,
 * under their group's name (ADR-252).
 */
function AccountsNav({ budget }: { budget: Budget }) {
  const { data } = useQuery(accountsQuery(budget.id))
  const { accountId: openId } = useParams({ strict: false })
  const [sharedOpen, setSharedOpen] = useState(readSharedOpen)
  /** The groups of cards folded away, by id. */
  const [foldedCards, setFoldedCards] = useState(readFoldedCards)
  const open = (data ?? []).filter((a) => !a.closed)
  const onBudget = open.filter((a) => a.onBudget)
  const groups = [
    {
      id: 'on-budget',
      label: '預算內',
      accounts: onBudget,
      own: onBudget.filter((a) => !splittingKind(a.kind)),
      // Friend and group accounts, and the suspense account of payments
      // others recorded (ADR-038).
      shared: onBudget
        .filter(
          (a) =>
            splittingKind(a.kind) &&
            (a.balance !== 0 || a.reviewCount > 0 || a.id === openId),
        )
        // Groups first, then friends, each by name.
        .toSorted(
          (x, y) =>
            Number(!x.groupId) - Number(!y.groupId) ||
            x.name.localeCompare(y.name, 'zh-Hant'),
        ),
    },
    {
      id: 'off-budget',
      label: '預算外',
      accounts: open.filter((a) => !a.onBudget),
      own: open.filter((a) => !a.onBudget),
      shared: [],
    },
  ].filter((g) => g.accounts.length > 0)
  const total = (list: Array<Account>) =>
    list.reduce((sum, a) => sum + a.balance, 0)

  function toggleShared() {
    const next = !sharedOpen
    setSharedOpen(next)
    try {
      localStorage.setItem(SHARED_OPEN_KEY, next ? '1' : '0')
    } catch {
      // Only a convenience.
    }
  }

  function toggleCards(id: string) {
    const next = new Set(foldedCards)
    if (!next.delete(id)) next.add(id)
    setFoldedCards(next)
    try {
      localStorage.setItem(FOLDED_CARDS_KEY, JSON.stringify([...next]))
    } catch {
      // Only a convenience.
    }
  }

  const own = (a: Account) => (
    <AccountSubItem
      key={a.id}
      budget={budget}
      accountId={a.id}
      label={a.name}
      balance={a.balance}
      review={a.reviewCount}
    />
  )

  return (
    <SidebarGroup aria-label="帳戶">
      <SidebarGroupLabel className="justify-between pr-0">
        帳戶
        <Link
          to="/b/$budgetId/accounts"
          params={{ budgetId: budget.id }}
          activeOptions={{ exact: true }}
          title="新增、改名、排序和關閉帳戶"
          className="flex h-6 items-center gap-1 rounded-md px-2 text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:bg-kraft/20 focus-visible:text-foreground data-[status=active]:bg-sidebar-accent data-[status=active]:text-foreground"
        >
          <SettingsIcon className="size-3.5!" />
          管理
        </Link>
      </SidebarGroupLabel>
      <SidebarMenu className="gap-0.5">
        {data && (
          <AccountItem
            budget={budget}
            accountId="all"
            label="所有帳戶"
            balance={total(open)}
          />
        )}
        {groups.map((g) => (
          <SidebarMenuItem key={g.id}>
            <AccountButton
              budget={budget}
              accountId={g.id}
              label={g.label}
              balance={total(g.accounts)}
            />
            <SidebarMenuSub className={subMenuClass}>
              {withCardGroups(g.own).map((a) =>
                isCardGroup(a) ? (
                  <FoldedAccounts
                    key={a.id}
                    budget={budget}
                    label={a.name}
                    title="共用額度的信用卡"
                    count={a.accounts.length}
                    balance={total(a.accounts)}
                    open={!foldedCards.has(a.id)}
                    onToggle={() => toggleCards(a.id)}
                  >
                    {a.accounts.map(own)}
                  </FoldedAccounts>
                ) : (
                  own(a)
                ),
              )}
              {g.shared.length > 0 && (
                <FoldedAccounts
                  budget={budget}
                  label="分帳往來"
                  title="朋友和群組"
                  count={g.shared.length}
                  balance={total(g.shared)}
                  open={sharedOpen}
                  onToggle={toggleShared}
                >
                  {g.shared.map((a) => (
                    <AccountSubItem
                      key={a.id}
                      budget={budget}
                      accountId={a.id}
                      label={a.name}
                      balance={a.balance}
                      review={a.reviewCount}
                      icon={
                        a.groupId ? (
                          <UsersIcon aria-label="群組" />
                        ) : (
                          <UserIcon aria-label="朋友" />
                        )
                      }
                    />
                  ))}
                </FoldedAccounts>
              )}
            </SidebarMenuSub>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  )
}

/**
 * Accounts under their group: indented on the left only, so every balance of
 * the sidebar ends on one line.
 */
const subMenuClass = 'mr-0 gap-0 border-l-0 pr-0'

/**
 * The budget page's tree lines (ADR-197) in CSS: a stroke down the left of
 * each account, stopping at the last one's middle, with a branch to it.
 */
const treeItemClass =
  'before:pointer-events-none before:absolute before:top-0 before:bottom-0 first:before:-top-0.5 before:-left-2.5 before:w-px before:bg-muted-foreground/40 last:before:bottom-auto last:before:h-[calc(0.875rem+1px)] first:last:before:h-[calc(1rem+1px)] after:pointer-events-none after:absolute after:top-3.5 after:-left-2.5 after:h-px after:w-2 after:bg-muted-foreground/40'

/** Whether 分帳往來 is open in the sidebar; kept per browser. */
const SHARED_OPEN_KEY = 'factual:sidebar:shared-open'

function readSharedOpen(): boolean {
  try {
    return localStorage.getItem(SHARED_OPEN_KEY) !== '0'
  } catch {
    return true
  }
}

/** The groups of cards folded away in the sidebar; kept per browser. */
const FOLDED_CARDS_KEY = 'factual:sidebar:folded-cards'

function readFoldedCards(): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(FOLDED_CARDS_KEY) ?? '[]',
    )
    return new Set(Array.isArray(saved) ? saved.map(String) : [])
  } catch {
    return new Set()
  }
}

/** Accounts of a group that fold away under its name, count and sum. */
function FoldedAccounts({
  budget,
  label,
  title,
  count,
  balance,
  open,
  onToggle,
  children,
}: {
  budget: Budget
  label: string
  /** What they are, for the button's title. */
  title: string
  count: number
  balance: number
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <SidebarMenuSubItem className={treeItemClass}>
      <SidebarMenuSubButton asChild>
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          title={`${open ? '收起' : '展開'}${title}`}
          className="w-full cursor-default text-muted-foreground focus-visible:bg-kraft/20 focus-visible:ring-0"
        >
          <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1">
              {open ? (
                <ChevronDownIcon className="size-3.5 shrink-0" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{label}</span>
              <span className="text-muted-foreground/70">{count}</span>
            </span>
            <Balance value={balance} budget={budget} />
          </span>
        </button>
      </SidebarMenuSubButton>
      {open && (
        <SidebarMenuSub className={subMenuClass}>{children}</SidebarMenuSub>
      )}
    </SidebarMenuSubItem>
  )
}

function Balance({ value, budget }: { value: number; budget: Budget }) {
  return (
    <span
      className={cn(
        'amount shrink-0 text-xs',
        value < 0 ? 'amount-negative' : 'text-muted-foreground',
      )}
    >
      {formatAmount(value, budget.minorUnits)}
    </span>
  )
}

/** A register: its name and balance. */
function AccountLabel({
  label,
  balance,
  budget,
  icon,
  review = 0,
}: {
  label: string
  balance: number
  budget: Budget
  icon?: React.ReactNode
  /** Its transactions waiting for review (M15). */
  review?: number
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
      <span className="flex min-w-0 items-center gap-1.5">
        {icon && (
          <span className="shrink-0 text-muted-foreground [&>svg]:size-3.5">
            {icon}
          </span>
        )}
        <span className="truncate" title={label}>
          {label}
        </span>
        {review > 0 && (
          <span
            title={`${review} 筆交易待確認`}
            aria-label={`${review} 筆待確認`}
            className="shrink-0 rounded-full bg-kraft/20 px-1.5 font-mono text-[0.65rem] leading-4 text-kraft-ink"
          >
            {review}
          </span>
        )}
      </span>
      <Balance value={balance} budget={budget} />
    </span>
  )
}

interface AccountProps {
  budget: Budget
  accountId: string
  label: string
  balance: number
  /** Before the name: a friend's or a group's account. */
  icon?: React.ReactNode
  /** Its transactions waiting for review. */
  review?: number
}

function AccountButton({ budget, accountId, label, balance }: AccountProps) {
  return (
    <SidebarMenuButton
      asChild
      className={cn(navLinkClass, 'text-sidebar-foreground')}
    >
      <Link
        to="/b/$budgetId/accounts/$accountId"
        params={{ budgetId: budget.id, accountId }}
      >
        <AccountLabel label={label} balance={balance} budget={budget} />
      </Link>
    </SidebarMenuButton>
  )
}

function AccountItem(props: AccountProps) {
  return (
    <SidebarMenuItem>
      <AccountButton {...props} />
    </SidebarMenuItem>
  )
}

function AccountSubItem({
  budget,
  accountId,
  label,
  balance,
  icon,
  review,
}: AccountProps) {
  return (
    <SidebarMenuSubItem className={treeItemClass}>
      <SidebarMenuSubButton asChild className={navLinkClass}>
        <Link
          to="/b/$budgetId/accounts/$accountId"
          params={{ budgetId: budget.id, accountId }}
        >
          <AccountLabel
            label={label}
            balance={balance}
            budget={budget}
            icon={icon}
            review={review}
          />
        </Link>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  )
}

/** The budget being looked at; switches between budgets and creates one. */
function BudgetSwitcher({
  budgets,
  current,
}: {
  budgets: Array<Budget>
  current: Budget
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="budget-switcher"
        className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm font-medium outline-none hover:bg-accent focus-visible:bg-kraft/20"
      >
        <span className="truncate">{current.name}</span>
        <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          帳本
        </DropdownMenuLabel>
        {budgets.map((b) => (
          <DropdownMenuItem key={b.id} asChild>
            <Link to="/b/$budgetId" params={{ budgetId: b.id }}>
              <CheckIcon className={b.id === current.id ? '' : 'invisible'} />
              <span className="truncate">{b.name}</span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/setup">
            <PlusIcon />
            新增帳本
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The top bar (ADR-141): the sidebar's switch, the wordmark and the budget
 * (or 設定) on the left; notifications and the user on the right, where
 * apps keep them.
 */
function TopBar({
  user,
  budgets,
  budget,
  inSettings,
}: {
  user: CurrentUser
  budgets: Array<Budget>
  budget: Budget | undefined
  inSettings: boolean
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-rule bg-background px-2 md:px-3">
      <SidebarTrigger
        title="開關側欄"
        className="text-muted-foreground hover:text-foreground"
      />
      <Link
        to="/"
        aria-label="Factual"
        className="flex items-center gap-2 rounded-md px-2 py-1 text-lg outline-none focus-visible:bg-kraft/20"
      >
        <Logo />
        <span className="hidden sm:inline">
          <Wordmark />
        </span>
      </Link>
      <span aria-hidden className="text-muted-foreground/40">
        /
      </span>
      {inSettings ? (
        <span className="px-2 text-sm font-medium">設定</span>
      ) : (
        budget && <BudgetSwitcher budgets={budgets} current={budget} />
      )}
      <div className="ml-auto flex items-center gap-1">
        <NotificationBell />
        <UserMenu user={user} />
      </div>
    </header>
  )
}

/** The first letter of the user's name, as their avatar shows it. */
function initialOf(user: CurrentUser): string {
  return Array.from((user.displayName || user.username).trim())[0] ?? '?'
}

function UserMenu({ user }: { user: CurrentUser }) {
  const router = useRouter()
  const queryClient = useQueryClient()

  const logout = $api.useMutation('post', '/auth/logout', {
    onSettled: async () => {
      queryClient.clear()
      queryClient.setQueryData(meQueryOptions.queryKey, null)
      await router.navigate({ to: '/login' })
    },
  })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="user-menu"
        className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm outline-none hover:bg-accent focus-visible:bg-kraft/20"
      >
        <span
          aria-hidden
          className="flex size-7 items-center justify-center rounded-full bg-kraft/20 text-sm font-medium text-kraft-ink"
        >
          {initialOf(user)}
        </span>
        <span className="hidden max-w-32 truncate md:inline">
          {user.displayName || user.username}
        </span>
        <ChevronDownIcon className="hidden size-4 text-muted-foreground md:block" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="flex flex-col font-normal">
          <span className="truncate">{user.displayName || user.username}</span>
          <span className="truncate text-xs text-muted-foreground">
            @{user.username}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/settings/users">
            <UserIcon />
            我的帳號
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/settings/editor">
            <SettingsIcon />
            設定
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          外觀
        </DropdownMenuLabel>
        <ThemeMenuItems />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={logout.isPending}
          onSelect={() => logout.mutate({})}
        >
          <LogOutIcon />
          登出
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The settings' own sidebar (ADR-141): back to the ledger, the user's own
 * settings, and what the admin manages.
 */
function SettingsNav({
  user,
  budget,
}: {
  user: CurrentUser
  budget: Budget | undefined
}) {
  const manage = can(user, 'manage_users')
  const admin =
    manage || can(user, 'manage_providers') || can(user, 'manage_holidays')
  return (
    <>
      <SidebarGroup>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild className={navLinkClass}>
              {budget ? (
                <Link to="/b/$budgetId" params={{ budgetId: budget.id }}>
                  <ChevronLeftIcon />
                  返回帳本
                </Link>
              ) : (
                <Link to="/">
                  <ChevronLeftIcon />
                  返回
                </Link>
              )}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      <SidebarGroup>
        <SidebarGroupLabel>個人</SidebarGroupLabel>
        <SidebarMenu>
          {!manage && (
            <NavItem to="/settings/users" icon={<CircleUserIcon />}>
              我的帳號
            </NavItem>
          )}
          <NavItem to="/settings/editor" icon={<KeyboardIcon />}>
            編輯器
          </NavItem>
          <NavItem to="/settings/connector" icon={<PlugIcon />}>
            MCP
          </NavItem>
          <NavItem to="/settings/phone-notifications" icon={<SmartphoneIcon />}>
            手機通知
          </NavItem>
          <NavItem to="/settings/invoices" icon={<ReceiptTextIcon />}>
            發票
          </NavItem>
        </SidebarMenu>
      </SidebarGroup>
      {admin && (
        <SidebarGroup>
          <SidebarGroupLabel>管理</SidebarGroupLabel>
          <SidebarMenu>
            {manage && (
              <NavItem to="/settings/users" icon={<UsersIcon />}>
                使用者
              </NavItem>
            )}
            {can(user, 'manage_providers') && (
              <NavItem to="/settings/oidc-providers" icon={<FingerprintIcon />}>
                第三方登入
              </NavItem>
            )}
            {can(user, 'manage_holidays') && (
              <NavItem to="/settings/holidays" icon={<CalendarOffIcon />}>
                國定假日
              </NavItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
      )}
    </>
  )
}
