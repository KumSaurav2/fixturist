import { forwardRef } from 'react';

type AlertProps =
  | { kind: 'info'; message: string }
  | { kind: 'error'; message: string; retry: () => void };

export const Alert = forwardRef<HTMLDivElement, AlertProps>((props, ref) => (
  <div ref={ref}>{props.message}</div>
));

export const Spinner = () => <span>loading</span>;

function Internal() { return <i /> }
export { Internal as Hidden };
export const helper = () => 1;
