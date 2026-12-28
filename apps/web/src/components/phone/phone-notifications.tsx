import { Link } from '@tanstack/react-router'
import { CopyIcon } from 'lucide-react'
import { Fragment, useState } from 'react'
import { Segmented } from '#/components/phone/fields'
import { PhonePage } from '#/components/phone/page'
import { PhoneTokens } from '#/components/phone/phone-tokens'
import { say } from '#/components/phone/toast'
import { phoneSetup, phoneSystemOf, phoneSystems } from '#/lib/phone-setup'

/**
 * The 手機通知 page on the phone (ADR-242), which is where it is set up: the
 * steps for this phone's system, what goes into it a tap away from the
 * clipboard, and the phones' tokens.
 */
export function PhoneNotifications() {
  const [system, setSystem] = useState(() => phoneSystemOf(navigator.userAgent))
  return (
    <PhonePage
      title="設定手機通知"
      back={{ to: '/more' }}
      hint="手機收到銀行和付款 App 的通知時自動傳進來（Android 用 MacroDroid，iPhone 用內建的捷徑），再請 Claude 依通知記帳。通知保留 90 天，只有你看得到。"
    >
      <PhoneTokens purpose="phone">
        <section className="border-b border-rule px-4 py-4">
          <Segmented
            label="哪一種手機"
            value={system}
            options={phoneSystems}
            onChange={setSystem}
          />
          <ol className="mt-4 list-decimal space-y-4 pl-5 text-sm leading-relaxed">
            {phoneSetup(system, window.location.origin).map((s) => (
              <li key={s.label}>
                <span className="font-medium">{s.label}</span>：{s.text}
                {s.copy && <CopyBlock text={s.copy.text} what={s.copy.what} />}
                {s.fields && (
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg bg-muted px-3 py-3">
                    {s.fields.map((f) => (
                      <Fragment key={f.name}>
                        <dt className="font-mono">{f.name}</dt>
                        <dd>{f.value}</dd>
                      </Fragment>
                    ))}
                  </dl>
                )}
              </li>
            ))}
          </ol>
          <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
            設定好之後，跟 Claude 說「看一下手機通知幫我記帳」就好。收到的都在{' '}
            <Link
              to="/phone-notifications"
              className="text-foreground underline underline-offset-4"
            >
              手機通知
            </Link>{' '}
            這一頁。
          </p>
        </section>
      </PhoneTokens>
    </PhonePage>
  )
}

/** Something to paste into the automation, a tap copying it. */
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
