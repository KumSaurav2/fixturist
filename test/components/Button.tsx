import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger';
  size: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}

export function Button({ variant = 'primary', size, loading, icon, children, ...rest }: ButtonProps) {
  return <button data-variant={variant} data-size={size} {...rest}>{loading ? '…' : icon}{children}</button>;
}
