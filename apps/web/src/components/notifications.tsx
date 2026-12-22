import { useQueryClient } from '@tanstack/react-query'
import { BellIcon } from 'lucide-react'
import { useState } from 'react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '#/components/ui/popover'
import { $api } from '#/lib/api'
import { whenText } from '#/lib/notifications'
import { cn } from '#/lib/utils'

/**
 * The bell by the wordmark (M15): how many notifications are unread, and
 * opened, the latest 50 of what others did that concerns the user (shared
 * expenses, friend requests, group invites). Closing it marks them read,
 * so the unread ones stand out while it is open.
 */
export function NotificationBell() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const notifications = $api.useQuery(
    'get',
    '/notifications',
    {},
    { refetchOnWindowFocus: true },
  )
  const markRead = $api.useMutation('post', '/notifications/read', {
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: $api.queryOptions('get', '/notifications').queryKey,
      }),
  })
  const unread = notifications.data?.unread ?? 0
  const items = notifications.data?.items ?? []
  const now = new Date()

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next && unread > 0) markRead.mutate({})
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={unread > 0 ? `通知（${unread} 則未讀）` : '通知'}
          title="通知"
          className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-kraft/20"
        >
          <BellIcon className="size-4" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-kraft px-1 font-mono text-[0.6rem] leading-4 text-primary-foreground">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b border-rule px-3 py-2 text-sm font-semibold">
          通知
        </div>
        {items.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            還沒有通知
          </p>
        ) : (
          <ul className="max-h-96 overflow-y-auto py-1">
            {items.map((n) => (
              <li
                key={n.id}
                className={cn(
                  'flex gap-2 px-3 py-2 text-sm',
                  !n.read && 'bg-accent/40',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'mt-1.5 size-1.5 shrink-0 rounded-full',
                    n.read ? 'bg-transparent' : 'bg-kraft',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="block break-words">{n.text}</span>
                  <span className="text-xs text-muted-foreground">
                    {whenText(n.createdAt, now)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  )
}
