import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ListIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { FieldButton, FieldGroup } from '#/components/phone/fields'
import {
  Chips,
  Empty,
  LoadingRows,
  PageError,
  PhonePage,
  RowButton,
} from '#/components/phone/page'
import { PickerSheet, SearchField } from '#/components/phone/picker-sheet'
import { OFFLINE, problemText } from '#/components/phone/saving'
import { ConfirmSheet, TextSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { categoriesQuery, payeesQuery } from '#/lib/budget'
import { companyShort } from '#/lib/invoices'
import {
  MAX_PAYEE_NAME,
  isPayeeChanged,
  kindChoices,
  kindGuessed,
  kindLabels,
  mergeInto,
  payeeBatch,
  payeeFacts,
  payeeLines,
  payeeProblemMessages,
  renamePayee,
  setKind,
  toggleDeleted,
  toggleForgotten,
} from '#/lib/payees'
import { parseQuery, payeeMatcher, queryWord } from '#/lib/query'
import { categoryRefs, rank } from '#/lib/register'
import type { Budget } from '#/lib/budget'
import type { PayeeLine } from '#/lib/payees'
import type { CategoryRef } from '#/lib/register'

type Shown = 'all' | 'business' | 'person' | 'unused'

/** What the lines' reasons say without naming the grid's keys and columns. */
const plain = (reason: string) =>
  reason
    .replace(
      /：要(併到別的名稱|合併的話)，?在「合併到」填它?.*$/,
      '，可以改用「合併到」',
    )
    .replace(/；要刪除用 dd/, '')

/**
 * 收付款對象 on the phone (ADR-069, ADR-225, ADR-234): searched, and tidied
 * one at a time: renamed, merged into the spelling that stays, or deleted
 * when nothing uses it, over the payees page's lines and batch.
 */
export function PhonePayees({
  budget,
  q,
  onFilter,
}: {
  budget: Budget
  q: string
  onFilter: (q: string) => void
}) {
  const payees = useQuery(payeesQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const [text, setText] = useState(q)
  const [shown, setShown] = useState<Shown>('all')
  const [open, setOpen] = useState<string | null>(null)
  const failed = [payees, categories].find((x) => x.isError)
  const refs = categoryRefs(categories.data ?? [])
  const lines = payeeLines(payees.data ?? [])

  // The register's own queries (ADR-194); one half typed keeps nothing out.
  const parsed = text.trim() ? parseQuery(text) : null
  const read =
    parsed && !('error' in parsed) ? payeeMatcher(parsed, refs) : null
  const match = read && !('error' in read) ? read : null
  const kindOf = (l: PayeeLine) => l.kind ?? l.base.kindGuess
  const list = lines
    .filter((l) =>
      shown === 'all'
        ? true
        : shown === 'unused'
          ? l.base.transactionCount === 0
          : kindOf(l) === shown,
    )
    .filter((l) => !match || match(payeeFacts(l)))
    .toSorted((a, b) => b.base.transactionCount - a.base.transactionCount)
  const unused = lines.filter((l) => l.base.transactionCount === 0).length

  return (
    <PhonePage
      title="收付款對象"
      back={{ to: '/more' }}
      hint="記帳時打新的名稱就會建立。同一家店有幾種寫法時，點開不要的那個，選「合併到」要留下的名稱，交易、排程和發票公司會一起移過去。"
      header={
        lines.length > 0 && (
          <div className="space-y-2 pb-3">
            <SearchField
              className="mx-4"
              value={text}
              onChange={(t) => {
                setText(t)
                if (!t) onFilter('')
              }}
              onEnter={() => {
                onFilter(text.trim())
                if (document.activeElement instanceof HTMLElement)
                  document.activeElement.blur()
              }}
              placeholder="名稱、公司或統編"
            />
            <Chips
              className="px-4"
              label="看哪些"
              value={shown}
              onChange={setShown}
              options={[
                { value: 'all', label: '全部' },
                { value: 'business', label: '店家' },
                { value: 'person', label: '使用者' },
                ...(unused > 0
                  ? [
                      {
                        value: 'unused' as const,
                        label: `沒有交易 ${unused}`,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        )
      }
    >
      {failed ? (
        <PageError error={failed.error} />
      ) : !payees.data || !categories.data ? (
        <LoadingRows />
      ) : (
        <>
          <ul>
            {list.map((l) => (
              <li key={l.id}>
                <RowButton
                  onClick={() => setOpen(l.id)}
                  label={l.name}
                  detail={
                    [
                      l.base.lastCategoryId
                        ? refs.get(l.base.lastCategoryId)?.path
                        : null,
                      l.base.sellers
                        .map((s) => companyShort(s.name))
                        .join('、') || null,
                    ]
                      .filter(Boolean)
                      .join('，') || undefined
                  }
                  value={
                    l.base.transactionCount > 0
                      ? `${l.base.transactionCount} 筆`
                      : '沒有交易'
                  }
                />
              </li>
            ))}
          </ul>
          {list.length === 0 && (
            <Empty>
              {lines.length === 0
                ? '還沒有收付款對象。記帳時打的店名會列在這裡。'
                : '沒有符合的收付款對象。'}
            </Empty>
          )}
        </>
      )}
      <PayeeSheet
        budget={budget}
        lines={lines}
        id={open}
        refs={refs}
        onClose={() => setOpen(null)}
      />
    </PhonePage>
  )
}

function PayeeSheet({
  budget,
  lines,
  id,
  refs,
  onClose,
}: {
  budget: Budget
  lines: Array<PayeeLine>
  id: string | null
  refs: Map<string, CategoryRef>
  onClose: () => void
}) {
  const line = lines.find((l) => l.id === id)
  // The last one stays while the sheet slides out.
  const [kept, setKept] = useState(line)
  if (line && kept !== line && JSON.stringify(kept) !== JSON.stringify(line))
    setKept(line)
  const now = line ?? kept
  return (
    <BottomSheet
      open={line !== undefined}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={now?.name ?? ''}
      description={
        now?.base.lastCategoryId
          ? `上次記在${refs.get(now.base.lastCategoryId)?.path ?? ''}`
          : undefined
      }
    >
      {now && (
        <OnePayee
          key={now.id}
          budget={budget}
          line={now}
          lines={lines}
          onClose={onClose}
        />
      )}
    </BottomSheet>
  )
}

function OnePayee({
  budget,
  line,
  lines,
  onClose,
}: {
  budget: Budget
  line: PayeeLine
  lines: Array<PayeeLine>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState<'name' | 'kind' | 'merge' | null>(null)
  const [target, setTarget] = useState<PayeeLine | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const readOnly = budget.role === 'viewer'

  /** Saves the lines as changed; why not, or null once saved. */
  async function save(
    next: Array<PayeeLine> | string,
    done: string,
  ): Promise<string | null> {
    if (typeof next === 'string') return plain(next)
    if (!next.some(isPayeeChanged)) return null
    setBusy(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/payees/batch',
        {
          params: { path: { budgetId: budget.id } },
          body: payeeBatch(next),
        },
      )
      if (response.status === 422 && error && 'errors' in error)
        return plain(problemText(error.errors.at(0), payeeProblemMessages))
      if (!data) return apiErrorMessage(error)
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: payeesQuery(budget.id).queryKey,
        }),
        // Registers show payee names.
        queryClient.invalidateQueries({ queryKey: ['register', budget.id] }),
      ])
      say(done)
      return null
    } catch {
      return OFFLINE
    } finally {
      setBusy(false)
    }
  }

  /** Saved with the outcome said below; whether it was. */
  async function run(next: Array<PayeeLine> | string, done: string) {
    const error = await save(next, done)
    if (error) say(error, 'error')
    return error === null
  }

  const unused = line.base.transactionCount === 0

  return (
    <>
      <FieldGroup>
        <FieldButton
          label="名稱"
          value={line.name}
          disabled={readOnly || busy}
          onClick={() => setAsking('name')}
        />
        <FieldButton
          label="類型"
          value={
            kindLabels[line.kind ?? line.base.kindGuess] +
            (kindGuessed(line) ? '（自動判斷）' : '')
          }
          disabled={readOnly || busy}
          onClick={() => setAsking('kind')}
        />
        {!readOnly && lines.length > 1 && (
          <FieldButton
            label="合併到"
            placeholder="選要留下的名稱"
            disabled={busy}
            onClick={() => setAsking('merge')}
          />
        )}
      </FieldGroup>
      {line.base.sellers.length > 0 && (
        <FieldGroup
          title="發票公司"
          note="這些公司的發票會猜這個名稱。猜錯的可以拿掉。"
        >
          {line.base.sellers.map((s) => (
            <div
              key={s.taxId}
              className="flex min-h-13 items-center gap-3 border-b border-rule pl-4"
            >
              <span className="min-w-0 flex-1 truncate">
                {companyShort(s.name)}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                {s.taxId}
              </span>
              <button
                type="button"
                aria-label={`拿掉${companyShort(s.name)}`}
                disabled={readOnly || busy}
                onClick={() =>
                  void run(
                    toggleForgotten(lines, line.id, [s.taxId]),
                    '這家公司的發票不再猜這個名稱',
                  )
                }
                className="flex size-12 items-center justify-center text-muted-foreground active:bg-accent disabled:opacity-40"
              >
                <XIcon className="size-4.5" />
              </button>
            </div>
          ))}
        </FieldGroup>
      )}
      <div className="space-y-2 px-4 pt-3 pb-4">
        {!unused && (
          <Button asChild variant="outline" className="h-12 w-full text-base">
            <Link
              to="/b/$budgetId/accounts/$accountId"
              params={{ budgetId: budget.id, accountId: 'all' }}
              search={{ q: queryWord('payee', line.name) }}
            >
              <ListIcon />看 {line.base.transactionCount} 筆交易
            </Link>
          </Button>
        )}
        {!readOnly && unused && (
          <Button
            variant="ghost"
            className="h-11 w-full text-destructive"
            disabled={busy}
            onClick={() => setDeleting(true)}
          >
            刪除
          </Button>
        )}
      </div>

      <TextSheet
        open={asking === 'name'}
        onOpenChange={(o) => setAsking(o ? 'name' : null)}
        title="名稱"
        initial={line.name}
        maxLength={MAX_PAYEE_NAME}
        doneLabel="儲存"
        busy={busy}
        onDone={async (text) =>
          (await save(renamePayee(lines, line.id, text), '名稱已儲存')) ??
          undefined
        }
      />
      <PickerSheet
        open={asking === 'kind'}
        onOpenChange={(o) => setAsking(o ? 'kind' : null)}
        title="類型"
        selected={line.kind ? kindLabels[line.kind] : '自動'}
        options={() =>
          kindChoices.map((k) => ({ id: k.text, label: k.text, hint: k.hint }))
        }
        onPick={(text) =>
          void run(setKind(lines, [line.id], text), '類型已儲存')
        }
      />
      <PickerSheet
        open={asking === 'merge'}
        onOpenChange={(o) => setAsking(o ? 'merge' : null)}
        title="合併到"
        description={`「${line.name}」會不見，它的交易都改成選的名稱。`}
        searchPlaceholder="名稱"
        options={(query) =>
          rank(
            lines
              .filter((l) => l.id !== line.id)
              .toSorted(
                (a, b) => b.base.transactionCount - a.base.transactionCount,
              ),
            query,
            (l) => l.name,
          ).map((l) => ({
            id: l.id,
            label: l.name,
            hint: `${l.base.transactionCount} 筆`,
          }))
        }
        onPick={(to) => setTarget(lines.find((l) => l.id === to) ?? null)}
      />
      <ConfirmSheet
        open={target !== null}
        onOpenChange={(o) => {
          if (!o) setTarget(null)
        }}
        title={`合併到「${target?.name ?? ''}」？`}
        confirmLabel="合併"
        destructive={false}
        busy={busy}
        onConfirm={() => {
          if (!target) return
          void run(
            mergeInto(lines, [line.id], target.id),
            `已合併到「${target.name}」`,
          ).then((ok) => {
            if (!ok) return
            setTarget(null)
            onClose()
          })
        }}
      >
        「{line.name}」的 {line.base.transactionCount}{' '}
        筆交易、排程和發票公司都會改成「{target?.name}」，不能復原。
      </ConfirmSheet>
      <ConfirmSheet
        open={deleting}
        onOpenChange={setDeleting}
        title={`刪除「${line.name}」？`}
        confirmLabel="刪除"
        busy={busy}
        onConfirm={() => {
          const next = toggleDeleted(lines, [line.id])
          if (next.reason) return say(plain(next.reason), 'error')
          void run(next.lines, '已刪除').then((ok) => {
            if (ok) onClose()
          })
        }}
      >
        它沒有任何交易，刪除後不影響帳本。
      </ConfirmSheet>
    </>
  )
}
