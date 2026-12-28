import { queryOptions } from '@tanstack/react-query'
import { api } from '#/lib/api'
import type { PhoneNotification } from '#/lib/phone-notifications'

/** As many as the API gives at once. */
const PAGE = 200

/**
 * Every notification the user's phone sent that is still kept (90 days,
 * ADR-242), newest first: the page filters them itself, as the 發票 page
 * does its period's. While a page shows them, new ones are asked for each
 * minute and when the window is looked at again.
 */
export const phoneNotificationsQuery = queryOptions({
  queryKey: ['phone-notifications'],
  queryFn: async ({ signal }) => {
    const items: Array<PhoneNotification> = []
    let before: string | undefined
    for (;;) {
      const { data, error } = await api.GET('/phone-notifications', {
        params: { query: { show: 'all', limit: PAGE, before } },
        signal,
      })
      if (error) throw error
      items.push(...data.items)
      if (data.items.length < PAGE) return items
      before = data.items[PAGE - 1].receivedAt
    }
  },
  refetchInterval: 60_000,
})
