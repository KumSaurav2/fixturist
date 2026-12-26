import { memo } from 'react';
import { Button } from './Button';

export enum Status {
  Online = 'online',
  Away = 'away',
}

export interface User {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
  createdAt: Date;
  tags: string[];
  manager?: User;
  stats: { followers: number; rating: number };
}

interface Props {
  user: User;
  status: Status;
  onFollow: (id: string) => void;
  compact?: boolean;
}

const UserCard = memo(function UserCard({ user, status, onFollow, compact }: Props) {
  return (
    <div className="card">
      <img src={user.avatarUrl} alt="" />
      <div>
        <h3>{user.name || <span className="empty">No name</span>}</h3>
        <p>{user.email}</p>
        <span className={`status status-${status}`}>● {status}</span>
        {!compact && (
          <>
            <div className="tags">
              {user.tags.length === 0 ? <span className="empty">No tags</span> : user.tags.map((t) => <span className="tag" key={t}>{t}</span>)}
            </div>
            <p>{user.stats.followers} followers · ★ {user.stats.rating} · joined {user.createdAt.toLocaleDateString()}</p>
          </>
        )}
        <div style={{ marginTop: 8 }}>
          <Button size="sm" onClick={() => onFollow(user.id)}>Follow</Button>
        </div>
      </div>
    </div>
  );
});

export default UserCard;
