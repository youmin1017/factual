import { Link, createFileRoute } from '@tanstack/react-router'
import { CopyLine } from '#/components/connector/copy-line'
import { TokenPage } from '#/components/connector/token-page'
import { PageHead } from '#/components/page-title'
import { PhoneNotifications } from '#/components/phone/phone-notifications'
import { useIsMobile } from '#/hooks/use-mobile'
import { phoneBody, phoneUrl } from '#/lib/connector'
import { useStandardMode } from '#/lib/preferences'

export const Route = createFileRoute('/_app/settings/phone-notifications')({
  staticData: { crumb: '手機通知', section: '設定', wide: true, phone: true },
  component: PhoneNotificationsPage,
})

/** Below 768px a page of its own (ADR-234). */
function PhoneNotificationsPage() {
  return useIsMobile() ? <PhoneNotifications /> : <DesktopNotifications />
}

// A phone that sends its notifications for Claude to record from
// (ADR-242): how to set MacroDroid up, and the phones' tokens as a grid.
function DesktopNotifications() {
  const { user } = Route.useRouteContext()
  const standard = useStandardMode()
  return (
    <TokenPage userId={user.id} purpose="phone">
      <PageHead
        title="手機通知"
        hint={
          <>
            用 MacroDroid 把手機上銀行和付款 App 的通知傳進來，再請 Claude
            依通知記帳。通知保留 90
            天，只有你看得到。這裡的權杖只能傳通知，不能讀帳本，也不能連 MCP。
            {standard ? '改完自動儲存。' : 'dd 撤銷，:w 儲存。'}
          </>
        }
      />
      <div className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
        <span className="text-muted-foreground">觸發條件</span>
        <span>
          通知（Notification），只勾銀行、信用卡和付款的 App；內容排除「驗證碼」
        </span>
        <span className="text-muted-foreground">動作</span>
        <span>HTTP Request，方法 POST，內容類型 text/plain</span>
        <span className="text-muted-foreground">網址</span>
        <CopyLine text={phoneUrl(window.location.origin)} />
        <span className="text-muted-foreground">標頭</span>
        <span>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
            Authorization
          </code>
          ，值是在下面新增權杖時複製的那一串
        </span>
        <span className="text-muted-foreground">內容</span>
        <CopyLine text={phoneBody} />
        <span className="text-muted-foreground">記帳</span>
        <span>
          跟 Claude 說「看一下手機通知幫我記帳」；還沒連接的話，先到{' '}
          <Link
            to="/settings/connector"
            className="text-kraft-ink underline-offset-4 hover:underline"
          >
            MCP
          </Link>{' '}
          設定
        </span>
      </div>
    </TokenPage>
  )
}
