import { CopyIcon } from 'lucide-react'
import { PhonePage } from '#/components/phone/page'
import { PhoneTokens } from '#/components/phone/phone-tokens'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { mcpUrl } from '#/lib/connector'

/**
 * The MCP page on the phone (ADR-190, ADR-234): the address to paste into
 * the Claude app, and what is connected; what each may do is a switch, and
 * a new token is shown once.
 */
export function PhoneConnector() {
  const url = mcpUrl(window.location.origin)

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
      <PhoneTokens purpose="connector">
        <section className="space-y-3 border-b border-rule px-4 py-4">
          <p className="text-sm leading-relaxed text-muted-foreground">
            在 Claude App
            打開「設定」的「連接器」，新增自訂連接器，貼上這個網址，再按允許就連好了。ChatGPT
            要先開啟開發者模式，驗證方式選 OAuth。
          </p>
          <p className="rounded-lg bg-muted px-3 py-3 font-mono text-sm break-all select-all">
            {url}
          </p>
          <Button className="h-12 w-full text-base" onClick={() => void copy()}>
            <CopyIcon />
            複製網址
          </Button>
        </section>
      </PhoneTokens>
    </PhonePage>
  )
}
