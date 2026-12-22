import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { DatePicker } from '#/components/date-picker'
import { ConfirmDialog } from '#/components/dialogs'
import { PageLoading } from '#/components/loading'
import { PhoneInvoiceKey } from '#/components/phone/phone-invoice-key'
import { PageHeader, Section } from '#/components/section'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { useIsMobile } from '#/hooks/use-mobile'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { invoiceSourceQuery } from '#/lib/budget'
import { sourceText } from '#/lib/invoices'
import { cn } from '#/lib/utils'
import type { InvoiceSource } from '#/lib/invoices'

export const Route = createFileRoute('/_app/settings/invoices')({
  staticData: { crumb: '發票', section: '設定', phone: true },
  component: InvoiceSettingsPage,
})

/** Below 768px a page of its own (ADR-234). */
function InvoiceSettingsPage() {
  return useIsMobile() ? <PhoneInvoiceKey /> : <DesktopInvoiceSettings />
}

// The caller's key to 發票存摺 (ADR-210): tried once before it is kept,
// sealed on the server and never shown again (only its last four
// characters); a form, since the page is not a list. The key typed is
// never kept in a draft.

function DesktopInvoiceSettings() {
  const source = useQuery(invoiceSourceQuery())
  if (source.isError) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(source.error)}
      </p>
    )
  }
  if (!source.data) {
    return <PageLoading />
  }
  return (
    <div>
      <PageHeader title="發票" />
      <KeyForm source={source.data} />
    </div>
  )
}

function KeyForm({ source }: { source: InvoiceSource }) {
  const queryClient = useQueryClient()
  const [key, setKey] = useState('')
  const [expiresOn, setExpiresOn] = useState(source.expiresOn ?? '')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [text, tone] = sourceText(source, new Date())
  const connected = source.status !== 'none'

  async function changed() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: invoiceSourceQuery().queryKey,
      }),
      // Every budget's 發票 page reads the source and the invoices.
      queryClient.invalidateQueries({
        queryKey: ['get', '/budgets/{budgetId}/invoices'],
      }),
    ])
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const typed = key.trim()
    if (!typed && !connected) return toast.error('請貼上發票存摺的金鑰')
    setBusy(true)
    try {
      const { error } = await api.PUT('/invoice-source', {
        body: {
          ...(typed ? { key: typed } : {}),
          expiresOn: expiresOn || null,
        },
      })
      if (error) return toast.error(apiErrorMessage(error))
      setKey('')
      await changed()
      toast.success(typed ? '已連結發票存摺，取得了這一期的發票' : '已儲存')
    } catch {
      toast.error('無法連線至伺服器')
    } finally {
      setBusy(false)
    }
  }

  async function sync() {
    setBusy(true)
    try {
      const { data, error } = await api.POST('/invoice-source/sync', {})
      if (error) return toast.error(apiErrorMessage(error))
      await changed()
      toast.success(`已取得這一期，你共有 ${data.invoices} 張發票`)
    } catch {
      toast.error('無法連線至伺服器')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      const { error } = await api.DELETE('/invoice-source')
      if (error) return toast.error(apiErrorMessage(error))
      setRemoving(false)
      setExpiresOn('')
      await changed()
      toast.success('已移除金鑰；已取得的發票留著')
    } catch {
      toast.error('無法連線至伺服器')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Section
        title="發票存摺"
        description="在發票存摺 App 申請一把 MCP 金鑰（inv_ 開頭，可以選 30、90 或 180 天）貼在這裡：Factual 會在背景取得這一期（和還沒結清的上一期）載具上的電子發票，其他期在帳本的「發票」頁打開時才取得，到那裡和交易比對。金鑰只用來讀發票，加密保存，不會再顯示。"
      >
        <form onSubmit={save} className="max-w-md space-y-4">
          <p
            className={cn(
              'text-sm',
              tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {text}
            {connected && `，共 ${source.invoices} 張發票`}
          </p>
          {!source.canSave && (
            <p className="text-sm text-destructive">
              伺服器沒有設定
              FACTUAL_ENCRYPTION_KEY，無法保存金鑰；請管理員設定後再試。
            </p>
          )}
          <div className="space-y-1.5">
            <label htmlFor="invoice-key" className="block text-sm font-medium">
              {connected ? '換一把金鑰' : '金鑰'}
            </label>
            <Input
              id="invoice-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="inv_…"
              value={key}
              disabled={!source.canSave}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="invoice-expires"
              className="block text-sm font-medium"
            >
              到期日
            </label>
            <DatePicker
              id="invoice-expires"
              value={expiresOn}
              onChange={setExpiresOn}
              placeholder="建立金鑰時 App 顯示的日期"
              disabled={!source.canSave}
            />
            <p className="text-xs text-muted-foreground">
              到期前七天會通知你換一把；不填就不通知。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !source.canSave}>
              {busy ? '處理中…' : connected ? '儲存' : '連結'}
            </Button>
            {source.status === 'ok' && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void sync()}
              >
                取得這一期
              </Button>
            )}
            {connected && (
              <Button
                type="button"
                variant="outline"
                className="text-destructive"
                disabled={busy}
                onClick={() => setRemoving(true)}
              >
                移除金鑰
              </Button>
            )}
          </div>
        </form>
      </Section>
      <ConfirmDialog
        open={removing}
        title="移除發票存摺的金鑰？"
        description="Factual 不會再取得新的發票；已取得的發票和記錄都留著。金鑰本身請到發票存摺 App 撤銷。"
        confirmLabel="移除"
        pending={busy}
        onConfirm={() => void remove()}
        onClose={() => setRemoving(false)}
      />
    </>
  )
}
