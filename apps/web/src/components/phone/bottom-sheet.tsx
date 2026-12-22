import { XIcon } from 'lucide-react'
import { Dialog } from 'radix-ui'
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { openedSheet } from '#/components/phone/sheet-stack'
import { cn } from '#/lib/utils'

/** Dragged down this far, or this fast (px/ms), a sheet closes. */
const FAR = 96
const FAST = 0.5
/** How long a sheet let go slides out. */
const OUT_MS = 180

function subscribeViewport(onChange: () => void) {
  const v = window.visualViewport
  v?.addEventListener('resize', onChange)
  v?.addEventListener('scroll', onChange)
  return () => {
    v?.removeEventListener('resize', onChange)
    v?.removeEventListener('scroll', onChange)
  }
}

/** What the on-screen keyboard covers, where the page is not resized for it (iOS). */
function useKeyboardInset(): number {
  return useSyncExternalStore(
    subscribeViewport,
    () => {
      const v = window.visualViewport
      if (!v || v.scale > 1.01) return 0
      return Math.max(
        0,
        Math.round(window.innerHeight - v.height - v.offsetTop),
      )
    },
    () => 0,
  )
}

/**
 * The phone's sheet from the bottom (ADR-234): closed by its handle dragged
 * down, a tap beside it, or the phone's back gesture. `auto` is as tall as
 * what is in it, `tall` most of the screen (a list), `full` all of it (the
 * entry form). It stays above the on-screen keyboard.
 */
export function BottomSheet({
  open,
  onOpenChange,
  title,
  description,
  size = 'auto',
  titleHidden = false,
  leading,
  action,
  footer,
  focus = false,
  bodyClassName,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  /** Under the title; what a sheet is for, when its title does not say. */
  description?: React.ReactNode
  size?: 'auto' | 'tall' | 'full'
  /** The title only for screen readers: the content has its own head. */
  titleHidden?: boolean
  /** Before the title. */
  leading?: React.ReactNode
  /** At the end of the title's line, instead of the close button. */
  action?: React.ReactNode
  /** Fixed under what scrolls: the sheet's main button. */
  footer?: React.ReactNode
  /** Focuses the first field when opened (the keyboard comes up). */
  focus?: boolean
  bodyClassName?: string
  children: React.ReactNode
}) {
  const inset = useKeyboardInset()
  const panel = useRef<HTMLDivElement>(null)
  const grip = useRef<{ y: number; at: number; moving: boolean } | null>(null)
  /** How far it is dragged down; null when it is not. */
  const [drag, setDrag] = useState<number | null>(null)
  /** Let go to close: it slides out from where it is. */
  const [leaving, setLeaving] = useState(false)
  const [was, setWas] = useState(open)
  if (was !== open) {
    setWas(open)
    if (open) {
      setDrag(null)
      setLeaving(false)
    }
  }

  const close = useEffectEvent(() => onOpenChange(false))
  useEffect(() => {
    if (!open) return
    return openedSheet(() => close())
  }, [open])

  function down(e: React.PointerEvent) {
    if (e.button !== 0) return
    grip.current = { y: e.clientY, at: e.timeStamp, moving: false }
  }

  function move(e: React.PointerEvent<HTMLElement>) {
    const g = grip.current
    if (!g) return
    const dy = e.clientY - g.y
    if (!g.moving) {
      if (dy < 6) return
      g.moving = true
      // Only once it moves: a tap on the title's buttons stays theirs.
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    setDrag(Math.max(0, dy))
  }

  function up(e: React.PointerEvent) {
    const g = grip.current
    grip.current = null
    if (!g?.moving) return
    const dy = e.clientY - g.y
    const speed = dy / Math.max(1, e.timeStamp - g.at)
    if (dy > FAR || (dy > 24 && speed > FAST)) {
      setLeaving(true)
      setDrag(panel.current?.offsetHeight ?? window.innerHeight)
      setTimeout(() => onOpenChange(false), OUT_MS)
    } else setDrag(null)
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'fixed inset-0 z-50 bg-black/55 duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
            leaving && 'opacity-0 transition-opacity',
          )}
        />
        <Dialog.Content
          ref={panel}
          {...(description ? {} : { 'aria-describedby': undefined })}
          onOpenAutoFocus={(e) => {
            if (focus) return
            // The sheet itself, not its first button, and no keyboard.
            e.preventDefault()
            panel.current?.focus({ preventScroll: true })
          }}
          className={cn(
            'fixed inset-x-0 z-50 flex flex-col overflow-hidden border-t border-rule bg-card outline-none',
            'ease-[cubic-bezier(0.32,0.72,0,1)] data-[state=closed]:animate-out data-[state=closed]:duration-200 data-[state=closed]:slide-out-to-bottom data-[state=open]:animate-in data-[state=open]:duration-300 data-[state=open]:slide-in-from-bottom motion-reduce:animate-none',
            size !== 'full' && 'rounded-t-2xl',
            leaving && 'data-[state=closed]:animate-none',
          )}
          style={{
            bottom: inset,
            ...(size === 'auto'
              ? { maxHeight: `calc(92dvh - ${inset}px)` }
              : size === 'tall'
                ? { height: `calc(88dvh - ${inset}px)` }
                : { height: `calc(100dvh - ${inset}px)` }),
            transform: drag === null ? undefined : `translateY(${drag}px)`,
            transition:
              drag === null || leaving
                ? `transform ${OUT_MS}ms ease-out`
                : 'none',
          }}
        >
          <div
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => {
              grip.current = null
              setDrag(null)
            }}
            className={cn(
              'shrink-0 touch-none select-none',
              size === 'full' && 'pt-[env(safe-area-inset-top)]',
            )}
          >
            <div className="flex h-5 items-center justify-center" aria-hidden>
              <span className="h-1 w-9 rounded-full bg-muted-foreground/35" />
            </div>
            {titleHidden ? (
              <Dialog.Title className="sr-only">{title}</Dialog.Title>
            ) : (
              <div className="flex min-h-11 items-center gap-2 pr-2 pb-2 pl-4">
                {leading}
                <div className="min-w-0 flex-1">
                  <Dialog.Title className="truncate text-base font-semibold">
                    {title}
                  </Dialog.Title>
                  {description && (
                    <Dialog.Description className="text-sm leading-snug text-muted-foreground">
                      {description}
                    </Dialog.Description>
                  )}
                </div>
                {action ?? (
                  <Dialog.Close
                    aria-label="關閉"
                    className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-accent"
                  >
                    <XIcon className="size-5" />
                  </Dialog.Close>
                )}
              </div>
            )}
          </div>
          <div
            className={cn(
              'min-h-0 flex-1 overflow-y-auto overscroll-contain',
              !footer && 'pb-[env(safe-area-inset-bottom)]',
              bodyClassName,
            )}
          >
            {children}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-rule px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
