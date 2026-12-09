import type { ReactNode } from 'react';

export function formatLabel(value: string): string {
  return value.toLowerCase().replace(/_/g, ' ').replace(/^./, (first) => first.toUpperCase());
}

export function initials(name: string): string {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
}

export function formatDateTime(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

export function statusTone(value: string): string {
  if (['SUCCEEDED', 'COMPLETED', 'APPROVE', 'LOW', 'AUTO_COMPLETE'].includes(value)) return 'positive';
  if (['FAILED', 'REJECT', 'HIGH', 'POTENTIAL_MATCH'].includes(value)) return 'negative';
  if (['RETRYING', 'MEDIUM', 'MANUAL_REVIEW', 'AWAITING_HUMAN_REVIEW', 'INDICATOR',
    'ADDITIONAL_INFORMATION_REQUIRED', 'REQUEST_ADDITIONAL_INFORMATION'].includes(value)) return 'warning';
  if (value === 'RUNNING') return 'info';
  return 'neutral';
}

export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={`badge ${statusTone(value)}`}><span className="badge-dot" aria-hidden="true" />{label ?? formatLabel(value)}</span>;
}

export function Glyph({ children }: { children: ReactNode }) {
  return <span className="glyph" aria-hidden="true">{children}</span>;
}

export function Notice({ children, kind = 'info' }: { children: ReactNode; kind?: 'error' | 'success' | 'info' }) {
  return <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function Fields({ values }: { values: [string, ReactNode][] }) {
  return <dl className="fields">{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
