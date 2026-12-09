import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { useState } from 'react'
import { TokenGrid } from '#/components/connector/token-grid'
import { PageTitle } from '#/components/page-title'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { mcpCommand, mcpUrl } from '#/lib/connector'
import { useKeymap, useStandardMode } from '#/lib/preferences'
import type { AccessToken } from '#/lib/connector'

export const Route = createFileRoute('/_app/settings/connector')({
  staticData: { crumb: 'MCP', section: '設定', wide: true },
  component: ConnectorPage,
})

async function loadTokens(): Promise<Array<AccessToken>> {
  const { data, error } = await api.GET('/me/tokens')
  if (error) throw error
  return data
}

// The MCP connector (ADR-184..190): how to connect an AI tool to this site,
// and the caller's tokens and connections as a grid.
function ConnectorPage() {
  const { user } = Route.useRouteContext()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const keymap = useKeymap()
  const standard = useStandardMode()
  // The grid owns the lines once loaded; it saves them itself.
  const tokens = useQuery({
    queryKey: ['connector-tokens', user.id],
    queryFn: loadTokens,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  const origin = window.location.origin

  if (tokens.isError) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(tokens.error)}
      </p>
    )
  }
  if (!tokens.data) {
    return <p className="text-sm text-muted-foreground">載入中…</p>
  }
  return (
    <div className="flex h-full flex-col gap-4">
      <div className="border-b pb-4">
        <PageTitle
          title="MCP"
          hint={
            <>
              讓支援 MCP 的 AI
              工具讀取你的帳本，也可以幫你記帳、分配預算、管理排程和記分帳。 用
              OAuth 連線的工具（claude.ai、Claude App、Claude
              Code）會帶你到授權頁，允許後就出現在下面；其他工具用這裡建立的權杖連線。
              {standard
                ? '點「可以記帳」切換成只能讀取；改完自動儲存。'
                : 'x 切換能不能記帳、dd 撤銷，:w 儲存。'}
            </>
          }
        />
      </div>
      <div className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
        <span className="text-muted-foreground">網址</span>
        <CopyLine text={mcpUrl(origin)} />
        <span className="text-muted-foreground">claude.ai、App</span>
        <span>
          設定 → 連接器 → 新增自訂連接器，貼上網址；「OAuth 用戶端」選「Claude
          的 OAuth 用戶端（CIMD）」
        </span>
        <span className="text-muted-foreground">ChatGPT</span>
        <span>
          新增自訂的 MCP 連接器（要開啟開發者模式），貼上網址，驗證方式選 OAuth
        </span>
        <span className="text-muted-foreground">Claude Code</span>
        <CopyLine text={mcpCommand(origin)} />
        <span className="text-muted-foreground">其他工具</span>
        <span>
          填上網址，再加標頭{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
            Authorization: Bearer 權杖
          </code>
          ；權杖在下面新增
        </span>
      </div>
      <TokenGrid
        tokens={tokens.data}
        keymap={keymap}
        reload={() =>
          queryClient.fetchQuery({
            queryKey: ['connector-tokens', user.id],
            queryFn: loadTokens,
            staleTime: 0,
          })
        }
        onQuit={() => void navigate({ to: '/' })}
      />
    </div>
  )
}

/** A line of text to copy, with its button. */
function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <span className="flex min-w-0 items-center gap-2">
      <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
        {text}
      </code>
      <button
        type="button"
        aria-label="複製"
        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => setDone(true))
        }
      >
        {done ? (
          <CheckIcon className="size-3.5 text-positive" />
        ) : (
          <CopyIcon className="size-3.5" />
        )}
        複製
      </button>
    </span>
  )
}
