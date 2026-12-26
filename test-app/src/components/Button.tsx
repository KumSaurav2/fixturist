import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger';
  size: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}

export function Button({ variant = 'primary', size, loading, icon, children, className, ...rest }: ButtonProps) {
  return (
    <button className={`btn btn-${size} btn-${variant} ${className ?? ''}`} disabled={loading || rest.disabled} {...rest}>
      {loading ? '⏳' : icon ? <span aria-hidden>★</span> : null}
      {children}
    </button>
  );
}
