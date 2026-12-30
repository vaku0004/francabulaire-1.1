import React, { useId } from 'react';
import type { CefrLevel, ReviewGrade, Word } from '../types';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/** The rotating seal. `solid` = apricot disc with the text on it; otherwise text orbiting a small disc. */
export function Stamp({ text, children, solid = false, className }: {
  text: string; children: React.ReactNode; solid?: boolean; className?: string;
}) {
  const id = useId();
  const r = solid ? 45 : 47;
  return (
    <div
      className={cx(
        'relative w-28 h-28 shrink-0 rounded-full flex items-center justify-center select-none',
        solid && 'bg-apricot shadow-stamp',
        className,
      )}
    >
      <svg className="absolute inset-0 w-full h-full stamp-spin" viewBox="0 0 120 120" aria-hidden="true">
        <path id={id} fill="none" d={`M ${60 - r},60 a ${r},${r} 0 1,1 ${r * 2},0 a ${r},${r} 0 1,1 ${-r * 2},0`} />
        <text className={cx('uppercase font-semibold', solid ? 'fill-terracotta-deep' : 'fill-terracotta')} fontSize="9.5">
          {/* textLength closes the ring exactly, whatever the wording */}
          <textPath href={`#${id}`} textLength={2 * Math.PI * r - 4} lengthAdjust="spacing">{text}</textPath>
        </text>
      </svg>
      {children}
    </div>
  );
}

export function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cx('eyebrow flex items-center gap-2', className ?? 'text-terracotta')}>
      <span className="w-1.5 h-1.5 rounded-full bg-apricot shrink-0" />
      <span>{children}</span>
    </p>
  );
}

const BTN = 'inline-flex items-center justify-center gap-2 rounded-full text-[13px] font-medium transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none';
export const btn = {
  primary: cx(BTN, 'px-6 py-3 bg-ink text-white hover:bg-ink-2 shadow-[0_12px_24px_-6px_rgb(34_36_40/0.25)]'),
  secondary: cx(BTN, 'px-5 py-3 bg-white text-ink hover:bg-well-2 shadow-chip'),
  soft: cx(BTN, 'px-5 py-3 bg-well-2 text-ink hover:bg-well-3'),
  small: cx(BTN, 'px-4 py-1.5 bg-well text-ink hover:bg-well-2 shadow-chip'),
};

export function Bars({ className, color = 'bg-[#344510]', live }: { className?: string; color?: string; live?: boolean }) {
  return (
    <div className={cx('flex items-center justify-center gap-1', className)} aria-hidden="true">
      {[25, 50, 75, 100, 58, 83, 42, 67, 33, 17].map((h, i) => (
        <span
          key={i}
          className={cx('w-1 rounded-full', color, live && 'animate-pulse')}
          style={{ height: `${h}%`, animationDelay: `${i * 90}ms` }}
        />
      ))}
    </div>
  );
}

export function Cefr({ level, className }: { level?: CefrLevel; className?: string }) {
  if (!level) return null;
  return <span title="Niveau CECRL" className={className}>{level}</span>;
}

/** "Verbe", "Nom féminin", "Expression"… — only what the entry itself says */
export function kindOf(w: Word): string {
  if (w.word.trim().replace(/^(se |s'|s’|le |la |les |l'|l’|un |une |des )/i, '').includes(' ')) return 'Expression';
  if (w.infinitive) return 'Verbe';
  if (w.gender === 'm') return w.isPlural ? 'Nom masculin pluriel' : 'Nom masculin';
  if (w.gender === 'f') return w.isPlural ? 'Nom féminin pluriel' : 'Nom féminin';
  return 'Mot';
}

export const fmt = (n: number) => n.toLocaleString('fr-FR');

/** Russian plural: 1 слово, 2 слова, 5 слов */
export function ru(n: number, one: string, few: string, many: string) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** The five memory states, in one place so every page shows the same names and colours */
export const MEMORY = [
  { key: 'mastered', label: 'Appris', bar: 'bg-ink', hex: '#2e3036' },
  { key: 'remembered', label: 'Retenus', bar: 'bg-apricot', hex: '#f98743' },
  { key: 'almost', label: 'Fragiles', bar: 'bg-[#f0c95c]', hex: '#f0c95c' },
  { key: 'forgotten', label: 'Oubliés', bar: 'bg-danger', hex: '#ba1a1a' },
  { key: 'fresh', label: 'Nouveaux', bar: 'bg-[#c6c6cb]', hex: '#c6c6cb' },
] as const;

/** After the reveal: the grade already saved, one click away from being corrected */
export function Correction({ given, commit, correct, className }: {
  given: ReviewGrade | null; commit: 'known' | 'unknown' | null; correct: (g: ReviewGrade) => void; className?: string;
}) {
  const options: [ReviewGrade, string][] = [
    ['remembered', commit === 'known' ? 'Je savais' : 'En fait, je savais'],
    ['almost', 'Presque'],
    ['forgotten', commit === 'known' ? 'Je me suis trompée' : 'Je ne savais pas'],
  ];
  return (
    <div role="group" aria-label="Corriger la réponse" className={cx('flex flex-wrap gap-1', className)}>
      {options.map(([g, label]) => (
        <button
          key={g}
          onClick={() => correct(g)}
          aria-pressed={given === g}
          className={cx('px-2 sm:px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors', given === g ? 'bg-well-3 text-ink' : 'text-cocoa underline decoration-line underline-offset-4 hover:bg-well-2 hover:text-ink')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
