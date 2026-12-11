// The UI parts of the customer app (Tailwind).
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';

const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(' ');

export const Card = ({ children, className }: { children: ReactNode; className?: string }) => (
  <section className={cx('rounded-2xl border border-moss-200 bg-white p-6 shadow-sm', className)}>{children}</section>
);

export const PageTitle = ({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      {subtitle && <p className="mt-2 text-lg text-moss-600">{subtitle}</p>}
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
      'inline-flex items-center justify-center gap-2 rounded-xl font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ring disabled:cursor-not-allowed disabled:opacity-50',
      { sm: 'px-3 py-1.5 text-sm', md: 'px-4 py-2 text-sm', lg: 'px-5 py-3 text-base' }[size],
      {
        primary: 'bg-brand text-brand-ink hover:bg-brand-hover',
        secondary: 'border border-moss-300 bg-white text-moss-800 hover:bg-moss-50',
        ghost: 'text-brand-text hover:bg-brand-soft',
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
    <span className="mb-1.5 block text-sm font-medium text-moss-800">{label}</span>
    {children}
    {error ? (
      <span className="mt-1.5 block text-sm text-rose-700">{error}</span>
    ) : (
      hint && <span className="mt-1.5 block text-sm text-moss-500">{hint}</span>
    )}
  </label>
);

const inputStyle =
  'w-full rounded-xl border border-moss-300 bg-white px-3.5 py-2.5 text-base focus:border-brand-ring focus:outline-none focus:ring-2 focus:ring-brand-ring/30 disabled:bg-moss-100';

export const Input = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input className={cx(inputStyle, className)} {...p} />;

export const TextArea = ({ className, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea className={cx(inputStyle, 'font-mono text-sm', className)} {...p} />
);

export const Select = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select className={cx(inputStyle, className)} {...p} />;

type NoticeKind = 'info' | 'warn' | 'error' | 'ok';

const NOTICE: Record<NoticeKind, { box: string; title: string; icon: ReactNode }> = {
  info: {
    box: 'border-sky-200 bg-sky-50 text-sky-950',
    title: 'text-sky-800',
    icon: <path d="M12 16v-4M12 8h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z" />,
  },
  warn: {
    box: 'border-amber-200 bg-amber-50 text-amber-950',
    title: 'text-amber-800',
    icon: <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01" />,
  },
  error: {
    box: 'border-rose-200 bg-rose-50 text-rose-950',
    title: 'text-rose-800',
    icon: <path d="M15 9l-6 6M9 9l6 6M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z" />,
  },
  ok: {
    box: 'border-emerald-200 bg-emerald-50 text-emerald-950',
    title: 'text-emerald-800',
    icon: <path d="M22 11.1V12a10 10 0 1 1-5.9-9.1M22 4 12 14l-3-3" />,
  },
};

/**
 * A message box. With a title, it shows an icon and the title in the color of
 * the kind. `action`: a button on the right (NoticeAction).
 */
export const Notice = ({
  kind = 'info',
  title,
  action,
  children,
}: {
  kind?: NoticeKind;
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) => {
  const k = NOTICE[kind];
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={cx('notice rounded-xl border px-4 py-3 text-sm', k.box)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className={cx('flex min-w-0 flex-1 gap-3', !title && 'items-center')}>
          {title && (
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={cx('mt-px shrink-0', k.title)}
              aria-hidden
            >
              {k.icon}
            </svg>
          )}
          <div className="min-w-0 flex-1">
            {title && <p className={cx('mb-0.5 font-semibold', k.title)}>{title}</p>}
            <div className="space-y-1">{children}</div>
          </div>
        </div>
        {action && <div className={cx('shrink-0', k.title)}>{action}</div>}
      </div>
    </div>
  );
};

/** A button in a Notice: an outline in the color of the notice. */
export const NoticeAction = ({ className, ...p }: ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button className={cx('notice-action rounded-xl border px-4 py-2 text-sm font-medium', className)} {...p} />
);

export const Badge = ({ tone = 'neutral', children }: { tone?: 'neutral' | 'brand' | 'amber' | 'sky' | 'rose' | 'emerald'; children: ReactNode }) => (
  <span
    className={cx(
      'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
      {
        neutral: 'bg-moss-100 text-moss-700',
        brand: 'bg-brand-soft text-brand-text',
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

export function CopyButton({ text, label = 'Copy', size = 'sm' }: { text: string; label?: string; size?: ButtonProps['size'] }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size={size}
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
      className="m-auto w-full max-w-lg rounded-2xl bg-white p-0 text-moss-900 shadow-xl backdrop:bg-moss-900/40"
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
    <dt className="text-sm text-moss-600">{label}</dt>
    <dd className="text-right font-medium">{children}</dd>
  </div>
);

export const Mono = ({ children, className }: { children: ReactNode; className?: string }) => (
  <code className={cx('break-all font-mono text-sm', className)}>{children}</code>
);
