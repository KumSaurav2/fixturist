import { useEffect, useState } from 'react';
import type { User } from '../components/UserCard';

export interface CurrentUserResult {
  user: User | undefined;
  loading: boolean;
  error?: string;
}

/** Loads the signed-in user from the API. */
export function useCurrentUser(): CurrentUserResult {
  const [user, setUser] = useState<User>();
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    fetch('/api/me')
      .then((r) => r.json())
      .then((u) => setUser({ ...u, createdAt: new Date(u.createdAt) }))
      .finally(() => setLoading(false));
  }, []);
  return { user, loading };
}
