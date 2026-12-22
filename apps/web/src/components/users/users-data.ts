import { api } from '#/lib/api'
import { can } from '#/lib/auth'
import { accountLines } from '#/lib/users'
import type { UsersData } from '#/components/users/user-grid'
import type { CurrentUser } from '#/lib/auth'

/**
 * Everything the page shows. Who may manage users gets them all and the
 * links; anyone else only themselves, from /me. Both get their own sign-in
 * accounts.
 */
export async function loadUsers(me: CurrentUser): Promise<UsersData> {
  const [page, identities, providers] = await Promise.all([
    can(me, 'manage_users') || can(me, 'invite')
      ? api.GET('/users').then((r) => r.data)
      : Promise.resolve(undefined),
    api.GET('/me/identities').then((r) => r.data ?? []),
    api.GET('/auth/oidc/providers').then((r) => r.data ?? []),
  ])
  const users = page?.users ?? [
    {
      id: me.id,
      username: me.username,
      displayName: me.displayName,
      role: me.role,
      active: true,
      hasPassword: me.hasPassword,
      identities: identities.length,
      lastLoginAt: null,
      createdAt: '',
    },
  ]
  return {
    users,
    links: page?.links ?? [],
    settings: page?.settings ?? { membersCanInvite: false },
    emails: page?.emails ?? [],
    accounts: accountLines(providers, identities),
    hasPassword: me.hasPassword,
  }
}
