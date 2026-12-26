import { useNavigate } from 'react-router-dom';

export function NavBar({ title }: { title: string }) {
  const navigate = useNavigate();
  return (
    <nav style={{ display: 'flex', gap: 12, padding: 8, borderBottom: '1px solid #e5e7eb', marginBottom: 12 }}>
      <strong>{title}</strong>
      <button onClick={() => navigate('/settings')}>Settings</button>
    </nav>
  );
}
