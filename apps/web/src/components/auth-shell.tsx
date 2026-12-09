import { Logo } from '#/components/logo'
import { ThemeToggle } from '#/components/theme'
import { Wordmark } from '#/components/wordmark'

/**
 * The frame of the pages outside the app (ADR-189): login, the one-time
 * links' pages and the OAuth consent page. Ledger paper fills the window;
 * the wordmark, the line about what Factual is and a card with the page's
 * form stand in its middle, so the form is where the eye is on any width.
 */
export function AuthShell({
  blink = false,
  children,
}: {
  /** The wordmark's cursor blinks where the app waits for input: the login page (ADR-055). */
  blink?: boolean
  children: React.ReactNode
}) {
  return (
    <main className="ledger-paper relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-16 [--ledger-margin:0.75rem] sm:[--ledger-margin:4rem]">
      <div className="w-full max-w-md">
        <h1 className="flex items-center gap-3 text-4xl leading-[4rem] sm:text-5xl">
          <Logo className="size-10 sm:size-12" />
          <Wordmark blink={blink} />
        </h1>
        <p className="text-sm leading-8 text-muted-foreground">
          多人記帳與分帳：預算、信用卡、存錢目標和朋友間的帳。
        </p>
        <div className="mt-6 rounded-lg border border-rule bg-card p-6 shadow-sm sm:p-8">
          {children}
        </div>
      </div>
      <div className="absolute top-3 right-3">
        <ThemeToggle />
      </div>
    </main>
  )
}
