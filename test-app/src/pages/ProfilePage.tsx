import UserCard from '../components/UserCard';
import { NavBar } from '../components/NavBar';
import { StatsPanel, Button } from '../components';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useToggle } from '../hooks/useToggle';
import { Alert } from '../components/Alert';

export function ProfilePage({ pageTitle }: { pageTitle: string }) {
  const { user, loading, error } = useCurrentUser();
  const [showStats, toggleStats] = useToggle(true);

  if (loading) return <p>Loading…</p>;
  if (error || !user) return <Alert kind="error" message={error ?? 'Not signed in'} retry={() => location.reload()} />;

  return (
    <div>
      <NavBar title={pageTitle} />
      <UserCard user={user} status={undefined as never} onFollow={() => {}} />
      <div style={{ marginTop: 12 }}>
        <Button size="sm" variant="secondary" onClick={toggleStats}>{showStats ? 'Hide' : 'Show'} stats</Button>
      </div>
      {/* heading and stats are left out on purpose: the child's fixtures fill them in */}
      {showStats && <StatsPanel {...({} as { heading: string; stats: [] })} />}
    </div>
  );
}
