import { Link } from '@tanstack/react-router'
import { PlusIcon, UserPlusIcon, UsersIcon } from 'lucide-react'
import { useState } from 'react'
import { usePhoneFrame } from '#/components/phone/context'
import {
  BarButton,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
  RowText,
  rowClass,
} from '#/components/phone/page'
import { NewFriendSheet, NewGroupSheet } from '#/components/phone/party-sheets'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { MenuSheet } from '#/components/phone/sheets'
import { useParties } from '#/components/phone/splitting-data'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { homeBudget } from '#/lib/budget'
import { formatAmount } from '#/lib/money'
import {
  balanceOf,
  budgetOptions,
  expenseCount,
  groupInviteOf,
  registered,
  requestDetail,
  requestOf,
} from '#/lib/splitting'
import { cn } from '#/lib/utils'
import type { Parties } from '#/components/phone/splitting-data'
import type { PartyRow } from '#/lib/splitting'

/**
 * 分帳 on the phone (ADR-156, ADR-181, ADR-234): what is waiting for an
 * answer, where the user stands with everyone, then the groups and friends;
 * the ones that still owe something first, a tap opening their expenses.
 */
export function PhoneSplitting() {
  const { budgets } = usePhoneFrame()
  const parties = useParties()
  const [adding, setAdding] = useState<'menu' | 'friend' | 'group' | null>(null)
  const [past, setPast] = useState(false)
  const minorUnits = homeBudget(budgets)?.minorUnits ?? 0
  const money = (n: number) => formatAmount(n, minorUnits)
  const { rows } = parties

  /** Those with a balance first, the largest first; the settled as they were. */
  const byBalance = (list: Array<PartyRow>) =>
    list.toSorted((a, b) => Math.abs(balanceOf(b)) - Math.abs(balanceOf(a)))
  const groups = rows.filter((r) => r.kind === 'group')
  const using = byBalance(groups.filter((g) => !g.archived))
  const archived = groups.filter((g) => g.archived)
  const friends = byBalance(rows.filter((r) => r.kind === 'friend'))
  const requests = rows.filter((r) => r.kind === 'request')
  const all = [...groups, ...friends].map(balanceOf)
  const owed = all.reduce((s, n) => s + Math.max(0, n), 0)
  const owing = all.reduce((s, n) => s - Math.min(0, n), 0)

  return (
    <PhonePage
      title="分帳"
      hint="和朋友或群組一起付的花費記在這裡。你的份會記進帳本的類別，往來帳戶記著誰欠誰多少；別人記的分帳會在明細裡等你確認。"
      actions={
        <BarButton label="加朋友或群組" onClick={() => setAdding('menu')}>
          <UserPlusIcon />
        </BarButton>
      }
      header={
        (owed > 0 || owing > 0) && (
          <dl className="grid grid-cols-2 px-4 pb-3">
            <div>
              <dt className="text-xs text-muted-foreground">別人欠我</dt>
              <dd
                className={cn('amount text-xl', owed > 0 && 'amount-positive')}
              >
                {money(owed)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">我欠別人</dt>
              <dd
                className={cn('amount text-xl', owing > 0 && 'amount-negative')}
              >
                {money(owing)}
              </dd>
            </div>
          </dl>
        )
      }
    >
      {parties.failed ? (
        <PageError error={parties.failed} />
      ) : !parties.ready ? (
        <LoadingRows />
      ) : budgets.length === 0 ? (
        <Empty
          action={
            <Button asChild className="h-11">
              <Link to="/setup">建立帳本</Link>
            </Button>
          }
        >
          分帳要記到帳本裡，先建立一本。
        </Empty>
      ) : (
        <>
          {requests.map((r) => (
            <Request
              key={r.id}
              parties={parties}
              row={r}
              minorUnits={minorUnits}
            />
          ))}
          {using.length > 0 && (
            <section>
              <ListHeading>群組</ListHeading>
              {using.map((g) => (
                <PartyLink key={g.id} row={g} money={money} />
              ))}
            </section>
          )}
          {friends.length > 0 && (
            <section>
              <ListHeading>朋友</ListHeading>
              {friends.map((f) => (
                <PartyLink key={f.id} row={f} money={money} />
              ))}
            </section>
          )}
          {using.length + friends.length === 0 && (
            <Empty
              action={
                <div className="flex gap-3">
                  <Button className="h-11" onClick={() => setAdding('friend')}>
                    <PlusIcon />
                    加朋友
                  </Button>
                  <Button
                    variant="outline"
                    className="h-11"
                    onClick={() => setAdding('group')}
                  >
                    <PlusIcon />
                    新增群組
                  </Button>
                </div>
              }
            >
              還沒有朋友或群組。打個名字就能開始，對方不用先註冊。
            </Empty>
          )}
          {archived.length > 0 && (
            <section>
              {past ? (
                <>
                  <ListHeading>已封存</ListHeading>
                  {archived.map((g) => (
                    <PartyLink key={g.id} row={g} money={money} />
                  ))}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setPast(true)}
                  className="h-14 w-full text-sm text-muted-foreground active:bg-accent"
                >
                  看 {archived.length} 個已封存的群組
                </button>
              )}
            </section>
          )}
        </>
      )}

      <MenuSheet
        open={adding === 'menu'}
        onOpenChange={(o) => setAdding(o ? 'menu' : null)}
        title="新增"
        items={[
          {
            key: 'friend',
            label: '加朋友',
            icon: <UserPlusIcon />,
            detail: '兩個人的分帳',
            onSelect: () => setAdding('friend'),
          },
          {
            key: 'group',
            label: '新增群組',
            icon: <UsersIcon />,
            detail: '室友、一趟旅行，三個人以上一起分',
            onSelect: () => setAdding('group'),
          },
        ]}
      />
      <NewFriendSheet
        parties={parties}
        open={adding === 'friend'}
        onOpenChange={(o) => setAdding(o ? 'friend' : null)}
      />
      <NewGroupSheet
        parties={parties}
        open={adding === 'group'}
        onOpenChange={(o) => setAdding(o ? 'group' : null)}
      />
    </PhonePage>
  )
}

/** A friend or group: how many expenses, and who owes whom. */
function PartyLink({
  row,
  money,
}: {
  row: PartyRow
  money: (n: number) => string
}) {
  const group = row.kind === 'group'
  const count = expenseCount(row)
  const detail = [
    group ? `${row.members.length + 1} 人` : null,
    count > 0 ? `${count} 筆` : '還沒有分帳',
    !group && !registered(row) ? '還沒有帳號' : null,
  ]
    .filter(Boolean)
    .join('，')
  return (
    <Link
      to={group ? '/groups/$groupId' : '/friends/$friendId'}
      params={{ groupId: row.id, friendId: row.id }}
      className={cn(rowClass, 'min-h-15')}
    >
      <RowText
        label={row.name}
        detail={detail}
        value={<Owes balance={balanceOf(row)} money={money} />}
      />
    </Link>
  )
}

/** What one friend or group owes the user (positive) or is owed. */
function Owes({
  balance,
  money,
}: {
  balance: number
  money: (n: number) => string
}) {
  if (balance === 0) return '已結清'
  return (
    <span className="flex flex-col items-end">
      <span className="text-xs">{balance > 0 ? '欠我' : '我欠'}</span>
      <span
        className={cn(
          'amount text-base leading-tight',
          balance > 0 ? 'amount-positive' : 'amount-negative',
        )}
      >
        {money(Math.abs(balance))}
      </span>
    </span>
  )
}

/** A friend request or group invite (ADR-139, ADR-220), answered here. */
function Request({
  parties,
  row,
  minorUnits,
}: {
  parties: Parties
  row: PartyRow
  minorUnits: number
}) {
  const [choosing, setChoosing] = useState(false)
  const group = groupInviteOf(row)
  const incoming = group !== null || requestOf(row)?.incoming === true
  const options = budgetOptions(row, parties.budgets)

  async function answer(patch: Partial<PartyRow>, done: string) {
    const result = await parties.change(row.id, patch)
    if (result.error !== null) return say(result.error, 'error')
    say(done)
  }

  function accept() {
    if (!group) return void answer({ accepted: true }, `和${row.name}成為朋友`)
    if (options.length > 1) return setChoosing(true)
    join(options[0]?.id)
  }

  function join(budgetId: string | undefined) {
    if (!budgetId)
      return say(
        `要有一本${group?.currency ?? ''}的帳本才能加入，先在「更多」建立`,
        'error',
      )
    void answer({ accepted: true, budgetId }, `已加入「${row.name}」`)
  }

  return (
    <div className="space-y-3 border-b border-rule bg-kraft/8 px-4 py-3">
      <p className="text-sm leading-relaxed">
        {requestDetail(row, minorUnits)}
      </p>
      <div className="flex gap-2">
        {incoming && (
          <Button
            className="h-11 flex-1"
            disabled={parties.busy}
            onClick={accept}
          >
            {group ? '加入' : '接受'}
          </Button>
        )}
        {group && group.expenseCount > 0 && (
          <Button asChild variant="outline" className="h-11 flex-1">
            <Link to="/groups/$groupId" params={{ groupId: group.groupId }}>
              先看分帳
            </Link>
          </Button>
        )}
        <Button
          variant={incoming ? 'ghost' : 'outline'}
          className="h-11 flex-1"
          disabled={parties.busy}
          onClick={() =>
            void answer(
              { deleted: true },
              incoming ? '已拒絕邀請' : '已收回邀請',
            )
          }
        >
          {incoming ? '拒絕' : '收回邀請'}
        </Button>
      </div>
      <PickerSheet
        open={choosing}
        onOpenChange={setChoosing}
        title="記在哪個帳本"
        description="你在這個群組的份會記進選的帳本。"
        options={() => options.map((b) => ({ id: b.id, label: b.name }))}
        onPick={join}
      />
    </div>
  )
}
