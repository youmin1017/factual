import { useQuery } from '@tanstack/react-query'
import { useMatches, useParams } from '@tanstack/react-router'
import { SaveIcon, Undo2Icon } from 'lucide-react'
import { $api } from '#/lib/api'
import { can } from '#/lib/auth'
import { accountsQuery, friendsQuery, groupsQuery } from '#/lib/budget'
import { pressKeys, useEditorStatus } from '#/lib/editorStatus'
import { isRegisterGroup, registerGroups } from '#/lib/register-view'
import { cn } from '#/lib/utils'
import type { CurrentUser } from '#/lib/auth'
import type { Budget } from '#/lib/budget'
import type { EditorStatus } from '#/lib/editorStatus'

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** This page's name in the statusline, e.g. `第三方登入`. */
    crumb?: string
    /** The part of the app the page belongs to, e.g. `設定`. */
    section?: string
    /** The page uses the full width and height (the account register). */
    wide?: boolean
    /** The page has a phone page of its own, bar included (ADR-234). */
    phone?: boolean
  }
}

/** Where the user is: the page, and the budget or part of the app it is in. */
export interface Place {
  section: string | undefined
  page: string | undefined
}

/**
 * The page on screen by name, for the status line and the browser's tab:
 * an account's, a friend's or a group's own name, else what its route says.
 */
export function usePlace(user: CurrentUser, budget?: Budget): Place {
  const { accountId, friendId, groupId } = useParams({ strict: false })
  // The deepest matched route that names itself.
  const route = useMatches()
    .filter((match) => match.staticData.crumb)
    .at(-1)
  const accounts = useQuery({
    ...accountsQuery(budget?.id ?? ''),
    enabled: !!budget && !!accountId,
  }).data
  const friends = useQuery({ ...friendsQuery, enabled: !!friendId }).data
  const groups = useQuery({ ...groupsQuery, enabled: !!groupId }).data
  const crumb = route?.staticData.crumb
  // Pages inside a budget are placed under the budget's name.
  const inBudget = (route?.context as { budget?: { name: string } } | undefined)
    ?.budget?.name
  if (accountId)
    return {
      section: inBudget,
      page: isRegisterGroup(accountId)
        ? registerGroups[accountId].title
        : (accounts?.find((a) => a.id === accountId)?.name ?? crumb),
    }
  if (friendId)
    return {
      section: crumb,
      page: friends?.find((f) => f.id === friendId)?.displayName,
    }
  if (groupId)
    return {
      section: crumb,
      page: groups?.find((g) => g.id === groupId)?.name,
    }
  // Members have only their own account on the users' page.
  if (route?.fullPath === '/settings/users' && !can(user, 'manage_users'))
    return { section: route.staticData.section, page: '我的帳號' }
  return { section: inBudget ?? route?.staticData.section, page: crumb }
}

/**
 * The editor's status line, fixed to the bottom of the app: the editing mode
 * when an editor is open, where you are, unsaved changes, and whether the
 * server is reachable. Who is logged in is in the top bar.
 */
export function Statusline({ place: { section, page } }: { place: Place }) {
  const editor = useEditorStatus()

  return (
    <footer className="flex h-7 shrink-0 items-stretch border-t bg-sidebar font-mono text-xs text-muted-foreground">
      {editor && !editor.standard && (
        <span
          data-testid="editor-mode"
          className={cn(
            'flex items-center px-3 font-semibold',
            editor.mode === 'normal' && 'bg-foreground text-background',
            // The selection's own colour, lighter than the kraft block beside it.
            editor.mode === 'visual' && 'bg-kraft/25 text-foreground',
            editor.mode === 'insert' && 'bg-positive text-background',
            editor.mode === 'command' && 'bg-muted text-foreground',
          )}
        >
          {modeLabels[editor.mode]}
        </span>
      )}
      {/* The kraft block is the broad place (a section, or a top-level page);
          the page inside a section follows it. */}
      <span className="flex items-center bg-kraft px-3 font-semibold text-primary-foreground">
        {section ?? page ?? 'Factual'}
      </span>
      {section && page && (
        <span className="flex min-w-0 items-center border-r px-3 text-foreground">
          <span className="truncate">{page}</span>
        </span>
      )}
      <span className="flex-1" />
      {editor && !editor.standard && <EditorButtons editor={editor} />}
      <Connection />
    </footer>
  )
}

/**
 * What a hand on the mouse needs in Vim mode, whose grids have no bar
 * (ADR-254): undo, and saving what is not saved.
 */
function EditorButtons({ editor }: { editor: EditorStatus }) {
  if (editor.dirty === 0) return null
  const button =
    'flex cursor-pointer items-center gap-1.5 border-l px-3 hover:bg-accent hover:text-foreground'
  // The grid keeps the focus, and what is being typed.
  const keep = (e: React.MouseEvent) => e.preventDefault()
  return (
    <>
      {editor.mode === 'normal' && (
        <button
          type="button"
          tabIndex={-1}
          className={button}
          onMouseDown={keep}
          onClick={() => pressKeys(['u'])}
          title="復原上一個變更（u）；重做是 Ctrl-r"
        >
          <Undo2Icon className="size-3.5" />
          復原
        </button>
      )}
      <button
        type="button"
        tabIndex={-1}
        className={cn(button, 'text-kraft-ink')}
        onMouseDown={keep}
        onClick={() =>
          pressKeys(
            // Esc keeps the cell being typed in, and leaves the command line.
            editor.mode === 'insert' || editor.mode === 'command'
              ? ['<Esc>', '<C-s>']
              : ['<C-s>'],
          )
        }
        title="儲存（:w）"
      >
        <SaveIcon className="size-3.5" />
        {editor.dirty} 筆未儲存
      </button>
    </>
  )
}

// Vim's own names for its modes, which is what its users look for.
const modeLabels = {
  normal: 'NORMAL',
  visual: 'V-LINE',
  insert: 'INSERT',
  command: 'COMMAND',
} as const

function Connection() {
  const health = $api.useQuery(
    'get',
    '/healthz',
    {},
    { retry: false, refetchInterval: 30_000 },
  )
  const state =
    health.data?.status === 'ok'
      ? 'ok'
      : health.isError || health.data
        ? 'down'
        : 'pending'
  const label = { ok: '已連線', down: '無法連線', pending: '連線中' }[state]

  return (
    <span
      className={cn(
        'flex items-center gap-2 border-l px-3',
        state === 'down' && 'text-destructive',
      )}
      data-testid="api-status"
      data-state={state}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 rounded-full',
          state === 'ok' && 'bg-positive',
          state === 'down' && 'bg-destructive',
          state === 'pending' && 'bg-muted-foreground',
        )}
      />
      {label}
    </span>
  )
}
