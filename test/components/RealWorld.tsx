// Shapes found auditing a large MobX + styled-components app.
import { forwardRef, type ComponentType, type ForwardRefExoticComponent, type RefAttributes } from 'react';

export class UserStore {
  name = 'Asha';
  isLoggedIn = true;
  private secret = 'x';
  profile: ProfileModel = new ProfileModel();
  get displayName(): string {
    return this.name;
  }
  fetchUser(): Promise<void> {
    return Promise.resolve();
  }
  logout = (): void => {};
}

export class ProfileModel {
  bio = '';
  avatar: AvatarModel = new AvatarModel();
  save(): void {}
}

export class AvatarModel {
  url = '';
  owner?: ProfileModel;
}

interface Condition {
  label: string;
  and: Condition[];
}

type TimerProps =
  | { startTime: string; durationInSec: undefined }
  | { startTime: string; durationInSec: number };

interface Props {
  store: UserStore;
  conditions: Condition[];
  timer: TimerProps;
  icon: ForwardRefExoticComponent<{ size?: number } & RefAttributes<SVGSVGElement>>;
  shouldShowFooter?: boolean;
  options: object;
}

export function StoreCard({ store }: Props) {
  return <div>{store.displayName}</div>;
}

function Inner(_props: { title: string }) {
  return <span />;
}
const withLogging = <P extends object>(C: ComponentType<P>): ComponentType<P> => C;
export const Wrapped = withLogging(Inner);

// A HOC is not a component even though its return type mentions Element.
export const withTracking = (C: ComponentType) => (props: object) => <C {...props} />;
export const Forwarded = forwardRef<HTMLDivElement, { label: string }>((p, ref) => <div ref={ref}>{p.label}</div>);
