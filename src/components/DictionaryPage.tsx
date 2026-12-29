import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Search, X, Keyboard, Loader2, CircleCheck, History, Volume2, BookOpenText, Quote, Clock, Bookmark, Edit2, Trash2,
  Network, Sparkles, Plus, Check, Brain, AlertCircle, ArrowUpRight,
} from 'lucide-react';
import type { Word, Collocation } from '../types';
import { AppModel } from './model';
import { btn, cx, Eyebrow, fmt, kindOf, MEMORY, Stamp } from './ui';

export interface DictionaryModel {
  query: string;
  setQuery: (q: string) => void;
  submit: () => void;
  retry: () => void;
  searching: boolean;
  error: string | null;
  suggestions: string[];
  accents: boolean;
  toggleAccents: () => void;
  result: Word | null;
  draft: { state: 'pending' | 'skipped'; secondsLeft: number } | null;
  addDraft: () => void;
  skipDraft: () => void;
  loadingPhrases: boolean;
  morePhrases: () => void;
  isPhraseSaved: (c: Collocation) => boolean;
  savePhrase: (c: Collocation) => void;
  openInLibrary: (w: Word) => void;
}

type Filter = 'all' | 'phrases' | 'verbs' | 'nouns' | 'advanced' | 'recent';
const WEEK = 7 * 86_400_000;
const FILTERS: { id: Filter; label: string; test: (w: Word) => boolean }[] = [
  { id: 'all', label: 'Toutes les catégories', test: () => true },
  { id: 'phrases', label: 'Expressions', test: w => kindOf(w) === 'Expression' },
  { id: 'verbs', label: 'Verbes', test: w => kindOf(w) === 'Verbe' },
  { id: 'nouns', label: 'Noms', test: w => kindOf(w).startsWith('Nom') },
  { id: 'advanced', label: 'Niveau C1–C2', test: w => w.cefr === 'C1' || w.cefr === 'C2' },
  { id: 'recent', label: 'Récents', test: w => w.created_at > Date.now() - WEEK },
];
const LEVEL = 'bg-white text-[#713f12] px-2.5 py-0.5 rounded-full text-[11px] font-bold shadow-sm';
const ROUND = 'w-9 h-9 rounded-full bg-[#fef08a] text-[#713f12] hover:bg-white flex items-center justify-center transition-colors shadow-sm';

export default function DictionaryPage({ m, d }: { m: AppModel; d: DictionaryModel }) {
  const input = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const w = d.result;

  // Opening the page is always about looking something up. Touch screens keep their keyboard closed.
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) input.current?.focus({ preventScroll: true });
  }, []);

  const addedToday = useMemo(() => {
    const today = m.dayKey(new Date());
    return m.words.filter(x => m.dayKey(new Date(x.created_at)) === today).length;
  }, [m.words]);
  const newest = useMemo(() => [...m.words].sort((a, b) => b.created_at - a.created_at), [m.words]);
  const recentCount = useMemo(() => newest.filter(FILTERS[5].test).length, [newest]);

  return (
    <div className="max-w-[1228px] mx-auto px-5 md:px-6">
      <div className="pt-6 md:pt-8 pb-6 flex items-start justify-between gap-6">
        <div className="max-w-[760px]">
          <Eyebrow className="hidden sm:flex text-terracotta">Cabinet d’étude lexicale • Apprentissage du français</Eyebrow>
          <h1 className="mt-2 font-serif text-[34px] leading-[42px] md:text-[56px] md:leading-[70px] tracking-tight">Dictionnaire Intelligent<span className="text-apricot">.</span></h1>
          <p className="mt-1 font-serif italic text-xl md:text-2xl leading-8 text-cocoa">
            {m.isRussian ? 'Изучение французской лексики, коллокаций и идиом.' : 'Mots, collocations et expressions du français.'}
          </p>
          <p className="hidden sm:block mt-2 text-[15px] md:text-[17px] leading-7 text-slate-500">Un mot ou une phrase, en français ou en {m.lang.name.toLowerCase()} : traduction, exemple et expressions courantes.</p>
        </div>
        <Stamp solid text="Mots ajoutés aujourd’hui • Édition du jour • " className="hidden md:flex mt-2">
          <span className="w-14 h-14 rounded-full bg-white flex flex-col items-center justify-center leading-none">
            <span className="font-serif text-xl font-semibold text-terracotta leading-none">+{addedToday}</span>
            <span className="text-[9.5px] font-semibold uppercase text-slate-500 mt-1">{addedToday > 1 ? 'mots' : 'mot'}</span>
          </span>
        </Stamp>
      </div>

      {/* Search */}
      <div className="rounded-2xl bg-white p-3 md:p-4 shadow-[0_20px_48px_-10px_rgb(157_68_0/0.14),0_8px_24px_-4px_rgb(34_36_40/0.06)]">
        <div className="flex items-center gap-2 md:gap-3">
          <button onClick={d.submit} title="Rechercher" aria-label="Rechercher" className="w-11 h-11 rounded-xl bg-apricot-pale/70 text-terracotta flex items-center justify-center shrink-0 hover:bg-terracotta hover:text-white transition-colors"><Search size={22} /></button>
          <input
            ref={input}
            id="fr_word_input"
            type="text"
            autoComplete="off"
            aria-label="Mot à chercher"
            placeholder={`Mot français ou ${m.lang.name.toLowerCase()}…`}
            value={d.query}
            onChange={e => d.setQuery(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && d.submit()}
            className="flex-1 min-w-0 px-4 py-2.5 rounded-xl border-2 border-terracotta/20 focus:border-terracotta/60 outline-none font-serif text-xl md:text-[22px] placeholder:text-slate-400 placeholder:text-lg transition-colors"
          />
          {d.searching && <Loader2 size={20} className="animate-spin text-terracotta shrink-0" />}
          {d.query && !d.searching && (
            <button onClick={() => { d.setQuery(''); input.current?.focus(); }} title="Effacer" aria-label="Effacer la saisie" className="w-9 h-9 rounded-full text-slate-500 hover:bg-well-2 flex items-center justify-center shrink-0"><X size={18} /></button>
          )}
          <button onClick={d.toggleAccents} title="Clavier d'accents" aria-pressed={d.accents} aria-label="Clavier d'accents" className={cx('w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors', d.accents ? 'bg-apricot-pale text-terracotta' : 'text-slate-500 hover:bg-well-2')}><Keyboard size={18} /></button>
          <kbd className="hidden md:block bg-well-3 px-2.5 py-1 rounded-lg text-[11px] font-bold font-sans">⌘ K</kbd>
        </div>
        <AnimatePresence initial={false}>
          {d.accents && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
              <div className="flex flex-wrap gap-1.5 pt-3">
                {['é', 'à', 'è', 'ù', 'â', 'ê', 'î', 'ô', 'û', 'ë', 'ï', 'ü', 'ç', 'œ'].map(c => (
                  <button key={c} onClick={() => { d.setQuery(d.query + c); input.current?.focus(); }} className="w-9 h-9 rounded-lg bg-well font-serif text-lg hover:bg-apricot-pale transition-colors">{c}</button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Filters of the learner's own words */}
      <div className="mt-4 -mx-5 px-5 md:mx-0 md:px-0 flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
        <span className="eyebrow text-slate-500 !font-semibold mr-1 shrink-0">Corpus :</span>
        {FILTERS.map(f => {
          const on = filter === f.id && !d.query;
          return (
            <button key={f.id} onClick={() => { setFilter(f.id); d.setQuery(''); }} aria-pressed={on} className={cx('px-4 py-1.5 rounded-full text-[13px] font-medium shrink-0 flex items-center gap-1.5 shadow-chip transition-colors', on ? 'bg-apricot text-[#331100]' : 'bg-white text-cocoa hover:bg-well-2')}>
              {on && f.id !== 'recent' && <CircleCheck size={15} />}
              {f.id === 'recent' && <History size={15} />}
              {f.label}{f.id === 'recent' && ` (${recentCount})`}
            </button>
          );
        })}
      </div>

      <div className="mt-8 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <article className="relative overflow-hidden bg-coral rounded-2xl p-5 sm:p-10 shadow-deck flex flex-col gap-4 min-h-[420px]">
          <span className="absolute -right-8 -top-8 w-44 h-44 rounded-full bg-[#fef08a] opacity-50 blur-2xl pointer-events-none" />
          <div className="relative flex-1 flex flex-col gap-4" aria-live="polite">
            {w ? <Entry m={m} d={d} w={w} />
              : d.searching || (d.query.trim().length > 1 && !d.error) ? <State icon={<Sparkles size={26} className="animate-pulse" />} title="Traduction en cours…">La fiche se prépare : traduction, exemple, niveau.</State>
                : d.error ? (
                  <State icon={<AlertCircle size={26} />} title="Pas de fiche pour l’instant">
                    <span className="block">{d.error}</span>
                    {d.suggestions.length > 0 && <Suggestions d={d} />}
                    <button onClick={d.retry} className={cx(btn.primary, 'mt-5 !py-2.5')}>Réessayer</button>
                  </State>
                ) : <WordIndex m={m} d={d} words={newest} filter={filter} />}
          </div>
        </article>

        <aside className="flex flex-col gap-6">
          {w ? <Phrases d={d} w={w} /> : <ToRevisit m={m} d={d} />}
          {w ? <MemoryStatus m={m} w={w} /> : m.memory.total > 0 && <MemoryOverview m={m} />}
        </aside>
      </div>
    </div>
  );
}

function Entry({ m, d, w }: { m: AppModel; d: DictionaryModel; w: Word }) {
  const title = m.withArticle(w);
  const example = m.example(w);
  const exampleTr = m.exampleTranslation(w);
  const position = m.words.findIndex(x => x.id === w.id);
  return (
    <motion.div key={w.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex-1 flex flex-col gap-4">
      <div>
        <div className="flex items-center justify-between">
          <span className="eyebrow text-terracotta !font-bold">Français</span>
          {position >= 0 && <span className="flex items-center gap-1.5 text-[11px] text-[#854d0e]"><BookOpenText size={15} />Index № {fmt(position + 1)}</span>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-2">
          <h2 className={cx('font-serif text-[#422006] tracking-tight break-words', title.length > 24 ? 'text-[30px] leading-9 sm:text-4xl' : 'text-[40px] leading-[48px] sm:text-[56px] sm:leading-[64px]')}>{title}</h2>
          <div className="flex items-center gap-1.5">
            <button onClick={() => m.speak(title)} title="Écouter la prononciation" aria-label="Écouter la prononciation" className={ROUND}><Volume2 size={17} /></button>
            {w.cefr && <span className={LEVEL} title="Niveau CECRL">{w.cefr}</span>}
            {w.gender && w.gender !== 'none' && <span className={LEVEL} title={w.gender === 'm' ? 'Masculin' : 'Féminin'}>{w.gender.toUpperCase()}</span>}
          </div>
        </div>
        <p className="mt-1 text-[13px] italic text-[#713f12]">
          {kindOf(w).toLowerCase()}
          {w.infinitive && m.normalize(w.infinitive) !== m.normalize(w.word) && ` • infinitif : ${w.infinitive}${w.infinitiveTranslation ? ` (${w.infinitiveTranslation})` : ''}`}
        </p>
      </div>

      <div className="bg-white/90 rounded-xl p-4 sm:p-5">
        <p className="eyebrow text-slate-500 !font-semibold">{m.lang.name}</p>
        <p className="mt-1 font-serif text-2xl leading-snug font-medium break-words">{w.translation}</p>
      </div>

      {example && (
        <div className="bg-white/90 rounded-xl p-4 sm:p-5">
          <div className="flex items-center justify-between">
            <span className="eyebrow text-terracotta !font-bold flex items-center gap-1.5"><Quote size={14} />Exemple</span>
            <button onClick={() => m.speak(example)} className="flex items-center gap-1.5 text-[13px] font-medium text-terracotta hover:text-terracotta-deep"><Volume2 size={16} />Écouter</button>
          </div>
          <p className="mt-2 font-serif italic text-xl leading-relaxed">« {example} »</p>
          {exampleTr && <p className="mt-1 text-[15px] text-slate-500">({exampleTr})</p>}
        </div>
      )}

      {d.draft && (
        <div className="bg-white/90 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="flex items-center gap-2.5 text-[13px] leading-5 text-[#713f12]">
            <Clock size={19} className="text-terracotta shrink-0" />
            {d.draft.state === 'pending'
              ? <span>Ajouté à la base dans <b className="text-terracotta tabular-nums">{d.draft.secondsLeft} s</b>{!!w.collocations?.length && ', ou choisissez une expression'}</span>
              : <span>Le mot seul n’est pas ajouté à la base.</span>}
          </p>
          <div className="flex gap-1.5 shrink-0">
            <button onClick={d.addDraft} className="px-4 py-2 rounded-full bg-ink text-white text-xs font-semibold hover:bg-ink-2">{d.draft.state === 'pending' ? 'Ajouter' : 'Ajouter quand même'}</button>
            {d.draft.state === 'pending' && <button onClick={d.skipDraft} className="px-4 py-2 rounded-full bg-well-2 text-cocoa text-xs font-semibold hover:bg-well-3">Ne pas ajouter</button>}
          </div>
        </div>
      )}

      {d.suggestions.length > 0 && <Suggestions d={d} />}

      <div className="mt-auto pt-4 border-t border-[#ca8a04]/20 flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-[#713f12]">
          <span className="eyebrow !font-bold bg-white text-ink px-3.5 py-1 rounded-md">{w.status === 'mastered' ? 'Appris' : w.status === 'learning' ? 'En cours' : 'Nouveau'}</span>
          <span className="eyebrow !font-semibold">Révisions : {w.review_count}</span>
        </div>
        {!d.draft && (
          <div className="flex gap-1.5">
            <button onClick={() => d.openInLibrary(w)} title="Voir dans la bibliothèque" aria-label="Voir dans la bibliothèque" className={ROUND}><Bookmark size={16} /></button>
            <button onClick={() => m.edit(w)} title="Modifier" aria-label="Modifier" className={ROUND}><Edit2 size={16} /></button>
            <button onClick={() => m.remove(w.id)} title="Supprimer" aria-label="Supprimer" className={ROUND}><Trash2 size={16} /></button>
          </div>
        )}
      </div>
    </motion.div>
  );
}

function Suggestions({ d }: { d: DictionaryModel }) {
  return (
    <span className="mt-3 flex flex-wrap justify-center gap-2">
      {d.suggestions.map(s => <button key={s} onClick={() => d.setQuery(s)} className="px-3.5 py-1.5 rounded-full bg-white text-terracotta text-[13px] font-medium hover:bg-apricot-pale transition-colors">{s}</button>)}
    </span>
  );
}

function State({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="m-auto max-w-sm text-center text-[15px] leading-6 text-[#713f12]">
      <span className="w-16 h-16 mx-auto rounded-full bg-white text-terracotta flex items-center justify-center">{icon}</span>
      <p className="mt-5 mb-2 font-serif text-2xl text-[#422006]">{title}</p>
      {children}
    </div>
  );
}

function WordIndex({ m, d, words, filter }: { m: AppModel; d: DictionaryModel; words: Word[]; filter: Filter }) {
  const f = FILTERS.find(x => x.id === filter)!;
  const list = useMemo(() => words.filter(f.test), [words, filter]);
  return (
    <>
      <div className="flex items-center justify-between">
        <span className="eyebrow text-terracotta !font-bold">Vos derniers mots</span>
        <span className="text-[11px] text-[#854d0e]">{fmt(list.length)} au total</span>
      </div>
      <h2 className="font-serif text-[32px] leading-10 text-[#422006]">{filter === 'all' ? 'Index personnel' : f.label}</h2>
      {list.length === 0 ? (
        <p className="m-auto max-w-xs text-center text-[15px] leading-6 text-[#713f12]">{words.length ? 'Aucun mot dans cette catégorie.' : 'Cherchez un premier mot ci-dessus : sa fiche apparaîtra ici.'}</p>
      ) : (
        <ul className="space-y-2">
          {list.slice(0, 7).map(x => <Row key={x.id} m={m} w={x} onClick={() => d.setQuery(x.word)} />)}
        </ul>
      )}
      {list.length > 7 && <button onClick={() => m.go('anthologie')} className="mt-auto self-start flex items-center gap-1.5 text-[13px] font-medium text-terracotta hover:text-terracotta-deep">Toute la bibliothèque<ArrowUpRight size={15} /></button>}
    </>
  );
}

const Row = ({ m, w, onClick }: { m: AppModel; w: Word; onClick: () => void; key?: React.Key }) => (
  <li>
    <button onClick={onClick} className="w-full text-left bg-white/90 hover:bg-white rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 transition-colors">
      <span className="min-w-0">
        <span className="block text-[13px] font-bold truncate">{m.withArticle(w)}</span>
        <span className="block text-xs text-slate-500 truncate">{w.translation}</span>
      </span>
      {w.cefr && <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-well-3 text-cocoa shrink-0">{w.cefr}</span>}
    </button>
  </li>
);

function ToRevisit({ m, d }: { m: AppModel; d: DictionaryModel }) {
  const list = useMemo(() => m.words.filter(x => x.last_grade === 'forgotten').sort((a, b) => (b.last_reviewed_at ?? 0) - (a.last_reviewed_at ?? 0)).slice(0, 5), [m.words]);
  return (
    <section className="bg-ochre rounded-2xl p-6 shadow-soft flex-1 flex flex-col">
      <h3 className="flex items-center gap-2.5 font-serif text-xl font-medium"><History size={19} className="text-blue-500" />À redécouvrir</h3>
      {list.length ? (
        <>
          <p className="mt-1 mb-4 text-[13px] text-cocoa">Les mots qui vous ont échappé dernièrement. Ouvrez une fiche pour revoir l’exemple.</p>
          <ul className="space-y-2">{list.map(x => <Row key={x.id} m={m} w={x} onClick={() => d.setQuery(x.word)} />)}</ul>
        </>
      ) : <p className="m-auto py-8 max-w-xs text-center text-[15px] leading-6 text-cocoa">{m.memory.total ? 'Aucun mot oublié. Belle mémoire !' : 'Les mots oubliés pendant la révision reviendront ici.'}</p>}
    </section>
  );
}

function Phrases({ d, w }: { d: DictionaryModel; w: Word }) {
  const list = w.collocations ?? [];
  return (
    <section className="bg-ochre rounded-2xl p-5 sm:p-6 shadow-soft flex-1 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2.5 font-serif text-xl font-medium"><Network size={19} className="text-blue-500" />En contexte</h3>
        <button onClick={d.morePhrases} disabled={d.loadingPhrases} className="eyebrow !font-bold text-blue-600 hover:text-ink flex items-center gap-1.5 disabled:opacity-60">
          {d.loadingPhrases ? <><Loader2 size={14} className="animate-spin" />Chargement</> : <><Sparkles size={14} />{list.length ? 'Plus d’exemples' : 'Voir les expressions'}</>}
        </button>
      </div>
      {list.length ? (
        <ul className="space-y-2">
          {list.map(c => {
            const saved = d.isPhraseSaved(c);
            return (
              <li key={c.phrase}>
                <button onClick={() => d.savePhrase(c)} disabled={saved} className={cx('group w-full text-left px-4 py-2.5 rounded-xl flex items-center justify-between gap-3 transition-colors', saved ? 'bg-sage !cursor-default' : 'bg-white/90 hover:bg-white')}>
                  <span className="min-w-0">
                    <span className={cx('text-[13px] font-bold break-words', saved ? 'text-emerald-700' : 'group-hover:text-terracotta')}>{c.phrase}</span>
                    {c.cefr && <span title="Niveau CECRL de l'expression" className={cx('ml-2 px-2 py-0.5 rounded text-[10px] font-semibold', saved ? 'bg-white text-emerald-700' : 'bg-well-3 text-cocoa')}>{c.cefr}</span>}
                    <span className={cx('block text-xs mt-0.5 break-words', saved ? 'text-emerald-600' : 'text-slate-500')}>{c.translation}</span>
                  </span>
                  <span className={cx('w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors', saved ? 'bg-emerald-600 text-white' : 'bg-well-2 text-slate-500 group-hover:bg-terracotta group-hover:text-white')}>{saved ? <Check size={15} /> : <Plus size={15} />}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-auto py-6 text-[13px] text-cocoa text-center max-w-xs">{d.loadingPhrases ? 'Recherche d’expressions courantes…' : 'Aucune expression pour ce mot. Touchez « Voir les expressions » pour réessayer.'}</p>
      )}
      {list.length > 0 && (
        <p className="mt-auto pt-2 text-xs italic text-[#6b5520]">
          {d.draft?.state === 'pending' ? 'Touchez une expression pour n’ajouter qu’elle : le mot seul ne sera pas enregistré.' : 'Touchez une expression pour l’ajouter à votre base.'}
        </p>
      )}
    </section>
  );
}

function MemoryStatus({ m, w }: { m: AppModel; w: Word }) {
  const LADDER = [1, 3, 7, 14, 30];
  const c = w.review_count ?? 0;
  const pct = w.status === 'mastered' ? 100 : Math.min(100, (c / 6) * 100);
  const interval = !w.last_reviewed_at ? '—' : w.status === 'mastered' ? 'Entretien' : `${LADDER[Math.max(0, Math.min(c, 5) - 1)]} j`;
  return (
    <section className="bg-mint rounded-2xl p-6 shadow-soft">
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2.5 text-[15px] font-semibold"><Brain size={19} className="text-slate-500" />Statut mémoriel</h3>
        <span className="text-[11px] text-slate-500">{m.stage(w).label}</span>
      </div>
      <div className="mt-3 h-2 rounded-full bg-white overflow-hidden"><div className="h-full bg-terracotta rounded-full transition-all" style={{ width: `${pct}%` }} /></div>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        {[['Répétitions', String(c)], ['Intervalle', interval], ['Rappel', !w.last_reviewed_at ? 'Bientôt' : w.next_review_at <= Date.now() ? 'À revoir' : new Date(w.next_review_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })]].map(([k, v]) => (
          <div key={k} className="bg-white rounded-xl py-2.5 px-1"><p className="eyebrow !text-[10px] text-slate-500">{k}</p><p className="text-[15px] font-semibold">{v}</p></div>
        ))}
      </div>
    </section>
  );
}

function MemoryOverview({ m }: { m: AppModel }) {
  return (
    <section className="bg-mint rounded-2xl p-6 shadow-soft">
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2.5 text-[15px] font-semibold"><Brain size={19} className="text-slate-500" />État de la mémoire</h3>
        <button onClick={() => m.go('statistiques')} className="text-[11px] font-medium text-slate-500 hover:text-ink">Détails</button>
      </div>
      <div className="mt-3 h-2.5 rounded-full bg-white overflow-hidden flex gap-0.5">
        {MEMORY.map(s => m.memory[s.key] > 0 && <span key={s.key} className={s.bar} style={{ width: `${(m.memory[s.key] / m.memory.total) * 100}%` }} />)}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600">
        {MEMORY.map(s => <span key={s.key} className="flex items-center gap-1.5"><span className={cx('w-2 h-2 rounded-full', s.bar)} />{s.label} {fmt(m.memory[s.key])}</span>)}
      </div>
    </section>
  );
}
