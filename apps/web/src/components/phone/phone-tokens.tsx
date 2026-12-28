import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { tokensQuery } from '#/components/connector/tokens-query'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { usePhoneFrame } from '#/components/phone/context'
import { FieldButton, FieldGroup, FieldSwitch } from '#/components/phone/fields'
import { LinkSheet } from '#/components/phone/link-sheet'
import { LoadingRows, PageError, RowButton } from '#/components/phone/page'
import { OFFLINE } from '#/components/phone/saving'
import { ConfirmSheet, TextSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import {
  isOAuthLine,
  newTokenLine,
  phoneHeader,
  tokenAccessText,
  tokenBatch,
  tokenCellText,
  tokenExamples,
  tokenLines,
  tokenProblem,
  tokenProblemMessages,
} from '#/lib/connector'
import type { TokenLine, TokenPurpose } from '#/lib/connector'

/** What the MCP page and the 手機通知 page say differently. */
const words: Record<
  TokenPurpose,
  {
    title: string
    note: string
    add: string
    ask: string
    /** Where a new token is pasted. */
    paste: string
    revoke: string
  }
> = {
  connector: {
    title: '已連接',
    note: '不支援 OAuth 的工具，才需要自己建立權杖。',
    add: '建立權杖',
    ask: '給哪個工具用',
    paste: '貼到工具的標頭 Authorization: Bearer 後面',
    revoke: '這個工具馬上就不能再讀寫你的帳本；要用的話得重新連接。',
  },
  phone: {
    title: '在傳通知的手機',
    note: '這裡的權杖只能傳通知，不能讀你的帳本。',
    add: '建立權杖',
    ask: '哪一支手機',
    paste: '貼到 MacroDroid 的 HTTP Request，標頭 Authorization 的值',
    revoke: '這支手機馬上就不能再傳通知；要用的話得建立新的權杖。',
  },
}

/** When a phone last sent something. */
const lastSent = (line: TokenLine) =>
  line.base?.lastUsedAt ? `上次傳來 ${tokenCellText(line, 'used')}` : '還沒傳過'

/**
 * The caller's tokens for one purpose on the phone (ADR-234, ADR-241), each
 * change saved at once: a tap renames one, switches what it may do or
 * revokes it, and a new one is shown once. `children` go above them, once
 * they are loaded.
 */
export function PhoneTokens({
  purpose,
  children,
}: {
  purpose: TokenPurpose
  children: React.ReactNode
}) {
  const { user } = usePhoneFrame()
  const queryClient = useQueryClient()
  const tokens = useQuery(tokensQuery(user.id))
  const [open, setOpen] = useState<string | null>(null)
  const [asking, setAsking] = useState<'new' | 'name' | 'revoke' | null>(null)
  const [made, setMade] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lines = tokenLines(tokens.data ?? [], purpose)
  const line = lines.find((l) => l.id === open)
  const w = words[purpose]

  /** Saves one line; what went wrong, or null. */
  async function save(next: TokenLine): Promise<string | null> {
    const why = tokenProblem(next)
    if (why) return why
    setBusy(true)
    try {
      const { data, error, response } = await api.POST('/me/tokens/batch', {
        body: tokenBatch([next]),
      })
      if (response.status === 422 && error && 'errors' in error) {
        const code = error.errors.at(0)?.code ?? ''
        return tokenProblemMessages[code] ?? errorCodeMessage(code)
      }
      if (!data) return apiErrorMessage(error)
      setMade(data.created.at(0)?.token ?? null)
      await queryClient.invalidateQueries({
        queryKey: tokensQuery(user.id).queryKey,
      })
      return null
    } catch {
      return OFFLINE
    } finally {
      setBusy(false)
    }
  }

  if (tokens.isError) return <PageError error={tokens.error} />
  if (!tokens.data) return <LoadingRows rows={4} />
  return (
    <>
      {children}
      <FieldGroup title={w.title} note={w.note}>
        {lines.map((l) => (
          <RowButton
            key={l.id}
            label={l.name}
            detail={
              purpose === 'phone'
                ? lastSent(l)
                : `${isOAuthLine(l) ? l.base?.client : '權杖'}，上次使用 ${tokenCellText(l, 'used')}`
            }
            value={purpose === 'phone' ? undefined : tokenAccessText(l.write)}
            chevron
            onClick={() => setOpen(l.id)}
          />
        ))}
        <RowButton
          icon={<PlusIcon />}
          label={w.add}
          disabled={busy}
          onClick={() => setAsking('new')}
        />
      </FieldGroup>

      <BottomSheet
        open={line !== undefined}
        onOpenChange={(o) => {
          if (!o) setOpen(null)
        }}
        title={line?.name ?? ''}
        description={
          line &&
          `${tokenCellText(line, 'created')} 建立，${purpose === 'phone' ? lastSent(line) : `上次使用 ${tokenCellText(line, 'used')}`}`
        }
      >
        {line && (
          <>
            <FieldGroup>
              <FieldButton
                label="名稱"
                value={line.name}
                disabled={busy}
                onClick={() => setAsking('name')}
              />
              {purpose === 'connector' && (
                <FieldSwitch
                  label="可以記帳"
                  detail="關掉後只能讀取，不能新增或修改。"
                  checked={line.write}
                  disabled={busy}
                  onChange={(write) =>
                    void save({ ...line, write }).then((error) =>
                      say(
                        error ?? tokenAccessText(write),
                        error ? 'error' : 'info',
                      ),
                    )
                  }
                />
              )}
            </FieldGroup>
            <div className="px-4 pt-2 pb-4">
              <Button
                variant="ghost"
                className="h-11 w-full text-destructive"
                disabled={busy}
                onClick={() => setAsking('revoke')}
              >
                撤銷
              </Button>
            </div>
          </>
        )}
      </BottomSheet>
      <TextSheet
        open={asking === 'new'}
        onOpenChange={(o) => setAsking(o ? 'new' : null)}
        title={w.ask}
        initial=""
        placeholder={`例如 ${tokenExamples[purpose]}`}
        maxLength={200}
        doneLabel="建立權杖"
        busy={busy}
        onDone={async (name) =>
          (await save({
            ...newTokenLine(crypto.randomUUID(), purpose),
            name,
          })) ?? undefined
        }
      />
      <TextSheet
        open={asking === 'name' && line !== undefined}
        onOpenChange={(o) => setAsking(o ? 'name' : null)}
        title="名稱"
        initial={line?.name ?? ''}
        maxLength={200}
        doneLabel="儲存"
        busy={busy}
        onDone={async (name) => {
          if (!line) return
          const error = await save({ ...line, name })
          if (error) return error
          say('名稱已儲存')
        }}
      />
      <ConfirmSheet
        open={asking === 'revoke' && line !== undefined}
        onOpenChange={(o) => setAsking(o ? 'revoke' : null)}
        title={`撤銷「${line?.name ?? ''}」？`}
        confirmLabel="撤銷"
        busy={busy}
        onConfirm={() => {
          if (!line) return
          void save({ ...line, deleted: true }).then((error) => {
            say(error ?? '已撤銷', error ? 'error' : 'info')
            if (error) return
            setAsking(null)
            setOpen(null)
          })
        }}
      >
        {w.revoke}
      </ConfirmSheet>
      <LinkSheet
        open={made !== null}
        onOpenChange={(o) => {
          if (!o) setMade(null)
        }}
        title="新的權杖"
        description={`只會顯示這一次。${w.paste}，不要給別人。`}
        url={made ? (purpose === 'phone' ? phoneHeader(made) : made) : ''}
        what="權杖"
      />
    </>
  )
}
