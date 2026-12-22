import { useNavigate } from '@tanstack/react-router'
import {
  ArchiveIcon,
  LinkIcon,
  PlusIcon,
  UserPlusIcon,
  XIcon,
} from 'lucide-react'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  FieldButton,
  FieldGroup,
  FieldInput,
  FieldSwitch,
  FormError,
  Segmented,
} from '#/components/phone/fields'
import { LinkSheet } from '#/components/phone/link-sheet'
import { RowText, rowClass } from '#/components/phone/page'
import { PickerSheet, SearchField } from '#/components/phone/picker-sheet'
import { ConfirmSheet, TextSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { formatAmount } from '#/lib/money'
import {
  applyMemberPick,
  becomesBlocked,
  becomesChoices,
  becomesPatch,
  becomesText,
  budgetOptions,
  budgetText,
  deleteBlocked,
  dropMember,
  editBlocked,
  inviteBlocked,
  inviteUrl,
  memberBalance,
  memberKindBlocked,
  memberName,
  memberOptions,
  memberPending,
  mergesOf,
  mine,
  newPartyRow,
  openInvite,
  openShare,
  partyPatch,
  policyLabels,
  registered,
  shareBlocked,
  shareUrl,
  takeMember,
  uninviteLine,
  unshareLine,
} from '#/lib/splitting'
import { cn } from '#/lib/utils'
import type { Parties } from '#/components/phone/splitting-data'
import type { EditPolicy, MemberPick, PartyRow } from '#/lib/splitting'

/** What the lines' reasons say without naming the grid's keys. */
const plain = (reason: string) =>
  reason
    .replace(/；可以改成封存（x）/, '；可以改成封存')
    .replace(/：新增一行輸入 @帳號 送朋友邀請/, '：到「加朋友」用帳號邀請')
    .replace(/（[^）]*(:w|按 [a-z])[^）]*）/g, '')

/** Says what a save did, or why not; whether it was saved. */
async function tell(
  saving: ReturnType<Parties['change']>,
  done: string,
): Promise<boolean> {
  const result = await saving
  if (result.error !== null) {
    say(plain(result.error), 'error')
    return false
  }
  say(done)
  return true
}

// ---------- links (ADR-132, ADR-134)

/** What a link to register as someone, or to read a splitting, is and does. */
const linkWords = {
  invite: {
    label: '邀請連結',
    make: '產生連結',
    description: (name: string) =>
      `對方打開連結註冊後，就是這裡的「${name}」，之前的分帳都會接上。`,
    revoke: '作廢這條連結',
    revoked: '連結已作廢',
    text: (name: string) => `${name}，用這條連結加入 Factual 看我們的分帳`,
  },
  share: {
    label: '分享連結',
    make: '產生連結',
    description: (name: string) =>
      `拿到連結的人不用註冊，就能看到「${name}」的分帳和裡面每個人的名字；看不到你的帳本，也不能修改。`,
    revoke: '停止分享',
    revoked: '已停止分享',
    text: (name: string) => `「${name}」的分帳`,
  },
} as const

/** The line of a link: made with a tap, then shown to copy, send or revoke. */
function LinkField({
  parties,
  row,
  what,
}: {
  parties: Parties
  row: PartyRow
  what: 'invite' | 'share'
}) {
  const words = linkWords[what]
  const [open, setOpen] = useState(false)
  /** Made here, when the server cannot show it again (no encryption key). */
  const [made, setMade] = useState<string | null>(null)
  const saved = what === 'invite' ? openInvite(row) : openShare(row)
  const token = saved?.token ?? made
  const url = token
    ? what === 'invite'
      ? inviteUrl(window.location.origin, token)
      : shareUrl(window.location.origin, token)
    : ''
  const until =
    saved && 'expiresAt' in saved
      ? new Date(saved.expiresAt).toLocaleDateString('zh-TW', {
          month: 'numeric',
          day: 'numeric',
        })
      : ''

  async function show() {
    if (saved && token) return setOpen(true)
    const id = crypto.randomUUID()
    const result = await parties.change(row.id, {
      [what]: { id, action: 'new' },
    })
    if (result.error !== null) return say(plain(result.error), 'error')
    setMade(result.links.get(id) ?? null)
    setOpen(true)
  }

  return (
    <>
      <FieldButton
        icon={<LinkIcon />}
        label={words.label}
        value={saved ? (until ? `${until} 前有效` : '分享中') : ''}
        placeholder={words.make}
        disabled={parties.busy}
        onClick={() => void show()}
      />
      <LinkSheet
        open={open && url !== ''}
        onOpenChange={setOpen}
        title={words.label}
        description={words.description(row.name)}
        url={url}
        shareText={words.text(row.name)}
      >
        <Button
          variant="ghost"
          className="h-11 w-full text-destructive"
          disabled={parties.busy}
          onClick={() => {
            const patch =
              what === 'invite' ? uninviteLine(row) : unshareLine(row)
            void tell(parties.change(row.id, patch), words.revoked).then(
              (ok) => {
                if (ok) setOpen(false)
              },
            )
          }}
        >
          {words.revoke}
        </Button>
      </LinkSheet>
    </>
  )
}

// ---------- someone without an account (ADR-132, ADR-153, ADR-193)

/** A person's own settings: the name, the link to claim it, who they are. */
function PersonFields({ parties, row }: { parties: Parties; row: PartyRow }) {
  const [asking, setAsking] = useState<'name' | 'becomes' | null>(null)
  /** The setting to confirm: what moves cannot be moved back. */
  const [merge, setMerge] = useState<Partial<PartyRow> | null>(null)
  const own = !registered(row) && mine(row)
  const { rows } = parties
  const becomes = becomesBlocked(row) === null
  const merged = merge
    ? mergesOf(rows.map((r) => (r.id === row.id ? { ...r, ...merge } : r)))
    : []

  function setTo(text: string) {
    const patch = becomesPatch(row, text, rows)
    if (typeof patch === 'string') return say(patch, 'error')
    if (patch.becomes) return setMerge(patch)
    void tell(parties.change(row.id, patch), '已取消設定')
  }

  if (!own) return null
  return (
    <>
      <FieldButton
        label="名字"
        value={row.name}
        disabled={parties.busy}
        onClick={() => setAsking('name')}
      />
      {inviteBlocked(row) === null && (
        <LinkField parties={parties} row={row} what="invite" />
      )}
      {becomes && (
        <FieldButton
          icon={<UserPlusIcon />}
          label="他其實是"
          value={becomesText(row, rows)}
          placeholder="已經有帳號的人"
          disabled={parties.busy}
          onClick={() => setAsking('becomes')}
        />
      )}
      <TextSheet
        open={asking === 'name'}
        onOpenChange={(o) => setAsking(o ? 'name' : null)}
        title="名字"
        initial={row.name}
        maxLength={64}
        doneLabel="儲存"
        busy={parties.busy}
        onDone={async (text) => {
          const patch = partyPatch('name', text)
          const result = await parties.change(row.id, patch)
          if (result.error !== null) return plain(result.error)
          say('名字已儲存')
        }}
      />
      <PickerSheet
        open={asking === 'becomes'}
        onOpenChange={(o) => setAsking(o ? 'becomes' : null)}
        title={`${row.name}其實是誰`}
        description="輸入對方的 @帳號，或選你記過的另一位朋友，把兩位合成一位。"
        searchPlaceholder="@帳號"
        autoFocus
        options={(query) => {
          const q = query.trim().toLowerCase()
          const others = becomesChoices(row, rows)
            .filter((r) => !q || r.name.toLowerCase().includes(q))
            .map((r) => ({ id: r.name.trim(), label: r.name }))
          return row.becomes && !q
            ? [{ id: '', label: '取消設定' }, ...others]
            : others
        }}
        fresh={(query) => {
          const name = query.trim()
          return /^@\S+$/.test(name) ? name : null
        }}
        onPick={setTo}
        onFresh={setTo}
      />
      <ConfirmSheet
        open={merge !== null}
        onOpenChange={(o) => {
          if (!o) setMerge(null)
        }}
        title={merged[0]?.text ?? ''}
        confirmLabel="設定"
        destructive={false}
        busy={parties.busy}
        onConfirm={() => {
          if (!merge) return
          void tell(parties.change(row.id, merge), '已設定').then((ok) => {
            if (ok) setMerge(null)
          })
        }}
      >
        「{row.name}
        」的分帳會移給對方：已經是朋友的直接移過去，還不是的先送朋友邀請，群組裡的位置在對方加入群組後移過去。移過去的不能復原。
      </ConfirmSheet>
    </>
  )
}

/** Which budget the user's side is recorded in (ADR-129), when there is a choice. */
function BudgetField({ parties, row }: { parties: Parties; row: PartyRow }) {
  const [open, setOpen] = useState(false)
  const options = budgetOptions(row, parties.budgets)
  if (options.length < 2) return null
  return (
    <>
      <FieldButton
        label="記在帳本"
        value={budgetText(row, parties.budgets)}
        disabled={parties.busy}
        onClick={() => setOpen(true)}
      />
      <PickerSheet
        open={open}
        onOpenChange={setOpen}
        title="記在哪個帳本"
        description="已經記過的分帳會以目前的往來金額移過去。"
        selected={row.budgetId}
        options={() => options.map((b) => ({ id: b.id, label: b.name }))}
        onPick={(budgetId) =>
          void tell(parties.change(row.id, { budgetId }), '帳本已更換')
        }
      />
    </>
  )
}

/** Deletes a friend or group, or says why it cannot be. */
function DeleteLine({
  parties,
  row,
  what,
  onDeleted,
}: {
  parties: Parties
  row: PartyRow
  what: string
  onDeleted: () => void
}) {
  const [open, setOpen] = useState(false)
  const blocked = deleteBlocked(row, parties.rows)
  return (
    <div className="px-4 pt-4 pb-4">
      <Button
        variant="ghost"
        className="h-11 w-full text-destructive"
        disabled={parties.busy || blocked !== null}
        onClick={() => setOpen(true)}
      >
        刪除{what}
      </Button>
      {blocked && (
        <p className="text-center text-xs text-muted-foreground">
          {plain(blocked)}
        </p>
      )}
      <ConfirmSheet
        open={open}
        onOpenChange={setOpen}
        title={`刪除「${row.name}」？`}
        confirmLabel="刪除"
        busy={parties.busy}
        onConfirm={() =>
          void tell(parties.change(row.id, { deleted: true }), '已刪除').then(
            (ok) => {
              if (!ok) return
              setOpen(false)
              onDeleted()
            },
          )
        }
      >
        刪除後不能復原。
      </ConfirmSheet>
    </div>
  )
}

// ---------- a friend

/** A friend's settings (ADR-234), each saved as it is changed. */
export function FriendSheet({
  parties,
  id,
  open,
  onOpenChange,
  onDeleted,
}: {
  parties: Parties
  id: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted: () => void
}) {
  const row = parties.rows.find((r) => r.id === id && r.kind === 'friend')
  return (
    <BottomSheet
      open={open && row !== undefined}
      onOpenChange={onOpenChange}
      title={row?.name ?? ''}
      description={
        row && !registered(row)
          ? '還沒有帳號，這些分帳只有你看得到。'
          : undefined
      }
    >
      {row && (
        <>
          <FieldGroup>
            <PersonFields parties={parties} row={row} />
            <BudgetField parties={parties} row={row} />
            {editBlocked(row, parties.me) === null && (
              <FieldSwitch
                label="對方可以改我記的分帳"
                checked={row.allowEdits}
                disabled={parties.busy}
                onChange={(allowEdits) =>
                  void tell(
                    parties.change(row.id, { allowEdits }),
                    allowEdits ? `${row.name}可以改了` : '只有你能改',
                  )
                }
              />
            )}
            {shareBlocked(row, parties.me) === null && (
              <LinkField parties={parties} row={row} what="share" />
            )}
          </FieldGroup>
          <DeleteLine
            parties={parties}
            row={row}
            what="朋友"
            onDeleted={onDeleted}
          />
        </>
      )}
    </BottomSheet>
  )
}

/** Adds a friend by name, or asks someone who has an account (ADR-139). */
export function NewFriendSheet({
  parties,
  open,
  onOpenChange,
}: {
  parties: Parties
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title="加朋友" focus>
      {open && (
        <NewFriend parties={parties} onClose={() => onOpenChange(false)} />
      )}
    </BottomSheet>
  )
}

function NewFriend({
  parties,
  onClose,
}: {
  parties: Parties
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [has, setHas] = useState<'no' | 'yes'>('no')
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')

  async function add() {
    const typed = text.trim()
    const name = has === 'yes' ? `@${typed.replace(/^@/, '')}` : typed
    const id = crypto.randomUUID()
    const result = await parties.save([
      ...parties.rows,
      { ...newPartyRow(id, 'friend'), name },
    ])
    if (result.error !== null) return setProblem(plain(result.error))
    onClose()
    if (has === 'yes') return say(`已邀請 ${name}，等對方接受`)
    say(`已新增${name}`)
    void navigate({ to: '/friends/$friendId', params: { friendId: id } })
  }

  return (
    <form
      className="space-y-3 pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        void add()
      }}
    >
      <Segmented
        label="對方有沒有帳號"
        className="mx-4"
        value={has}
        options={[
          { value: 'no', label: '還沒有帳號' },
          { value: 'yes', label: '已經有帳號' },
        ]}
        onChange={(v) => {
          setHas(v)
          setProblem('')
        }}
      />
      <div className="border-t border-rule">
        <FieldInput
          label={has === 'yes' ? '對方的帳號' : '名字'}
          placeholder={has === 'yes' ? '登入用的帳號' : '例如 阿明'}
          value={text}
          maxLength={64}
          autoCapitalize={has === 'yes' ? 'none' : undefined}
          enterKeyHint="done"
          onChange={(e) => {
            setText(e.target.value)
            setProblem('')
          }}
        />
      </div>
      <p className="px-4 text-xs leading-relaxed text-muted-foreground">
        {has === 'yes'
          ? '對方接受後，兩邊都看得到你們的分帳。'
          : '先記帳沒關係，只有你看得到；之後可以傳連結請對方註冊。'}
      </p>
      <FormError>{problem}</FormError>
      <div className="px-4">
        <Button
          type="submit"
          className="h-12 w-full text-base"
          disabled={parties.busy || !text.trim()}
        >
          {parties.busy ? '儲存中…' : has === 'yes' ? '送出邀請' : '新增'}
        </Button>
      </div>
    </form>
  )
}

// ---------- a group

/** Picks a group's members: the friends, and names typed that become members. */
function MembersSheet({
  parties,
  group,
  initial,
  open,
  onOpenChange,
  onDone,
}: {
  parties: Parties
  group: PartyRow
  initial: MemberPick
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: (pick: MemberPick) => void | Promise<void>
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="成員"
      description="選朋友，或打名字加人。有帳號的朋友會收到邀請。"
      size="tall"
      bodyClassName="flex flex-col"
    >
      {open && (
        <Members
          parties={parties}
          group={group}
          initial={initial}
          onDone={onDone}
        />
      )}
    </BottomSheet>
  )
}

function Members({
  parties,
  group,
  initial,
  onDone,
}: {
  parties: Parties
  group: PartyRow
  initial: MemberPick
  onDone: (pick: MemberPick) => void | Promise<void>
}) {
  const [pick, setPick] = useState(initial)
  const [query, setQuery] = useState('')
  const options = memberOptions(parties.rows, group, pick, query)

  function take(option: (typeof options)[number]) {
    setPick(takeMember(pick, option, () => crypto.randomUUID()))
    setQuery('')
  }

  return (
    <>
      <div className="sticky top-0 z-20 space-y-2 bg-card pb-2">
        <div className="flex flex-wrap gap-2 px-4">
          <span className="flex h-9 items-center rounded-full bg-muted px-3 text-sm">
            我
          </span>
          {pick.members.map((id) => {
            const name = memberName(parties.rows, group, id, pick.added)
            return (
              <button
                key={id}
                type="button"
                aria-label={`移除${name}`}
                onClick={() => {
                  const next = dropMember(pick, group, id, parties.rows)
                  if (typeof next === 'string') say(next, 'error')
                  else setPick(next)
                }}
                className="flex h-9 max-w-48 items-center gap-1 rounded-full border border-kraft/60 bg-kraft/15 pr-2 pl-3 text-sm active:bg-accent"
              >
                <span className="truncate">{name}</span>
                <XIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            )
          })}
        </div>
        <div className="px-4">
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="名字"
            onEnter={() => {
              if (query.trim() && options[0]) take(options[0])
            }}
          />
        </div>
      </div>
      <ul className="flex-1">
        {options.map((o) => (
          <li key={o.value}>
            <button type="button" onClick={() => take(o)} className={rowClass}>
              <RowText icon={<PlusIcon />} label={o.label} detail={o.hint} />
            </button>
          </li>
        ))}
        {options.length === 0 && (
          <li className="px-4 py-8 text-center text-sm text-muted-foreground">
            {query ? '這個人已經在群組裡了' : '打名字就能加人'}
          </li>
        )}
      </ul>
      <div className="sticky bottom-0 border-t border-rule bg-card px-4 py-3">
        <Button
          className="h-12 w-full text-base"
          disabled={parties.busy || pick.members.length === 0}
          onClick={() => void onDone(pick)}
        >
          {parties.busy ? '儲存中…' : `完成，共 ${pick.members.length + 1} 人`}
        </Button>
      </div>
    </>
  )
}

/** Adds a group: its name and who is in it. */
export function NewGroupSheet({
  parties,
  open,
  onOpenChange,
}: {
  parties: Parties
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title="新增群組" focus>
      {open && (
        <NewGroup parties={parties} onClose={() => onOpenChange(false)} />
      )}
    </BottomSheet>
  )
}

function NewGroup({
  parties,
  onClose,
}: {
  parties: Parties
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [row, setRow] = useState(() =>
    newPartyRow(crypto.randomUUID(), 'group'),
  )
  const [pick, setPick] = useState<MemberPick>({ members: [], added: [] })
  const [asking, setAsking] = useState<'members' | 'budget' | null>(null)
  const [problem, setProblem] = useState('')
  const options = budgetOptions(row, parties.budgets)

  async function add() {
    const next = applyMemberPick([...parties.rows, row], row.id, pick)
    if (typeof next === 'string') return setProblem(next)
    const result = await parties.save(next)
    if (result.error !== null) return setProblem(plain(result.error))
    onClose()
    say(`已新增「${row.name.trim()}」`)
    void navigate({ to: '/groups/$groupId', params: { groupId: row.id } })
  }

  return (
    <form
      className="pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        void add()
      }}
    >
      <FieldGroup>
        <FieldInput
          label="名稱"
          placeholder="例如 花蓮三天兩夜"
          value={row.name}
          maxLength={64}
          enterKeyHint="done"
          onChange={(e) => {
            setRow({ ...row, name: e.target.value })
            setProblem('')
          }}
        />
        <FieldButton
          label="成員"
          placeholder="選朋友或打名字"
          value={
            pick.members.length > 0
              ? pick.members
                  .map((id) => memberName(parties.rows, row, id, pick.added))
                  .join('、')
              : ''
          }
          onClick={() => setAsking('members')}
        />
        {options.length > 1 && (
          <FieldButton
            label="記在帳本"
            value={budgetText(row, parties.budgets)}
            onClick={() => setAsking('budget')}
          />
        )}
      </FieldGroup>
      <FormError>{problem}</FormError>
      <div className="px-4 pt-2">
        <Button
          type="submit"
          className="h-12 w-full text-base"
          disabled={parties.busy || !row.name.trim()}
        >
          {parties.busy ? '儲存中…' : '新增群組'}
        </Button>
      </div>
      <MembersSheet
        parties={parties}
        group={row}
        initial={pick}
        open={asking === 'members'}
        onOpenChange={(o) => setAsking(o ? 'members' : null)}
        onDone={(p) => {
          setPick(p)
          setProblem('')
          setAsking(null)
        }}
      />
      <PickerSheet
        open={asking === 'budget'}
        onOpenChange={(o) => setAsking(o ? 'budget' : null)}
        title="記在哪個帳本"
        selected={
          row.budgetId ?? parties.budgets.find((b) => b.isDefault)?.id ?? null
        }
        options={() => options.map((b) => ({ id: b.id, label: b.name }))}
        onPick={(budgetId) => setRow({ ...row, budgetId })}
      />
    </form>
  )
}

/** A group's settings and members (ADR-234), each saved as it is changed. */
export function GroupSheet({
  parties,
  id,
  minorUnits,
  open,
  onOpenChange,
  onDeleted,
}: {
  parties: Parties
  id: string
  minorUnits: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted: () => void
}) {
  const row = parties.rows.find((r) => r.id === id && r.kind === 'group')
  const [asking, setAsking] = useState<'name' | 'members' | 'rule' | null>(null)
  const [member, setMember] = useState<string | null>(null)
  if (!row) return null
  // Its admin changes the group; the others only see it (ADR-128).
  const admin = editBlocked(row, parties.me) === null

  function setMembers(pick: MemberPick) {
    const next = applyMemberPick(parties.rows, id, pick)
    if (typeof next === 'string') return say(next, 'error')
    return parties.save(next).then((result) => {
      if (result.error !== null) return say(plain(result.error), 'error')
      setAsking(null)
      say('成員已儲存')
    })
  }

  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="群組設定"
      description={admin ? undefined : '只有群組的管理者能改名稱和成員。'}
      size="tall"
    >
      <FieldGroup>
        <FieldButton
          label="名稱"
          value={row.name}
          disabled={!admin || parties.busy}
          onClick={() => setAsking('name')}
        />
        <BudgetField parties={parties} row={row} />
        <FieldButton
          label="誰可以改分帳"
          value={policyLabels[row.editPolicy]}
          disabled={!admin || parties.busy}
          onClick={() => setAsking('rule')}
        />
        {shareBlocked(row, parties.me) === null && (
          <LinkField parties={parties} row={row} what="share" />
        )}
      </FieldGroup>

      <FieldGroup title={`成員，連你共 ${row.members.length + 1} 人`}>
        {row.members.map((m) => {
          const person = parties.rows.find((r) => r.id === m)
          const balance = memberBalance(parties.rows, { group: id, user: m })
          const pending = memberPending(row, m)
          return (
            <button
              key={m}
              type="button"
              onClick={() => setMember(m)}
              className={rowClass}
            >
              <RowText
                label={memberName(parties.rows, row, m)}
                detail={
                  pending
                    ? '邀請中'
                    : person && !registered(person)
                      ? '還沒有帳號'
                      : undefined
                }
                value={
                  balance === 0 ? undefined : (
                    <span
                      className={cn(
                        'amount',
                        balance > 0 ? 'amount-positive' : 'amount-negative',
                      )}
                    >
                      {formatAmount(balance, minorUnits)}
                    </span>
                  )
                }
                chevron
              />
            </button>
          )
        })}
        {admin && (
          <button
            type="button"
            onClick={() => setAsking('members')}
            className={rowClass}
          >
            <RowText icon={<PlusIcon />} label="加成員" />
          </button>
        )}
      </FieldGroup>

      {admin && (
        <div className="px-4 pt-4">
          <Button
            variant="outline"
            className="h-11 w-full"
            disabled={parties.busy}
            onClick={() =>
              void tell(
                parties.change(id, { archived: !row.archived }),
                row.archived ? '已取消封存' : '已封存',
              )
            }
          >
            <ArchiveIcon />
            {row.archived ? '取消封存' : '封存群組'}
          </Button>
        </div>
      )}
      {admin && (
        <DeleteLine
          parties={parties}
          row={row}
          what="群組"
          onDeleted={onDeleted}
        />
      )}

      <TextSheet
        open={asking === 'name'}
        onOpenChange={(o) => setAsking(o ? 'name' : null)}
        title="群組名稱"
        initial={row.name}
        maxLength={64}
        doneLabel="儲存"
        busy={parties.busy}
        onDone={async (text) => {
          const result = await parties.change(id, partyPatch('name', text))
          if (result.error !== null) return plain(result.error)
          say('名稱已儲存')
        }}
      />
      <PickerSheet
        open={asking === 'rule'}
        onOpenChange={(o) => setAsking(o ? 'rule' : null)}
        title="誰可以改分帳"
        selected={row.editPolicy}
        options={() =>
          (Object.keys(policyLabels) as Array<EditPolicy>).map((k) => ({
            id: k,
            label: policyLabels[k],
          }))
        }
        onPick={(k) =>
          void tell(
            parties.change(id, { editPolicy: k as EditPolicy }),
            '已儲存',
          )
        }
      />
      <MembersSheet
        parties={parties}
        group={row}
        initial={{ members: row.members, added: [] }}
        open={asking === 'members'}
        onOpenChange={(o) => setAsking(o ? 'members' : null)}
        onDone={setMembers}
      />
      <MemberSheet
        parties={parties}
        group={row}
        id={member}
        admin={admin}
        onClose={() => setMember(null)}
      />
    </BottomSheet>
  )
}

/** One member: their own settings, whether they are also a friend, leaving. */
function MemberSheet({
  parties,
  group,
  id,
  admin,
  onClose,
}: {
  parties: Parties
  group: PartyRow
  id: string | null
  admin: boolean
  onClose: () => void
}) {
  const row = parties.rows.find((r) => r.id === id)
  const own = row ? mine(row) && !registered(row) : false
  return (
    <BottomSheet
      open={id !== null && row !== undefined}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={row?.name ?? ''}
      description={
        row && !own
          ? registered(row)
            ? '有自己的帳號，名字由對方自己改。'
            : '由新增他的人改名字和邀請。'
          : undefined
      }
    >
      {row && (
        <>
          <FieldGroup>
            <PersonFields parties={parties} row={row} />
            {own && (
              <FieldSwitch
                label="也是我的朋友"
                detail="列在分帳的朋友裡，可以兩個人單獨分帳。"
                checked={row.kind === 'friend'}
                disabled={parties.busy || memberKindBlocked(row) !== null}
                onChange={(on) =>
                  void tell(
                    parties.change(row.id, { kind: on ? 'friend' : 'person' }),
                    on ? '已加到朋友' : '只留在群組裡',
                  )
                }
              />
            )}
          </FieldGroup>
          {admin && (
            <div className="px-4 pt-2 pb-4">
              <Button
                variant="ghost"
                className="h-11 w-full text-destructive"
                disabled={parties.busy}
                onClick={() => {
                  const pick = dropMember(
                    { members: group.members, added: [] },
                    group,
                    row.id,
                    parties.rows,
                  )
                  if (typeof pick === 'string') return say(pick, 'error')
                  void tell(
                    parties.change(group.id, { members: pick.members }),
                    `已把${row.name}移出群組`,
                  ).then((ok) => {
                    if (ok) onClose()
                  })
                }}
              >
                移出群組
              </Button>
            </div>
          )}
        </>
      )}
    </BottomSheet>
  )
}
