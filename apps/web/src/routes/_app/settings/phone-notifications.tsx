import { Link, createFileRoute } from '@tanstack/react-router'
import { Fragment, useState } from 'react'
import { Choices } from '#/components/choices'
import { CopyLine } from '#/components/connector/copy-line'
import { TokenPage } from '#/components/connector/token-page'
import { PageHead } from '#/components/page-title'
import { PhoneNotifications } from '#/components/phone/phone-notifications'
import { useIsMobile } from '#/hooks/use-mobile'
import { phoneSetup, phoneSystems } from '#/lib/phone-setup'
import { useStandardMode } from '#/lib/preferences'
import type { PhoneSystem } from '#/lib/phone-setup'

export const Route = createFileRoute('/_app/settings/phone-notifications')({
  staticData: { crumb: '手機通知', section: '設定', wide: true, phone: true },
  component: PhoneNotificationsPage,
})

/** Below 768px a page of its own (ADR-234). */
function PhoneNotificationsPage() {
  return useIsMobile() ? <PhoneNotifications /> : <DesktopNotifications />
}

// A phone that sends its notifications for Claude to record from
// (ADR-242): how to set it up, and the phones' tokens as a grid.
function DesktopNotifications() {
  const { user } = Route.useRouteContext()
  const standard = useStandardMode()
  const [system, setSystem] = useState<PhoneSystem>('android')
  return (
    <TokenPage userId={user.id} purpose="phone">
      <PageHead
        title="手機通知"
        hint={
          <>
            手機收到銀行和付款 App 的通知時自動傳進來（Android 用
            MacroDroid，iPhone 用內建的捷徑），再請 Claude 依通知記帳。通知保留
            90 天，只有你看得到。這裡的權杖只能傳通知，不能讀帳本，也不能連
            MCP。
            {standard ? '改完自動儲存。' : 'dd 撤銷，:w 儲存。'}
          </>
        }
      />
      <div className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
        <span className="self-center text-muted-foreground">手機</span>
        <div className="flex">
          <Choices
            label="哪一種手機"
            value={system}
            options={phoneSystems}
            onChange={setSystem}
            onDone={() =>
              document
                .querySelector<HTMLElement>('[data-pane="phone"]')
                ?.focus({ preventScroll: true })
            }
          />
        </div>
        {phoneSetup(system, window.location.origin).map((s) => (
          <Fragment key={s.label}>
            <span className="text-muted-foreground">{s.label}</span>
            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
              <span>{s.text}</span>
              {s.copy && <CopyLine text={s.copy.text} />}
              {s.fields?.map((f) => (
                <span key={f.name} className="mr-2">
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                    {f.name}
                  </code>{' '}
                  填「{f.value}」
                </span>
              ))}
            </div>
          </Fragment>
        ))}
        <span className="text-muted-foreground">記帳</span>
        <span>
          跟 Claude 說「看一下手機通知幫我記帳」；還沒連接的話，先到{' '}
          <Link
            to="/settings/connector"
            className="text-kraft-ink underline-offset-4 hover:underline"
          >
            MCP
          </Link>{' '}
          設定。收到的都在{' '}
          <Link
            to="/phone-notifications"
            className="text-kraft-ink underline-offset-4 hover:underline"
          >
            手機通知
          </Link>{' '}
          這一頁
        </span>
      </div>
    </TokenPage>
  )
}
