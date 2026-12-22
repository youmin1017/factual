import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCwIcon } from 'lucide-react'
import { useState } from 'react'
import { FieldButton, FieldGroup, FieldInput } from '#/components/phone/fields'
import {
  LoadingRows,
  PageError,
  PhonePage,
  RowButton,
} from '#/components/phone/page'
import { OFFLINE, plainDay } from '#/components/phone/saving'
import { ConfirmSheet, DateSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { invoiceSourceQuery } from '#/lib/budget'
import { sourceText } from '#/lib/invoices'
import { isoDate } from '#/lib/register'
import { cn } from '#/lib/utils'
import type { InvoiceSource } from '#/lib/invoices'

/** The key to 發票存摺 on the phone (ADR-210, ADR-234), typed and never shown again. */
export function PhoneInvoiceKey() {
  const source = useQuery(invoiceSourceQuery())
  return (
    <PhonePage
      title="發票存摺"
      back={{ to: '/more' }}
      hint="Factual 會在背景取得這一期（和還沒結清的上一期）載具上的電子發票，其他期在「發票」頁打開時才取得。金鑰只用來讀發票，加密保存，不會再顯示。"
    >
      {source.isError ? (
        <PageError error={source.error} />
      ) : !source.data ? (
        <LoadingRows rows={3} />
      ) : (
        // The day saved is what the form starts from.
        <KeyForm key={source.data.expiresOn ?? ''} source={source.data} />
      )}
    </PhonePage>
  )
}

function KeyForm({ source }: { source: InvoiceSource }) {
  const queryClient = useQueryClient()
  const today = isoDate(new Date())
  const [key, setKey] = useState('')
  const [expiresOn, setExpiresOn] = useState(source.expiresOn ?? '')
  const [asking, setAsking] = useState<'date' | 'remove' | null>(null)
  const [busy, setBusy] = useState(false)
  const [text, tone] = sourceText(source, new Date())
  const connected = source.status !== 'none'
  const changed = key.trim() !== '' || expiresOn !== (source.expiresOn ?? '')

  /** Runs a request and loads what it changed; whether it worked. */
  async function run(send: () => Promise<{ error?: unknown }>, done: string) {
    setBusy(true)
    try {
      const { error } = await send()
      if (error) {
        say(apiErrorMessage(error), 'error')
        return false
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: invoiceSourceQuery().queryKey,
        }),
        // Every budget's 發票 page reads the source and the invoices.
        queryClient.invalidateQueries({
          queryKey: ['get', '/budgets/{budgetId}/invoices'],
        }),
      ])
      say(done)
      return true
    } catch {
      say(OFFLINE, 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    const typed = key.trim()
    if (!typed && !connected) return say('請貼上發票存摺的金鑰', 'error')
    const ok = await run(
      () =>
        api.PUT('/invoice-source', {
          body: {
            ...(typed ? { key: typed } : {}),
            expiresOn: expiresOn || null,
          },
        }),
      typed ? '已連結，取得了這一期的發票' : '已儲存',
    )
    if (ok) setKey('')
  }

  return (
    <>
      <div className="space-y-2 px-4 py-4 text-sm leading-relaxed">
        <p
          className={cn(
            'text-base',
            tone === 'error' ? 'text-destructive' : 'text-foreground',
          )}
        >
          {text}
          {connected && `，共 ${source.invoices} 張發票`}
        </p>
        {!connected && (
          <p className="text-muted-foreground">
            在發票存摺 App 申請一把 MCP 金鑰（inv_ 開頭，可以選 30、90 或 180
            天），複製後貼在這裡。
          </p>
        )}
        {!source.canSave && (
          <p className="text-destructive">
            伺服器沒有設定
            FACTUAL_ENCRYPTION_KEY，無法保存金鑰；請管理員設定後再試。
          </p>
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <FieldGroup note="到期前七天會通知你換一把；不填就不通知。">
          <FieldInput
            label={connected ? '換一把金鑰' : '金鑰'}
            type="password"
            spellCheck={false}
            autoCapitalize="none"
            placeholder="inv_…"
            value={key}
            disabled={!source.canSave}
            onChange={(e) => setKey(e.target.value)}
          />
          <FieldButton
            label="到期日"
            value={expiresOn && plainDay(expiresOn, today)}
            placeholder="App 顯示的日期"
            disabled={!source.canSave}
            onClick={() => setAsking('date')}
          />
        </FieldGroup>
        <div className="px-4 pt-3 pb-4">
          <Button
            type="submit"
            className="h-12 w-full text-base"
            disabled={busy || !source.canSave || !changed}
          >
            {busy ? '處理中…' : connected ? '儲存' : '連結'}
          </Button>
        </div>
      </form>
      {connected && (
        <div className="border-t border-rule">
          {source.status === 'ok' && (
            <RowButton
              icon={<RefreshCwIcon />}
              label="現在取得這一期"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api.POST('/invoice-source/sync', {}),
                  '已取得這一期的發票',
                )
              }
            />
          )}
          <RowButton
            className="text-destructive"
            label="移除金鑰"
            disabled={busy}
            onClick={() => setAsking('remove')}
          />
        </div>
      )}
      <DateSheet
        open={asking === 'date'}
        onOpenChange={(o) => setAsking(o ? 'date' : null)}
        title="金鑰的到期日"
        value={expiresOn}
        today={today}
        quick={[]}
        clearLabel="不填"
        onPick={setExpiresOn}
      />
      <ConfirmSheet
        open={asking === 'remove'}
        onOpenChange={(o) => setAsking(o ? 'remove' : null)}
        title="移除發票存摺的金鑰？"
        confirmLabel="移除"
        busy={busy}
        onConfirm={() =>
          void run(
            () => api.DELETE('/invoice-source'),
            '已移除金鑰，取得過的發票都留著',
          ).then((ok) => {
            if (ok) setAsking(null)
          })
        }
      >
        不會再取得新的發票；取得過的發票和記錄都留著。金鑰本身請到發票存摺 App
        撤銷。
      </ConfirmSheet>
    </>
  )
}
