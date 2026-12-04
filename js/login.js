// How to show who's signed in: their Gmail (older accounts may still have a username on file).
export function loginName(user, profile) {
  return (profile && profile.username) || (user && user.email) || (profile && profile.email) || "";
}
export const personLabel = (u) => (u && (u.name || u.username || u.email)) || "";
