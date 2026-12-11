// The UI parts of the customer app (Tailwind).
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';

const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(' ');

export const Card = ({ children, className }: { children: ReactNode; className?: string }) => (
  <section className={cx('rounded-2xl border border-stone-200 bg-white p-6 shadow-sm', className)}>{children}</section>
);

export const PageTitle = ({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {subtitle && <p className="mt-1 text-stone-600">{subtitle}</p>}
    </div>
    {actions}
  </div>
);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  busy?: boolean;
};

export const Button = ({ variant = 'primary', size = 'md', busy, className, children, disabled, ...p }: ButtonProps) => (
  <button
    className={cx(
      'inline-flex items-center justify-center gap-2 rounded-xl font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50',
      { sm: 'px-3 py-1.5 text-sm', md: 'px-4 py-2 text-sm', lg: 'px-5 py-3 text-base' }[size],
      {
        primary: 'bg-teal-700 text-white hover:bg-teal-800',
        secondary: 'border border-stone-300 bg-white text-stone-800 hover:bg-stone-50',
        ghost: 'text-teal-800 hover:bg-teal-50',
        danger: 'bg-rose-600 text-white hover:bg-rose-700',
      }[variant],
      className,
    )}
    disabled={disabled || busy}
    {...p}
  >
    {busy && <Spinner />}
    {children}
  </button>
);

export const Spinner = ({ className }: { className?: string }) => (
  <span
    aria-hidden
    className={cx('inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent', className)}
  />
);

export const Field = ({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) => (
  <label className="block">
    <span className="mb-1.5 block text-sm font-medium text-stone-800">{label}</span>
    {children}
    {error ? (
      <span className="mt-1.5 block text-sm text-rose-700">{error}</span>
    ) : (
      hint && <span className="mt-1.5 block text-sm text-stone-500">{hint}</span>
    )}
  </label>
);

const inputStyle =
  'w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-stone-100';

export const Input = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input className={cx(inputStyle, className)} {...p} />;

export const TextArea = ({ className, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea className={cx(inputStyle, 'font-mono text-sm', className)} {...p} />
);

export const Select = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select className={cx(inputStyle, className)} {...p} />;

export const Notice = ({ kind = 'info', title, children }: { kind?: 'info' | 'warn' | 'error' | 'ok'; title?: string; children: ReactNode }) => (
  <div
    role={kind === 'error' ? 'alert' : 'status'}
    className={cx(
      'rounded-xl border px-4 py-3 text-sm',
      {
        info: 'border-sky-200 bg-sky-50 text-sky-950',
        warn: 'border-amber-200 bg-amber-50 text-amber-950',
        error: 'border-rose-200 bg-rose-50 text-rose-950',
        ok: 'border-emerald-200 bg-emerald-50 text-emerald-950',
      }[kind],
    )}
  >
    {title && <p className="mb-0.5 font-semibold">{title}</p>}
    <div className="space-y-1">{children}</div>
  </div>
);

export const Badge = ({ tone = 'stone', children }: { tone?: 'stone' | 'teal' | 'amber' | 'sky' | 'rose' | 'emerald'; children: ReactNode }) => (
  <span
    className={cx(
      'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
      {
        stone: 'bg-stone-100 text-stone-700',
        teal: 'bg-teal-50 text-teal-800',
        amber: 'bg-amber-50 text-amber-800',
        sky: 'bg-sky-50 text-sky-800',
        rose: 'bg-rose-50 text-rose-800',
        emerald: 'bg-emerald-50 text-emerald-800',
      }[tone],
    )}
  >
    {children}
  </span>
);

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? 'Copied' : label}
    </Button>
  );
}

/** A modal dialog. Escape and a click on the background close it. */
export function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="m-auto w-full max-w-lg rounded-2xl bg-white p-0 text-stone-900 shadow-xl backdrop:bg-stone-900/40"
    >
      <div className="p-6">
        <h2 className="mb-4 text-lg font-semibold">{title}</h2>
        {open && children}
      </div>
    </dialog>
  );
}

/** A row of label and value, for a summary. */
export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 py-1.5">
    <dt className="text-sm text-stone-600">{label}</dt>
    <dd className="text-right font-medium">{children}</dd>
  </div>
);

export const Mono = ({ children, className }: { children: ReactNode; className?: string }) => (
  <code className={cx('break-all font-mono text-sm', className)}>{children}</code>
);
