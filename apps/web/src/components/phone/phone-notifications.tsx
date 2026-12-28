import { CopyIcon } from 'lucide-react'
import { PhonePage } from '#/components/phone/page'
import { PhoneTokens } from '#/components/phone/phone-tokens'
import { say } from '#/components/phone/toast'
import { phoneBody, phoneUrl } from '#/lib/connector'

/**
 * The 手機通知 page on the phone (ADR-242), which is where MacroDroid is:
 * the steps to set it up, what goes into it a tap away from the clipboard,
 * and the phones' tokens.
 */
export function PhoneNotifications() {
  return (
    <PhonePage
      title="手機通知"
      back={{ to: '/more' }}
      hint="用 MacroDroid 把銀行和付款 App 的通知傳進來，再請 Claude 依通知記帳。通知保留 90 天，只有你看得到。"
    >
      <PhoneTokens purpose="phone">
        <section className="border-b border-rule px-4 py-4">
          <p className="text-sm leading-relaxed text-muted-foreground">
            在 MacroDroid 新增一個巨集，之後跟 Claude
            說「看一下手機通知幫我記帳」就好。
          </p>
          <ol className="mt-3 list-decimal space-y-4 pl-5 text-sm leading-relaxed">
            <li>
              觸發條件選通知（Notification），只勾銀行、信用卡和付款的
              App；內容排除「驗證碼」，免得把驗證碼也傳進來。
            </li>
            <li>
              動作選 HTTP Request，方法 POST，網址貼上：
              <CopyBlock text={phoneUrl(window.location.origin)} what="網址" />
            </li>
            <li>
              標頭加一個 Authorization，值是在下面建立權杖時複製的那一串（Bearer
              開頭）。
            </li>
            <li>
              內容類型選 text/plain，內容貼上這三行：
              <CopyBlock text={phoneBody} what="內容" />
            </li>
          </ol>
        </section>
      </PhoneTokens>
    </PhonePage>
  )
}

/** Something to paste into MacroDroid, a tap copying it. */
function CopyBlock({ text, what }: { text: string; what: string }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      say(`已複製${what}`)
    } catch {
      say(`複製不了，請長按${what}自己選取`, 'error')
    }
  }
  return (
    <button
      type="button"
      className="mt-2 flex w-full items-center gap-3 rounded-lg bg-muted px-3 py-3 text-left active:bg-accent"
      onClick={() => void copy()}
    >
      <span className="min-w-0 flex-1 font-mono text-sm break-all whitespace-pre-wrap">
        {text}
      </span>
      <CopyIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
