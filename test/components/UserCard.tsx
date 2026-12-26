import { memo } from 'react';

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
  onFollow: (id: string) => void;
  isOpen?: boolean;
  footer?: React.ReactElement;
  status: Status;
}

export enum Status { Online = 'online', Away = 'away' }

const UserCard = memo(function UserCard({ user, onFollow }: Props) {
  return <div onClick={() => onFollow(user.id)}>{user.name}</div>;
});
export default UserCard;
