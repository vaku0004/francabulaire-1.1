import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Pause, X, GalleryHorizontalEnd, Volume2, Quote, Brain, Check, ArrowRight, Edit2, Trash2, Plus, Search, RotateCcw, EyeOff,
} from 'lucide-react';
import { AppModel } from './model';
import { btn, cx, Eyebrow, fmt, kindOf, MEMORY, Stamp } from './ui';

// The deck's colours, front card first, then clockwise through the fan: right, far right, far left,
// left. Each new word moves one step: the card on the right comes forward, the old one goes left.
const DECK = ['bg-ochre', 'bg-sage', 'bg-skyblue', 'bg-coral', 'bg-mint'];

function useDeckTurn(wordId: string | undefined) {
  const [turn, setTurn] = useState(0);
  const last = useRef(wordId);
  useEffect(() => {
    if (!wordId || wordId === last.current) return;
    if (last.current) setTurn(t => t + 1);
    last.current = wordId;
  }, [wordId]);
  return turn;
}

const INNER_PILL = 'px-3.5 py-1 rounded-full text-[11px] font-semibold tracking-wide';

export default function PracticePage({ m }: { m: AppModel }) {
  const { review: r } = m;
  const w = r.active ? r.word : undefined;
  const turn = useDeckTurn(w?.id);
  const tone = (place: number) => DECK[(turn + place) % DECK.length];

  // Shortcuts shown under the card: 1/2 to answer, 1/2/3 to check yourself, Space for the next word
  useEffect(() => {
    if (!w || r.blocked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable]')) return;
      const run = !r.revealed
        ? { '1': () => r.answer('unknown'), '2': () => r.answer('known') }[e.key]
        : r.commit === 'known'
          ? { '1': () => r.grade('forgotten'), '2': () => r.grade('almost'), '3': () => r.grade('remembered') }[e.key]
          : { ' ': () => r.grade('forgotten') }[e.key];
      if (!run || (e.key === ' ' && el.closest('button, a'))) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="max-w-[1228px] mx-auto px-5 md:px-6">
      {/* Session bar */}
      <div className="min-h-[60px] py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="eyebrow inline-flex items-center gap-2 bg-well-3 px-3.5 py-1 rounded-full">
            <span className={cx('w-1.5 h-1.5 rounded-full bg-apricot', w && 'animate-pulse')} />{w ? 'Séance en cours' : 'Séance du jour'}
          </span>
          <span className="inline-flex items-center gap-1.5 bg-well px-3.5 py-1 rounded-full text-[13px] font-medium text-cocoa">
            <GalleryHorizontalEnd size={15} className="text-terracotta" />
            {w ? `${r.index + 1} / ${r.length} cartes` : `${m.daily.reviewedToday} / ${m.daily.totalToday} aujourd’hui`}
          </span>
          <span className="hidden sm:block h-1.5 w-24 bg-well-3 rounded-full overflow-hidden">
            <motion.span initial={false} animate={{ width: `${w ? (r.index / Math.max(1, r.length)) * 100 : m.daily.progress}%` }} className="block h-full bg-apricot rounded-full" />
          </span>
        </div>
        {w && (
          <div className="flex items-center gap-2">
            <button onClick={r.pause} className={btn.small}><Pause size={14} />Mettre en pause</button>
            <button onClick={() => { r.pause(); m.go('accueil'); }} className={btn.small}><X size={14} />Quitter<span className="hidden sm:inline -ml-1">la session</span></button>
          </div>
        )}
      </div>

      {/* Title */}
      <div className="sm:pt-2 pb-5 md:pb-10 flex items-end justify-between gap-6">
        <div className="max-w-2xl">
          <Eyebrow className="hidden sm:flex text-terracotta">Cabinet d’étude linguistique • Mémorisation active</Eyebrow>
          <h1 className="sm:mt-2 font-serif text-[32px] leading-10 md:text-[56px] md:leading-[64px] tracking-tight">
            Pratique &amp; <span className="italic text-cocoa">Mémorisation.</span>
          </h1>
          <p className="hidden sm:block mt-2 max-w-2xl text-[15px] md:text-[17px] leading-7 text-cocoa">
            Assimilation active par répétition espacée : répondez d’abord, vérifiez ensuite.
          </p>
        </div>
        <Stamp solid text="Cartes révisées aujourd’hui • Séance quotidienne • " className="hidden md:flex">
          <span className="text-center text-terracotta-deep">
            <span className="block font-serif text-4xl leading-[26px] pt-2">∗</span>
            <span className="block text-[11px] font-semibold">{m.daily.reviewedToday} / {m.daily.totalToday}</span>
          </span>
        </Stamp>
      </div>

      {/* Fanned deck */}
      <div className="relative flex justify-center pb-10 md:pb-24">
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none" aria-hidden="true">
          <Fan cls={cx(tone(3), "h-[92%] -rotate-3 md:-rotate-[10deg] -translate-x-1 md:-translate-x-14 translate-y-3")} />
          <Fan cls={cx(tone(4), "h-[96%] -rotate-2 md:-rotate-[5deg] md:-translate-x-7 translate-y-1")} />
          <Fan cls={cx(tone(2), "h-[90%] rotate-3 md:rotate-[11deg] translate-x-1 md:translate-x-14 translate-y-4")} />
          <Fan cls={cx(tone(1), "h-[95%] rotate-2 md:rotate-[6deg] md:translate-x-7 translate-y-1")} />
        </div>

        <div className={cx('relative z-10 w-full max-w-3xl p-3 sm:p-6 rounded-[28px] shadow-float transition-colors duration-500', tone(0))}>
          <AnimatePresence>
            {r.justMastered && (
              <motion.div
                initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
                className="absolute -top-4 left-6 z-20 max-w-[80%] flex items-center gap-2 px-4 py-1.5 rounded-full bg-ink text-white shadow-md pointer-events-none"
              >
                <Check size={14} className="text-apricot shrink-0" />
                <span className="text-xs truncate"><b>Appris</b> · {r.justMastered}</span>
              </motion.div>
            )}
          </AnimatePresence>
          {w ? <Card key={w.id} m={m} w={w} /> : <Idle m={m} />}
        </div>
      </div>

      {m.memory.total > 0 && <Corpus m={m} />}

      {/* Activities */}
      <section className="mt-14" aria-labelledby="act-title">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="eyebrow text-terracotta">Au-delà des cartes</p>
            <h2 id="act-title" className="mt-1 font-serif text-[28px] md:text-4xl leading-tight">Activités</h2>
          </div>
          <p className="text-[13px] text-cocoa max-w-sm">Avec les mots que vous avez déjà vus en cartes.</p>
        </div>
        <div className="mt-6 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-5">
          {m.activities.map(({ key, title, desc, icon: Icon, tone, start }) => (
            <button key={key} onClick={start} className={cx(
              'group text-left rounded-2xl p-4 md:p-5 min-h-36 flex flex-col justify-between gap-4 shadow-soft transition-all hover:-translate-y-1 hover:shadow-deck',
              tone, key === 'combo' && 'col-span-2 md:col-span-3 lg:col-span-2',
            )}>
              <span className={cx('w-10 h-10 rounded-full flex items-center justify-center', key === 'combo' ? 'bg-apricot text-terracotta-deep' : 'bg-white')}><Icon size={18} /></span>
              <span>
                <span className="block font-serif text-lg md:text-xl leading-tight">{title}</span>
                <span className="block text-xs mt-1 opacity-80">{desc}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

const Fan = ({ cls }: { cls: string }) => (
  <div className={cx('absolute w-full max-w-3xl rounded-[28px] shadow-deck transition-colors duration-500', cls)} />
);

function Card({ m, w }: { m: AppModel; w: NonNullable<AppModel['review']['word']>; key?: React.Key }) {
  const { review: r } = m;
  // From the third review on, the card is turned around: translation first, French to recall
  const reverse = (w.review_count ?? 0) >= 2;
  const front = reverse ? w.translation : m.withArticle(w);
  const back = reverse ? m.withArticle(w) : w.translation;
  const frenchVisible = !reverse || r.revealed;
  const example = m.example(w);
  const exampleTr = m.exampleTranslation(w);
  const isInflected = !!w.infinitive && m.normalize(w.infinitive) !== m.normalize(w.word);
  const stage = m.stage(w);

  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
      <div className="mb-3 sm:mb-4 px-1 flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cx(INNER_PILL, 'bg-white/80')}>CARTE {r.index + 1} / {r.length}</span>
          {w.cefr && <span className={cx(INNER_PILL, 'bg-white/60 text-cocoa')} title="Niveau CECRL">{w.cefr}</span>}
          <span className={cx(INNER_PILL, 'bg-apricot/35 text-terracotta-deep')} title={stage.title}>{stage.label}</span>
        </div>
        <div className="flex items-center">
          <button onClick={() => m.edit(w)} title="Modifier ce mot" aria-label="Modifier ce mot" className="p-2 rounded-full text-cocoa hover:bg-white/70"><Edit2 size={16} /></button>
          <button onClick={() => m.remove(w.id)} title="Supprimer ce mot de la base" aria-label="Supprimer ce mot" className="p-2 rounded-full text-cocoa hover:bg-white/70 hover:text-danger"><Trash2 size={16} /></button>
        </div>
      </div>

      <div className="bg-white rounded-2xl p-5 sm:p-10 shadow-soft">
        <div className="flex items-center justify-between gap-3">
          <Eyebrow className="text-terracotta !font-semibold">{kindOf(w)}</Eyebrow>
          <span className="text-[11px] font-medium text-muted bg-well px-2.5 py-0.5 rounded-full whitespace-nowrap">{reverse ? `${m.lang.name} → Français` : `Français → ${m.lang.name}`}</span>
        </div>

        <h2 className={cx('mt-4 sm:mt-6 font-serif tracking-tight break-words', front.length > 45 ? 'text-[26px] leading-9 sm:text-[34px] sm:leading-[44px]' : front.length > 22 ? 'text-[32px] leading-10 sm:text-[44px] sm:leading-[52px]' : 'text-[40px] leading-[48px] sm:text-[56px] sm:leading-[64px]')}>
          {front}
        </h2>
        {frenchVisible && isInflected && (
          <p className="mt-1 text-[15px] italic text-cocoa">infinitif : {w.infinitive}{r.revealed && w.infinitiveTranslation && ` (${w.infinitiveTranslation})`}</p>
        )}

        {/* Listening bar: silent while the French word is still the question */}
        <div className="mt-4 sm:mt-6 flex items-center gap-4 p-3 sm:p-4 bg-sand rounded-xl">
          {frenchVisible ? (
            <>
              <button onClick={() => m.speak(m.withArticle(w))} aria-label="Écouter la prononciation" className={cx('w-11 h-11 rounded-full flex items-center justify-center shrink-0 shadow-chip transition-colors', m.isSpeaking ? 'bg-terracotta text-white' : 'bg-white text-terracotta hover:bg-terracotta hover:text-white')}>
                <Volume2 size={20} />
              </button>
              <div className="min-w-0">
                <p className="text-[13px] font-medium break-words">{m.withArticle(w)}</p>
                <p className="text-[11px] text-muted">Prononciation française</p>
              </div>
              <div className="ml-auto hidden sm:flex items-center gap-1.5 h-7 px-4 bg-white rounded-full" aria-hidden="true">
                {[8, 12, 20, 16, 8, 4].map((h, i) => <span key={i} className={cx('w-1 rounded-full bg-terracotta', m.isSpeaking && 'animate-pulse')} style={{ height: h, opacity: 0.25 + h / 27 }} />)}
              </div>
            </>
          ) : (
            <>
              <span className="w-11 h-11 rounded-full bg-white text-muted flex items-center justify-center shrink-0"><EyeOff size={18} /></span>
              <p className="text-[13px] text-cocoa">Retrouvez le mot français, puis écoutez-le.</p>
            </>
          )}
        </div>

        <div className="mt-4 sm:mt-6" aria-live="polite">
          {r.revealed ? (
            <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="font-serif text-2xl sm:text-[28px] leading-snug text-terracotta break-words">« {back} »</motion.p>
          ) : (
            <p className="hidden sm:block text-[15px] leading-6 text-cocoa">Tentez de formuler la réponse mentalement avant d’évaluer votre niveau de certitude.</p>
          )}
          {example && frenchVisible && (
            <div className="mt-4 p-4 bg-sand rounded-xl flex items-start gap-3">
              <Quote size={18} className="text-terracotta shrink-0 mt-1" />
              <div className="flex-1 min-w-0">
                <p className="font-serif italic text-[17px] leading-7">« {example} »</p>
                {r.revealed && exampleTr && <p className="mt-1 text-[13px] text-cocoa">— {exampleTr}</p>}
              </div>
              <button onClick={() => m.speak(example)} title="Écouter la phrase" aria-label="Écouter la phrase" className="p-1.5 rounded-full text-terracotta hover:bg-white"><Volume2 size={16} /></button>
            </div>
          )}
        </div>

        {/* Answer */}
        <div className="mt-5 sm:mt-8">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mb-4">
            <p className="flex items-center gap-1.5 text-[13px] font-medium">
              <Brain size={17} className="text-terracotta" />
              {!r.revealed ? (reverse ? 'Connaissez-vous le mot français ?' : 'Connaissez-vous la traduction ?') : r.commit === 'known' ? 'Votre réponse était-elle juste ?' : 'À revoir demain'}
            </p>
            {r.commit !== 'unknown' && <p className="text-[11px] text-muted">Bonne réponse : prochain rappel dans <b className="text-terracotta">{r.nextDays} {r.nextDays > 1 ? 'jours' : 'jour'}</b></p>}
          </div>

          {!r.revealed ? (
            <div className="max-sm:sticky max-sm:bottom-[76px] max-sm:py-2 max-sm:bg-white grid grid-cols-2 gap-3 sm:gap-4">
              <Answer onClick={() => r.answer('unknown')} cls="bg-white hover:bg-well-2 shadow-[0_4px_16px_rgb(34_36_40/0.1)]"><X size={17} className="text-danger" />Je ne sais pas</Answer>
              <Answer onClick={() => r.answer('known')} cls="bg-ink text-white hover:bg-ink-2 shadow-[0_8px_24px_-4px_rgb(34_36_40/0.3)]"><Check size={17} className="text-apricot" />Je sais</Answer>
            </div>
          ) : r.commit === 'known' ? (
            <div className="max-sm:sticky max-sm:bottom-[76px] max-sm:py-2 max-sm:bg-white grid grid-cols-3 gap-2 sm:gap-4">
              <Answer onClick={() => r.grade('forgotten')} cls="bg-white hover:bg-well-2 shadow-[0_4px_16px_rgb(34_36_40/0.1)]"><X size={17} className="text-danger" />Non</Answer>
              <Answer onClick={() => r.grade('almost')} cls="bg-ochre hover:bg-amber-200">Presque</Answer>
              <Answer onClick={() => r.grade('remembered')} cls="bg-ink text-white hover:bg-ink-2"><Check size={17} className="text-apricot" />Oui</Answer>
            </div>
          ) : (
            <Answer onClick={() => r.grade('forgotten')} cls="max-sm:sticky max-sm:bottom-[84px] w-full bg-ink text-white hover:bg-ink-2">Mot suivant<ArrowRight size={17} /></Answer>
          )}

          <p className="hidden md:flex items-center justify-center gap-2.5 mt-5 text-[11px] text-muted">
            Raccourcis :
            {(!r.revealed ? [['1', 'Je ne sais pas'], ['2', 'Je sais']] : r.commit === 'known' ? [['1', 'Non'], ['2', 'Presque'], ['3', 'Oui']] : [['Espace', 'Mot suivant']]).map(([k, l]) => (
              <span key={k} className="flex items-center gap-1.5"><kbd className="px-1.5 py-0.5 rounded bg-well-2 text-ink font-mono text-[10px]">{k}</kbd>{l}</span>
            ))}
          </p>
        </div>
      </div>
    </motion.div>
  );
}

const Answer = ({ onClick, cls, children }: { onClick: () => void; cls: string; children: React.ReactNode }) => (
  <button onClick={onClick} className={cx('min-h-12 px-3 py-3 rounded-full text-[13px] font-medium flex items-center justify-center gap-2 transition-all active:scale-[0.98]', cls)}>{children}</button>
);

function Idle({ m }: { m: AppModel }) {
  const { review: r } = m;
  const paused = m.queueLength > 0;
  return (
    <div className="bg-white rounded-2xl px-6 py-14 sm:py-20 text-center shadow-soft">
      <p className="font-serif text-6xl text-apricot leading-none h-10">∗</p>
      <h2 className="mt-4 font-serif text-3xl sm:text-4xl leading-tight">{paused ? 'Prêt pour aujourd’hui ?' : m.memory.total ? 'Tout est révisé.' : 'Votre carnet est encore vide.'}</h2>
      <p className="mt-3 max-w-sm mx-auto text-[15px] leading-6 text-cocoa">
        {paused ? `${m.queueLength} ${m.queueLength > 1 ? 'mots attendent' : 'mot attend'} d’être ${m.queueLength > 1 ? 'révisés' : 'révisé'}.`
          : m.heldBackCount > 0 ? `Limite du jour atteinte, ${m.heldBackCount} mots attendent encore.`
            : m.memory.total ? 'Vous avez vu tous vos mots pour le moment. Revenez plus tard ou choisissez une activité.'
              : 'Cherchez un mot dans le dictionnaire : sa première carte arrive dix minutes plus tard.'}
      </p>
      <div className="mt-7 flex justify-center">
        {paused ? <button onClick={r.resume} className={btn.primary}><RotateCcw size={15} />{r.paused ? 'Reprendre la révision' : 'Commencer'}</button>
          : m.heldBackCount > 0 ? <button onClick={r.more} className={btn.primary}><Plus size={15} />Encore {Math.min(20, m.heldBackCount)} cartes</button>
            : <button onClick={() => m.go('dictionnaire')} className={btn.primary}><Search size={15} />Ouvrir le dictionnaire</button>}
      </div>
    </div>
  );
}

function Corpus({ m }: { m: AppModel }) {
  const { memory } = m;
  const pct = memory.retention;
  return (
    <section className="relative z-10 w-full max-w-3xl mx-auto p-6 bg-sand rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-6" aria-label="Répartition des mots">
      <div className="flex-1 max-w-md">
        <div className="flex items-center justify-between gap-4">
          <span className="eyebrow text-muted !font-semibold">Répartition du corpus</span>
          <span className="text-[11px] text-terracotta font-medium">{fmt(memory.total)} mots au total</span>
        </div>
        <div className="mt-2 h-2.5 rounded-full overflow-hidden bg-white flex gap-0.5">
          {MEMORY.map(s => memory[s.key] > 0 && <span key={s.key} className={s.bar} style={{ width: `${(memory[s.key] / memory.total) * 100}%` }} />)}
        </div>
        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-cocoa">
          {MEMORY.map(s => <span key={s.key} className="flex items-center gap-1.5"><span className={cx('w-1.5 h-1.5 rounded-full', s.bar)} />{fmt(memory[s.key])} {s.label.toLowerCase()}</span>)}
        </div>
      </div>
      {pct !== null && (
        <div className="flex items-center gap-4" title="Part des mots déjà vus dont la dernière réponse était juste">
          <div className="relative w-14 h-14">
            <svg viewBox="0 0 36 36" className="w-full h-full -rotate-90" aria-hidden="true">
              <circle cx="18" cy="18" r="15.915" fill="none" stroke="#fff" strokeWidth="3" />
              <circle cx="18" cy="18" r="15.915" fill="none" stroke="#9d4400" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${pct} 100`} />
            </svg>
            <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold">{pct}%</span>
          </div>
          <div>
            <p className="text-[13px] font-semibold">Mots retenus</p>
            <p className="text-[11px] text-muted">parmi les mots déjà vus</p>
          </div>
        </div>
      )}
    </section>
  );
}
