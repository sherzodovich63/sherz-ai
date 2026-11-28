// lib/requestUser.js — who is calling?
// The logged-in user (req.user, set by the auth gate) ALWAYS wins. A userId sent in the body/query is honored
// ONLY outside production (local testing). In production with no logged-in user → null (caller answers 401).
export function resolveUserId(req, claimed, { isProd = process.env.NODE_ENV === 'production' } = {}) {
  const authed = req?.user?.id;
  if (authed && authed !== 'anonymous') return String(authed);
  if (!isProd) return String(claimed ?? '').trim() || 'LOCAL_USER';
  return null;
}
