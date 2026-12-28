import { createFileRoute } from '@tanstack/react-router'
import { CopyLine } from '#/components/connector/copy-line'
import { TokenPage } from '#/components/connector/token-page'
import { PageHead } from '#/components/page-title'
import { PhoneConnector } from '#/components/phone/phone-connector'
import { useIsMobile } from '#/hooks/use-mobile'
import { mcpCommand, mcpUrl } from '#/lib/connector'
import { useStandardMode } from '#/lib/preferences'

export const Route = createFileRoute('/_app/settings/connector')({
  staticData: { crumb: 'MCP', section: '設定', wide: true, phone: true },
  component: ConnectorPage,
})

/** Below 768px a page of its own (ADR-234). */
function ConnectorPage() {
  return useIsMobile() ? <PhoneConnector /> : <DesktopConnector />
}

// The MCP connector (ADR-184..190): how to connect an AI tool to this site,
// and the caller's tokens and connections as a grid.
function DesktopConnector() {
  const { user } = Route.useRouteContext()
  const standard = useStandardMode()
  const origin = window.location.origin
  return (
    <TokenPage userId={user.id} purpose="connector">
      <PageHead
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
    </TokenPage>
  )
}
