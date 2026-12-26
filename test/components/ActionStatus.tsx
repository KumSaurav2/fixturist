// Mirrors real-world props typed with the loose built-in callable types.
interface ActionStatusViewProps {
  title?: string;
  onButtonClick?: Function;
  onRetry: CallableFunction;
  factory?: NewableFunction;
  meta?: { [Symbol.iterator]?: () => Iterator<number>; label: string };
}

export default function ActionStatusView({ title, onButtonClick }: ActionStatusViewProps) {
  return <button onClick={() => onButtonClick?.()}>{title}</button>;
}
