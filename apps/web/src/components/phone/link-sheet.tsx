import { CopyIcon, ShareIcon } from 'lucide-react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'

/**
 * A link to give someone (ADR-234): the phone's own share sheet, or the
 * clipboard, and the link itself to press and hold when neither works.
 */
export function LinkSheet({
  open,
  onOpenChange,
  title,
  description,
  url,
  shareText,
  what = '連結',
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: React.ReactNode
  url: string
  /** Sent with the link by the phone's share sheet. */
  shareText?: string
  /** What it is, when it is not a link: a token, which is copied, not sent. */
  what?: string
  /** Under the buttons: revoking it. */
  children?: React.ReactNode
}) {
  // Not on http: browsers keep sharing for secure pages.
  const canShare = what === '連結' && typeof navigator.share === 'function'
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      say(`已複製${what}`)
      onOpenChange(false)
    } catch {
      say(`複製不了，請長按${what}自己選取`, 'error')
    }
  }
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
    >
      <div className="space-y-3 px-4 pb-4">
        <p className="rounded-lg bg-muted px-3 py-3 font-mono text-sm break-all select-all">
          {url}
        </p>
        <div className="flex gap-3">
          <Button
            variant={canShare ? 'outline' : 'default'}
            className="h-12 flex-1 text-base"
            onClick={() => void copy()}
          >
            <CopyIcon />
            複製
          </Button>
          {canShare && (
            <Button
              className="h-12 flex-1 text-base"
              onClick={() => {
                // Closing the share sheet rejects: nothing to say then.
                navigator.share({ url, text: shareText }).catch(() => {})
              }}
            >
              <ShareIcon />
              傳給對方
            </Button>
          )}
        </div>
        {children}
      </div>
    </BottomSheet>
  )
}
