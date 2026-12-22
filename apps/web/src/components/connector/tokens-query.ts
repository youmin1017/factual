import { queryOptions } from '@tanstack/react-query'
import { api } from '#/lib/api'

/** The caller's tokens and connections, by whose they are. */
export function tokensQuery(userId: string) {
  return queryOptions({
    queryKey: ['connector-tokens', userId],
    queryFn: async () => {
      const { data, error } = await api.GET('/me/tokens')
      if (error) throw error
      return data
    },
  })
}
