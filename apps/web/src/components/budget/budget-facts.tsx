import { Link } from '@tanstack/react-router'
import { CheckIcon, TriangleAlertIcon } from 'lucide-react'
import { Amount } from '#/components/amount'
import { StateTally } from '#/components/budget/envelope-state'
import { InboxNotice } from '#/components/budget/inbox-notice'
import type { Schemas } from '#/lib/api'
import type { Account } from '#/lib/budget'
import type { EnvelopeState } from '#/lib/budget-month'

type Summary = Schemas['BudgetSummary']

export interface Facts {
  budgetId: string
  minorUnits: number
  /** The first month on screen (`本月`, `2027 年 1 月`). */
  month: string
  /** The money not allocated yet, as the page's buffer leaves it. */
  pool: number
  /** What the month came to; left out while several are on screen, whose own columns say it. */
  totals: {
    income: number
    allocated: number
    activity: number
    target: number
  } | null
  counts: Record<EnvelopeState, number>
  summary: Summary
  /** The cards with something to pay. */
  cards: Array<Account>
  /** What the schedules move in the next 30 days. */
  coming: { count: number; out: number; in: number }
}

const targetHint = '每個預算的基本額加上它涵蓋的排程；:fill 照目標分配'
const cardsHint = '刷卡時已經從預算扣掉，錢留在預算內帳戶裡等著繳卡費'
const comingHint = '接下來 30 天還沒入帳的排程（暫停的、只在帳戶間移動的不算）'
const checkHint = '預算內帳戶的錢不是在資金池，就是在某個預算裡'

/**
 * What the budget comes to, beside its lines (ADR-236): the pool as a sum
 * down to the accounts, the month, the envelopes to look after and what is
 * about to leave the bank. Beside, so the lines start at the top of the page.
 */
export function BudgetSide({ facts }: { facts: Facts }) {
  const { summary: s, minorUnits: mu, totals, month } = facts
  return (
    <aside
      aria-label="預算概況"
      className="flex w-72 shrink-0 flex-col gap-6 overflow-y-auto pb-2 text-sm"
    >
      <InboxNotice budgetId={facts.budgetId} />
      <section>
        <h2 className="text-muted-foreground">資金池（還沒分配）</h2>
        <p className="text-3xl leading-tight">
          <Amount value={facts.pool} minorUnits={mu} />
        </p>
        {facts.pool < 0 && <PoolShort />}
      </section>
      {totals && (
        <Part title={month}>
          <Row label="收入">
            <Amount value={totals.income} minorUnits={mu} />
          </Row>
          <Row label="分配">
            <Amount value={totals.allocated} minorUnits={mu} />
          </Row>
          <Row label="花費">
            {/* Spending is ink; red is for overspent (ADR-197). */}
            <Amount
              value={totals.activity}
              minorUnits={mu}
              className="text-foreground"
            />
          </Row>
          {totals.target > 0 && (
            <Row label="目標" title={targetHint}>
              <Amount value={totals.target} minorUnits={mu} />
            </Row>
          )}
        </Part>
      )}
      <section>
        <PartTitle>{month}的預算</PartTitle>
        <StateTally counts={facts.counts} className="mt-1.5" />
      </section>
      {facts.cards.length > 0 && (
        <Part title="信用卡待繳" hint={cardsHint}>
          {facts.cards.map((c) => (
            <Row
              key={c.id}
              label={<CardLink budgetId={facts.budgetId} card={c} />}
            >
              <Amount value={-c.balance} minorUnits={mu} />
            </Row>
          ))}
        </Part>
      )}
      {facts.coming.count > 0 && (
        <Part
          title={
            <SchedulesLink budgetId={facts.budgetId}>
              接下來 30 天的排程
            </SchedulesLink>
          }
          hint={comingHint}
        >
          <Row label="支出">
            <Amount value={facts.coming.out} minorUnits={mu} />
          </Row>
          {facts.coming.in > 0 && (
            <Row label="收入">
              <Amount value={facts.coming.in} minorUnits={mu} />
            </Row>
          )}
        </Part>
      )}
      <Part title="現在的錢在哪" hint={checkHint}>
        <Row label="資金池">
          <Amount value={s.pool} minorUnits={mu} />
        </Row>
        <Row label="所有預算">
          <Amount value={s.envelopeBalance} minorUnits={mu} />
        </Row>
        <div className="mt-1 border-t border-rule pt-1">
          <Row
            label={
              <span className="flex items-center gap-1.5">
                預算內帳戶
                <Balanced summary={s} />
              </span>
            }
          >
            <Amount value={s.onBudgetBalance} minorUnits={mu} />
          </Row>
        </div>
      </Part>
    </aside>
  )
}

/** The same above the lines, where the page has no room beside them. */
export function BudgetTop({ facts }: { facts: Facts }) {
  const { summary: s, minorUnits: mu, totals } = facts
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-sm text-muted-foreground">
      <InboxNotice budgetId={facts.budgetId} />
      {totals && (
        <p>
          收入 <Amount value={totals.income} minorUnits={mu} />
          {' · '}分配 <Amount value={totals.allocated} minorUnits={mu} />
          {' · '}花費{' '}
          <Amount
            value={totals.activity}
            minorUnits={mu}
            className="text-foreground"
          />
          {totals.target > 0 && (
            <span title={targetHint}>
              {' · '}目標 <Amount value={totals.target} minorUnits={mu} />
            </span>
          )}
        </p>
      )}
      <StateTally counts={facts.counts} />
      {facts.cards.length > 0 && (
        <p title={cardsHint}>
          信用卡待繳{' '}
          {facts.cards.map((c, i) => (
            <span key={c.id}>
              {i > 0 && '、'}
              <CardLink budgetId={facts.budgetId} card={c} />{' '}
              <Amount value={-c.balance} minorUnits={mu} />
            </span>
          ))}
        </p>
      )}
      {facts.coming.count > 0 && (
        <p title={comingHint}>
          <SchedulesLink budgetId={facts.budgetId}>30 天內的排程</SchedulesLink>{' '}
          支出 <Amount value={facts.coming.out} minorUnits={mu} />
          {facts.coming.in > 0 && (
            <>
              、收入 <Amount value={facts.coming.in} minorUnits={mu} />
            </>
          )}
        </p>
      )}
      <p className="flex items-center gap-1.5" title={checkHint}>
        <Balanced summary={s} />
        <span>
          預算內帳戶 <Amount value={s.onBudgetBalance} minorUnits={mu} /> ＝
          資金池 <Amount value={s.pool} minorUnits={mu} /> ＋ 所有預算{' '}
          <Amount value={s.envelopeBalance} minorUnits={mu} />
        </span>
      </p>
    </div>
  )
}

/** Said under a pool below zero. */
export function PoolShort() {
  return (
    <p className="text-sm text-destructive">
      分配的比收入多：從預算退回一些到資金池
    </p>
  )
}

function Balanced({ summary: s }: { summary: Summary }) {
  return s.onBudgetBalance === s.pool + s.envelopeBalance ? (
    <CheckIcon className="size-4 text-positive" aria-label="對得上" />
  ) : (
    <TriangleAlertIcon
      className="size-4 text-destructive"
      aria-label="對不上"
    />
  )
}

function CardLink({ budgetId, card }: { budgetId: string; card: Account }) {
  return (
    <Link
      to="/b/$budgetId/accounts/$accountId"
      params={{ budgetId, accountId: card.id }}
      className="text-foreground underline-offset-4 hover:underline"
    >
      {card.name}
    </Link>
  )
}

function SchedulesLink({
  budgetId,
  children,
}: {
  budgetId: string
  children: React.ReactNode
}) {
  return (
    <Link
      to="/b/$budgetId/schedules"
      params={{ budgetId }}
      className="text-foreground underline-offset-4 hover:underline"
    >
      {children}
    </Link>
  )
}

function PartTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="border-b border-rule pb-1 font-semibold">{children}</h2>
}

function Part({
  title,
  hint,
  children,
}: {
  title: React.ReactNode
  hint?: string
  children: React.ReactNode
}) {
  return (
    <section title={hint}>
      <PartTitle>{title}</PartTitle>
      <dl className="mt-1.5 flex flex-col gap-1">{children}</dl>
    </section>
  )
}

function Row({
  label,
  title,
  children,
}: {
  label: React.ReactNode
  title?: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-baseline justify-between gap-4" title={title}>
      <dt className="min-w-0 truncate text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}
