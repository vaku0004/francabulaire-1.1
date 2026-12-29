import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Flame, BookOpen, User as UserIcon, Cloud, Upload, LogIn, LogOut, Loader2, Home, Layers, Search,
  BarChart3, Library, Zap, Plus, Bookmark, ChevronDown, RefreshCw, Languages, AlertCircle,
} from 'lucide-react';
import { AppModel, Lang, Page, PAGES } from './model';
import { cx, fmt } from './ui';

interface Account {
  name: string | null;
  signedIn: boolean;
  busy: boolean;
  syncing: boolean;
  error: string | null;
  login: () => void;
  logout: () => void;
}

export function Header({ m, account }: { m: AppModel; account: Account }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <header className="sticky top-0 z-40 bg-paper/90 backdrop-blur-xl shadow-[0_1px_8px_rgb(0_0_0/0.04)]">
      <div className="h-16 lg:h-20 max-w-[1228px] mx-auto px-5 md:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-6 xl:gap-10 min-w-0">
          <button onClick={() => m.go('accueil')} className="flex items-baseline font-serif text-[22px] lg:text-2xl font-medium tracking-tight" aria-label="Francabulaire, accueil">
            Francabulaire<span className="w-2 h-2 rounded-full bg-apricot ml-1" />
          </button>
          <nav className="hidden lg:flex items-center gap-1" aria-label="Navigation principale">
            {PAGES.map(p => (
              <button
                key={p.id}
                onClick={() => m.go(p.id)}
                aria-current={m.page === p.id ? 'page' : undefined}
                className={cx(
                  'px-3.5 py-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-colors',
                  m.page === p.id ? 'bg-well-3 text-ink' : 'text-cocoa hover:text-ink hover:bg-well',
                )}
              >
                {p.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2 md:gap-3 shrink-0">
          <button
            onClick={() => m.go('statistiques')}
            className="flex items-center gap-1.5 bg-well px-3 md:px-4 py-1.5 rounded-full shadow-chip text-[13px] font-medium whitespace-nowrap hover:bg-well-2 transition-colors"
            title={`${m.streak} jours d'affilée`}
          >
            <Flame size={16} className="text-terracotta" />{fmt(m.streak)} j
          </button>
          <button
            onClick={() => m.go('anthologie')}
            className="hidden sm:flex items-center gap-1.5 bg-well px-4 py-1.5 rounded-full shadow-chip text-[13px] font-medium whitespace-nowrap hover:bg-well-2 transition-colors"
            title="Toute votre bibliothèque"
          >
            <BookOpen size={16} className="text-slate-500" />{fmt(m.words.length)} mots
          </button>

          <div className="relative" ref={ref}>
            <button
              onClick={() => setOpen(o => !o)}
              aria-expanded={open}
              aria-label="Compte"
              className="relative w-9 h-9 rounded-full bg-terracotta text-white flex items-center justify-center shadow-[0_2px_6px_rgb(157_68_0/0.25)] hover:bg-terracotta-deep transition-colors"
            >
              {account.busy ? <Loader2 size={17} className="animate-spin" /> : <UserIcon size={17} />}
              {account.signedIn && (
                <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 bg-white rounded-full flex items-center justify-center shadow-sm">
                  <Cloud size={10} className={account.syncing ? 'text-apricot animate-pulse' : 'text-emerald-500'} />
                </span>
              )}
            </button>

            {(open || account.error) && (
              <div className="absolute right-0 top-full mt-3 w-72 bg-white rounded-2xl shadow-float p-3 z-50">
                {account.error && (
                  <p className="flex gap-2 p-3 mb-2 rounded-xl bg-red-50 text-red-700 text-xs leading-relaxed">
                    <AlertCircle size={15} className="shrink-0 mt-0.5" />{account.error}
                  </p>
                )}
                <div className="px-3 py-2">
                  <p className="font-serif text-lg leading-tight">{account.signedIn ? account.name || 'Connecté' : 'Mode invité'}</p>
                  <p className="text-xs text-muted mt-0.5">
                    {account.signedIn
                      ? account.syncing ? 'Synchronisation en cours…' : 'Mots synchronisés'
                      : 'Vos mots restent dans ce navigateur'}
                  </p>
                </div>
                <MenuItem icon={Upload} onClick={() => { setOpen(false); m.openImport(); }}>Importer des mots</MenuItem>
                {account.signedIn
                  ? <MenuItem icon={LogOut} onClick={() => { setOpen(false); account.logout(); }}>Se déconnecter</MenuItem>
                  : <MenuItem icon={LogIn} onClick={() => { setOpen(false); account.login(); }}>Se connecter avec Google</MenuItem>}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Today's progress, always in sight */}
      <div className="h-0.5 bg-transparent" title={`${m.daily.reviewedToday} / ${m.daily.totalToday} aujourd'hui`}>
        <motion.div initial={false} animate={{ width: `${m.daily.progress}%` }} className="h-full bg-apricot rounded-r-full" />
      </div>
    </header>
  );
}

function MenuItem({ icon: Icon, onClick, children }: { icon: typeof Upload; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-medium text-left hover:bg-well transition-colors">
      <Icon size={16} className="text-terracotta" />{children}
    </button>
  );
}

const ICONS: Record<Page, typeof Home> = {
  accueil: Home, pratique: Layers, dictionnaire: Search, statistiques: BarChart3, anthologie: Library,
};

export function BottomNav({ m }: { m: AppModel }) {
  return (
    <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-xl shadow-[0_-2px_16px_rgb(34_36_40/0.07)] pb-[env(safe-area-inset-bottom)]" aria-label="Navigation">
      <div className="grid grid-cols-5 max-w-lg mx-auto">
        {PAGES.map(p => {
          const Icon = ICONS[p.id];
          const on = m.page === p.id;
          return (
            <button key={p.id} onClick={() => m.go(p.id)} aria-current={on ? 'page' : undefined} className="flex flex-col items-center gap-1 pt-2 pb-2.5">
              <span className={cx('w-12 h-7 rounded-full flex items-center justify-center transition-colors', on ? 'bg-apricot-pale text-terracotta' : 'text-slate-500')}>
                <Icon size={18} />
              </span>
              <span className={cx('text-[10px] font-medium', on ? 'text-terracotta' : 'text-slate-500')}>{p.short}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/** Floating quick actions on the right edge (home mockup) */
export function QuickRail({ m }: { m: AppModel }) {
  const combo = m.activities.find(a => a.key === 'combo');
  const items = [
    { icon: Zap, label: 'Session complète', run: () => combo?.start() },
    { icon: Plus, label: 'Importer des mots', run: m.openImport },
    { icon: Search, label: 'Chercher un mot', run: () => m.go('dictionnaire') },
    { icon: Bookmark, label: 'Ma bibliothèque', run: () => m.go('anthologie') },
  ];
  return (
    <div className="hidden min-[1360px]:flex fixed right-4 top-1/2 -translate-y-1/2 z-30 flex-col gap-1 p-1.5 rounded-full bg-white/90 backdrop-blur-md shadow-float">
      {items.map(({ icon: Icon, label, run }) => (
        <button key={label} onClick={run} title={label} aria-label={label} className="w-10 h-10 rounded-full flex items-center justify-center text-terracotta hover:bg-apricot-pale transition-colors">
          <Icon size={18} />
        </button>
      ))}
    </div>
  );
}

export function Footer({ m, languages, setLanguage, signedIn, reset }: {
  m: AppModel; languages: Lang[]; setLanguage: (id: string) => void; signedIn: boolean; reset: () => void;
}) {
  return (
    <footer className="mt-16 bg-well pb-20 lg:pb-0">
      <div className="max-w-[1228px] mx-auto px-5 md:px-6 py-7 flex flex-col md:flex-row md:items-center justify-between gap-5 text-xs text-cocoa">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex items-baseline font-serif text-lg text-ink">Francabulaire<span className="w-1.5 h-1.5 rounded-full bg-apricot ml-1" /></span>
          <span className="flex items-center gap-1.5">
            <span className={cx('w-1.5 h-1.5 rounded-full', signedIn ? 'bg-emerald-500' : 'bg-apricot')} />
            {signedIn ? 'Synchronisation active' : 'Stockage local'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <label className="relative flex items-center gap-2 bg-white rounded-full pl-4 pr-9 py-2 shadow-chip">
            <Languages size={14} className="text-terracotta" />
            <span className="sr-only">Langue de traduction</span>
            <select value={m.lang.id} onChange={e => setLanguage(e.target.value)} className="appearance-none bg-transparent font-medium text-ink outline-none pr-1">
              {languages.map(l => <option key={l.id} value={l.id}>Français → {l.name}</option>)}
            </select>
            <ChevronDown size={14} className="absolute right-3.5 pointer-events-none" />
          </label>
          <span>© {new Date().getFullYear()} Francabulaire · v3.0</span>
          <button onClick={reset} className="p-2 -m-1 rounded-full text-red-300 hover:text-red-500 hover:bg-red-50 transition-colors" title="Réinitialiser et mettre à jour l'application" aria-label="Réinitialiser l'application">
            <RefreshCw size={13} />
          </button>
        </div>
      </div>
    </footer>
  );
}
