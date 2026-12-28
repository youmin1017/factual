import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { TokenGrid } from '#/components/connector/token-grid'
import { tokensQuery } from '#/components/connector/tokens-query'
import { PageLoading } from '#/components/loading'
import { apiErrorMessage } from '#/lib/apiError'
import { useKeymap } from '#/lib/preferences'
import type { TokenPurpose } from '#/lib/connector'

/**
 * A page of the caller's tokens for one purpose (ADR-241): how to set up
 * what uses them, `children`, over their grid. Both pages read the same
 * list, so what one saves is kept for the other and for the next visit.
 */
export function TokenPage({
  userId,
  purpose,
  children,
}: {
  userId: string
  purpose: TokenPurpose
  children: React.ReactNode
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const keymap = useKeymap()
  const query = tokensQuery(userId)
  // The grid owns the lines once loaded; it saves them itself.
  const tokens = useQuery({
    ...query,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })

  if (tokens.isError) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(tokens.error)}
      </p>
    )
  }
  if (!tokens.data) {
    return <PageLoading />
  }
  return (
    <div className="flex h-full flex-col gap-4">
      {children}
      <TokenGrid
        purpose={purpose}
        tokens={tokens.data}
        keymap={keymap}
        reload={() => queryClient.fetchQuery({ ...query, staleTime: 0 })}
        onSaved={(saved) => queryClient.setQueryData(query.queryKey, saved)}
        onQuit={() => void navigate({ to: '/' })}
      />
    </div>
  )
}
