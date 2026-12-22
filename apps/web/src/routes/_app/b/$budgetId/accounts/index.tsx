import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { AccountGrid } from '#/components/accounts/account-grid'
import { Amount } from '#/components/amount'
import { AlignStep } from '#/components/loans/loan-dialog'
import { PageTitle } from '#/components/page-title'
import { PhoneAccounts } from '#/components/phone/phone-accounts'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountsQuery,
  categoriesQuery,
  loanQuery,
  splittingKind,
  summaryQuery,
} from '#/lib/budget'
import { checkGap } from '#/lib/loan'
import { useKeymap, useStandardMode } from '#/lib/preferences'
import type { Account, Budget } from '#/lib/budget'
import type { LoanDetails } from '#/lib/loan'

export const Route = createFileRoute('/_app/b/$budgetId/accounts/')({
  staticData: { crumb: '帳戶', wide: true, phone: true },
  component: AccountsPage,
})

/** Below 768px the accounts are a page of its own (ADR-234). */
function AccountsPage() {
  const { budget } = Route.useRouteContext()
  return useIsMobile() ? <PhoneAccounts budget={budget} /> : <DesktopAccounts />
}

// The accounts (ADR-108): a grid edited from the keyboard like the budget,
// schedules and goals pages, saved with :w. Friend accounts come and go
// with their friends (ADR-106) and are left out.
function DesktopAccounts() {
  const { budget } = Route.useRouteContext()
  const accounts = useQuery(accountsQuery(budget.id))
  const summary = useQuery(summaryQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const queryClient = useQueryClient()
  const keymap = useKeymap()
  const standard = useStandardMode()
  /** A loan whose saved terms disagree with what its account owes. */
  const [align, setAlign] = useState<{
    account: Account
    loan: LoanDetails
  } | null>(null)

  if (accounts.isError) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(accounts.error)}
      </p>
    )
  }
  if (!accounts.data) {
    return <p className="text-sm text-muted-foreground">載入中…</p>
  }
  const mine = accounts.data.filter((a) => !splittingKind(a.kind))
  const friends = accounts.data.length - mine.length

  async function reload() {
    await queryClient.invalidateQueries({
      queryKey: summaryQuery(budget.id).queryKey,
    })
    await queryClient.invalidateQueries({
      queryKey: ['budget-month', budget.id],
    })
    const fresh = await queryClient.fetchQuery({
      ...accountsQuery(budget.id),
      staleTime: 0,
    })
    return fresh.filter((a) => !splittingKind(a.kind))
  }

  // Saved terms the account disagrees with are offered to align (ADR-098).
  async function checkLoans(ids: Array<string>) {
    for (const id of ids) {
      const loan = await queryClient.fetchQuery({
        ...loanQuery(budget.id, id),
        staleTime: 0,
      })
      const list = await queryClient.fetchQuery(accountsQuery(budget.id))
      const account = list.find((a) => a.id === id)
      if (loan && account && checkGap(loan.check) !== 0) {
        setAlign({ account, loan })
        return
      }
    }
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-2 border-b pb-4">
        <div className="min-w-0">
          <PageTitle
            title="帳戶"
            hint={
              <>
                {standard
                  ? '點格子改名或設定、點名稱前的箭頭展開貸款條件和卡片設定、Alt-↑↓ 調整順序，右鍵關閉或刪除；改完就自動儲存。'
                  : 'o 新增、i 改名或設定、za 展開貸款條件、ddp 調整順序、x 關閉，:w 儲存。'}
                {friends > 0 &&
                  ` 另有 ${friends} 個和朋友的往來帳戶，在分帳頁記錄。`}
              </>
            }
          />
          {budget.role !== 'owner' && (
            <p className="text-sm text-muted-foreground">
              只有帳本的擁有者能修改帳戶。
            </p>
          )}
        </div>
        {summary.data && (
          <dl className="flex gap-6 text-sm">
            <Total label="資金池" value={summary.data.pool} budget={budget} />
            <Total
              label="預算內"
              value={summary.data.onBudgetBalance}
              budget={budget}
            />
            <Total
              label="預算外"
              value={summary.data.offBudgetBalance}
              budget={budget}
            />
          </dl>
        )}
      </div>
      <AccountGrid
        budgetId={budget.id}
        minorUnits={budget.minorUnits}
        accounts={mine}
        keymap={keymap}
        reload={reload}
        categories={categories.data ?? []}
        onLoansSaved={(ids) => void checkLoans(ids)}
      />
      {align && (
        <AlignStep
          budget={budget}
          account={align.account}
          loan={align.loan}
          onDone={() => {
            setAlign(null)
            void reload()
          }}
        />
      )}
    </div>
  )
}

function Total({
  label,
  value,
  budget,
}: {
  label: string
  value: number
  budget: Budget
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        <Amount value={value} minorUnits={budget.minorUnits} />
      </dd>
    </div>
  )
}
