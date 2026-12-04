import { createFileRoute } from '@tanstack/react-router'
import { CircleAlertIcon } from 'lucide-react'
import { Logo } from '#/components/logo'
import { ThemeToggle } from '#/components/theme'
import { Alert, AlertTitle } from '#/components/ui/alert'
import { Wordmark } from '#/components/wordmark'
import { $api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { formatAmount } from '#/lib/money'
import { settleUp } from '#/lib/split'
import { cn } from '#/lib/utils'
import type { Schemas } from '#/lib/api'

export const Route = createFileRoute('/s/$token')({
  component: SharePage,
})

type Shared = Schemas['SharedSplitting']

// A group's or a friend's splitting read through its share link (ADR-134):
// no session, nothing from anyone's budget; the balances, who pays whom to
// settle up, and the expenses, oldest first.
function SharePage() {
  const { token } = Route.useParams()
  const shared = $api.useQuery(
    'get',
    '/shares/{token}',
    { params: { path: { token } } },
    { retry: false, refetchOnWindowFocus: false },
  )

  return (
    <main className="relative min-h-dvh bg-background px-4 py-10 sm:px-10">
      <div className="mx-auto max-w-3xl">
        <header className="flex items-center gap-3 text-3xl">
          <Logo className="size-8" />
          <Wordmark />
        </header>
        {shared.isPending ? (
          <p className="mt-8 text-sm text-muted-foreground">讀取中…</p>
        ) : shared.isError ? (
          <Alert variant="destructive" role="alert" className="mt-8">
            <CircleAlertIcon />
            <AlertTitle>
              {apiErrorMessage(shared.error) || '這個分享連結無效或已經停用'}
            </AlertTitle>
          </Alert>
        ) : (
          <Splitting data={shared.data} />
        )}
      </div>
      <div className="absolute top-3 right-3">
        <ThemeToggle />
      </div>
    </main>
  )
}

function Splitting({ data }: { data: Shared }) {
  const units = data.minorUnits
  const names = new Map(data.members.map((m) => [m.userId, m.displayName]))
  const name = (id: string) => names.get(id) ?? '?'
  const people = {
    me: '',
    members: data.members.map((m) => ({ id: m.userId, name: m.displayName })),
    friend: null,
  }
  const transfers = settleUp(
    new Map(data.members.map((m) => [m.userId, m.balance])),
    people,
  )

  return (
    <>
      <h1 className="mt-8 text-2xl font-semibold">{data.name}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {data.kind === 'group' ? '群組' : '兩人'}的分帳，唯讀；金額單位{' '}
        {data.currency}。
      </p>

      <section className="mt-8">
        <h2 className="text-sm font-semibold text-muted-foreground">結餘</h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b border-rule">
              <th className="py-1.5 font-normal">誰</th>
              <th className="py-1.5 text-right font-normal">付了</th>
              <th className="py-1.5 text-right font-normal">該分攤</th>
              <th className="py-1.5 text-right font-normal">結餘</th>
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.userId} className="border-b border-rule/60">
                <td className="py-1.5">{m.displayName}</td>
                <td className="amount py-1.5 text-right">
                  {formatAmount(m.paid, units)}
                </td>
                <td className="amount py-1.5 text-right">
                  {formatAmount(m.share, units)}
                </td>
                <td
                  className={cn(
                    'amount py-1.5 text-right',
                    m.balance > 0
                      ? 'text-positive'
                      : m.balance < 0
                        ? 'amount-negative'
                        : 'text-muted-foreground',
                  )}
                >
                  {formatAmount(m.balance, units)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-sm">
          {transfers.length === 0 ? (
            <span className="text-muted-foreground">已經結清。</span>
          ) : (
            <>
              <span className="text-muted-foreground">要結清：</span>
              {transfers.map((x, i) => (
                <span key={`${x.from}-${x.to}`}>
                  {i > 0 && '；'}
                  {name(x.from)} 付給 {name(x.to)}{' '}
                  <span className="amount">
                    {formatAmount(x.amount, units)}
                  </span>
                </span>
              ))}
            </>
          )}
        </p>
      </section>

      <section className="mt-10">
        <h2 className="text-sm font-semibold text-muted-foreground">
          分帳（{data.expenses.length} 筆）
        </h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b border-rule">
              <th className="py-1.5 font-normal">日期</th>
              <th className="py-1.5 font-normal">內容</th>
              <th className="py-1.5 font-normal">誰付</th>
              <th className="py-1.5 font-normal">分給</th>
              <th className="py-1.5 text-right font-normal">金額</th>
            </tr>
          </thead>
          <tbody>
            {data.expenses.map((x) => (
              <tr key={x.id} className="border-b border-rule/60 align-top">
                <td className="py-1.5 font-mono text-xs whitespace-nowrap tabular-nums">
                  {x.date}
                </td>
                <td className="py-1.5">
                  {x.kind === 'settlement' ? (
                    <span className="text-muted-foreground">還款</span>
                  ) : (
                    // Whom it was paid to and what it was (ADR-162).
                    [x.payee, x.description].filter(Boolean).join('・')
                  )}
                </td>
                <td className="py-1.5">
                  {x.payers.map((p) => name(p.userId)).join('、')}
                </td>
                <td className="py-1.5 text-muted-foreground">
                  {x.shares
                    .filter((s) => s.amount !== 0)
                    .map(
                      (s) =>
                        `${name(s.userId)} ${formatAmount(s.amount, units)}`,
                    )
                    .join('、')}
                </td>
                <td className="amount py-1.5 text-right">
                  {formatAmount(x.total, units)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  )
}
