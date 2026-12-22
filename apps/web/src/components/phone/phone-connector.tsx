import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CopyIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { tokensQuery } from '#/components/connector/tokens-query'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { usePhoneFrame } from '#/components/phone/context'
import { FieldButton, FieldGroup, FieldSwitch } from '#/components/phone/fields'
import { LinkSheet } from '#/components/phone/link-sheet'
import {
  LoadingRows,
  PageError,
  PhonePage,
  RowButton,
} from '#/components/phone/page'
import { OFFLINE } from '#/components/phone/saving'
import { ConfirmSheet, TextSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import {
  isOAuthLine,
  mcpUrl,
  newTokenLine,
  tokenAccessText,
  tokenBatch,
  tokenCellText,
  tokenLines,
  tokenProblem,
  tokenProblemMessages,
} from '#/lib/connector'
import type { TokenLine } from '#/lib/connector'

/**
 * The MCP page on the phone (ADR-190, ADR-234): the address to paste into
 * the Claude app, and what is connected; what each may do is a switch, and
 * a new token is shown once.
 */
export function PhoneConnector() {
  const { user } = usePhoneFrame()
  const queryClient = useQueryClient()
  const tokens = useQuery(tokensQuery(user.id))
  const [open, setOpen] = useState<string | null>(null)
  const [asking, setAsking] = useState<'new' | 'name' | 'revoke' | null>(null)
  const [made, setMade] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const url = mcpUrl(window.location.origin)
  const lines = tokenLines(tokens.data ?? [])
  const line = lines.find((l) => l.id === open)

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

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      say('已複製網址')
    } catch {
      say('複製不了，請長按網址自己選取', 'error')
    }
  }

  return (
    <PhonePage
      title="連接 Claude（MCP）"
      back={{ to: '/more' }}
      hint="讓支援 MCP 的 AI 工具讀取你的帳本，也可以幫你記帳、分配預算、管理排程和記分帳。可以隨時改成只能讀取，或撤銷。"
    >
      {tokens.isError ? (
        <PageError error={tokens.error} />
      ) : !tokens.data ? (
        <LoadingRows rows={4} />
      ) : (
        <>
          <section className="space-y-3 border-b border-rule px-4 py-4">
            <p className="text-sm leading-relaxed text-muted-foreground">
              在 Claude App
              打開「設定」的「連接器」，新增自訂連接器，貼上這個網址，再按允許就連好了。ChatGPT
              要先開啟開發者模式，驗證方式選 OAuth。
            </p>
            <p className="rounded-lg bg-muted px-3 py-3 font-mono text-sm break-all select-all">
              {url}
            </p>
            <Button
              className="h-12 w-full text-base"
              onClick={() => void copy()}
            >
              <CopyIcon />
              複製網址
            </Button>
          </section>
          <FieldGroup
            title="已連接"
            note="不支援 OAuth 的工具，才需要自己建立權杖。"
          >
            {lines.map((l) => (
              <RowButton
                key={l.id}
                label={l.name}
                detail={`${isOAuthLine(l) ? l.base?.client : '權杖'}，上次使用 ${tokenCellText(l, 'used')}`}
                value={tokenAccessText(l.write)}
                chevron
                onClick={() => setOpen(l.id)}
              />
            ))}
            <RowButton
              icon={<PlusIcon />}
              label="建立權杖"
              disabled={busy}
              onClick={() => setAsking('new')}
            />
          </FieldGroup>
        </>
      )}

      <BottomSheet
        open={line !== undefined}
        onOpenChange={(o) => {
          if (!o) setOpen(null)
        }}
        title={line?.name ?? ''}
        description={
          line &&
          `${tokenCellText(line, 'created')} 建立，上次使用 ${tokenCellText(line, 'used')}`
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
        title="給哪個工具用"
        initial=""
        placeholder="例如 Claude Code"
        maxLength={200}
        doneLabel="建立權杖"
        busy={busy}
        onDone={async (name) =>
          (await save({ ...newTokenLine(crypto.randomUUID()), name })) ??
          undefined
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
        這個工具馬上就不能再讀寫你的帳本；要用的話得重新連接。
      </ConfirmSheet>
      <LinkSheet
        open={made !== null}
        onOpenChange={(o) => {
          if (!o) setMade(null)
        }}
        title="新的權杖"
        description="只會顯示這一次。貼到工具的標頭 Authorization: Bearer 後面，不要給別人。"
        url={made ?? ''}
        what="權杖"
      />
    </PhonePage>
  )
}
