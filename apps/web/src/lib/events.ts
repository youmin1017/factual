import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent } from 'react'
import type { Schemas } from './api'

// Notifications (M15): what others do that concerns the user arrives as
// server-sent events (GET /api/events) while the app is open. Each says
// what happened; the app shows it and loads its data again, the grids
// keeping what is being edited (they own their lines once loaded).

export type SplittingEvent = Schemas['SplittingEvent']

/** Listens to the user's events while the app is open; `show` says each. */
export function useSplittingEvents(show: (text: string) => void): void {
  const queryClient = useQueryClient()
  const said = useEffectEvent(show)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    // The browser reconnects by itself when the stream drops.
    const source = new EventSource('/api/events')
    source.onmessage = (message) => {
      let event: SplittingEvent
      try {
        event = JSON.parse(String(message.data)) as SplittingEvent
      } catch {
        return
      }
      said(event.text)
      // Registers, months, accounts, friends and groups may all have changed.
      void queryClient.invalidateQueries()
    }
    return () => source.close()
  }, [queryClient])
}
