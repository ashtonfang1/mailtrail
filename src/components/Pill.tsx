import type { ReactNode } from 'react';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'muted' | 'accent';

export function Pill({ tone = 'muted', children }: { tone?: Tone | string; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}
