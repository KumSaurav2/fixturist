import { forwardRef } from 'react';

type AlertProps =
  | { kind: 'info'; message: string }
  | { kind: 'error'; message: string; retry: () => void };

export const Alert = forwardRef<HTMLDivElement, AlertProps>((props, ref) => (
  <div ref={ref} role="alert" className={`alert alert-${props.kind}`}>
    <span>{props.message}</span>
    {props.kind === 'error' && <button onClick={props.retry}>Retry</button>}
  </div>
));

export function Crashy({ items }: { items: string[] }) {
  if (items.length === 0) throw new Error('Crashy needs at least one item');
  return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>;
}
