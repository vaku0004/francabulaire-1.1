import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  ArrowRight, ArrowUpRight, SlidersHorizontal, Search, CircleDot, AudioLines, Play, Gauge, BookOpen, Bookmark,
  Lightbulb, Check, X, Star, ChevronRight, Layers, Download, BrainCircuit, Plus, Eye,
} from 'lucide-react';
import { AppModel } from './model';
import { Bars, btn, cx, fmt, kindOf, MEMORY, Stamp } from './ui';

const DAY = 86_400_000;

export default function HomePage({ m }: { m: AppModel }) {
  const { review, memory } = m;
  const start = () => { if (!review.active && review.paused) review.resume(); m.go('pratique'); };

  const recent = useMemo(() => [...m.words].sort((a, b) => b.created_at - a.created_at), [m.words]);
  const phrases = useMemo(() => recent.filter(w => kindOf(w) === 'Expression'), [recent]);
  // One word a day to listen to. Never the word on the active card: that would give its answer away.
  const listen = useMemo(() => {
    const pool = m.words.filter(w => w.last_reviewed_at && w.id !== review.word?.id);
    return pool.length ? pool[Math.floor(Date.now() / DAY) % pool.length] : undefined;
  }, [m.words, review.word?.id]);
  const phrase = phrases.find(w => w.id !== review.word?.id);
  const lastWord = recent.find(w => w.id !== review.word?.id);

  const lastReview = useMemo(() => Math.max(0, ...m.words.map(w => w.last_reviewed_at ?? 0)), [m.words]);
  const wave = useMemo(() => {
    const now = Date.now();
    const next = m.words.map(w => w.next_review_at).filter(t => t > now).sort((a, b) => a - b)[0];
    if (!next) return null;
    const key = m.dayKey(new Date(next));
    return { ts: next, count: m.words.filter(w => w.next_review_at > now && m.dayKey(new Date(w.next_review_at)) === key).length };
  }, [m.words]);

  // On narrow screens the fan overflows: open it centred on the active card
  const deck = useRef<HTMLDivElement>(null);
  const centre = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const d = deck.current, c = centre.current;
    if (d && c) d.scrollLeft = c.offsetLeft - (d.clientWidth - c.offsetWidth) / 2;
  }, []);

  return (
    <>
      <section className="relative max-w-[1228px] mx-auto px-5 md:px-6 pt-10 md:pt-12 text-center">
        <div className="hidden md:block absolute right-6 top-8">
          <Stamp text="Francabulaire • Répétition espacée • ">
            <span className="w-14 h-14 rounded-full bg-apricot text-terracotta-deep flex items-center justify-center"><Star size={20} /></span>
          </Stamp>
        </div>

        <p className="eyebrow inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-well-3 text-cocoa">
          <span className="w-1.5 h-1.5 rounded-full bg-terracotta" />Mémorisation sémantique<span className="hidden sm:inline">• Cycle quotidien</span>
        </p>
        <h1 className="mt-5 font-serif text-[38px] leading-[1.15] md:text-[56px] md:leading-[1.05] tracking-tight">
          Francabulaire
          <span className="block italic text-muted">Apprendre &amp; Mémoriser</span>
        </h1>
        <p className="mt-5 max-w-xl mx-auto text-[15px] md:text-[17px] leading-7 text-cocoa">
          Système de répétition espacée conçu pour la recherche lexicale, l’apprentissage approfondi et la précision du vocabulaire contemporain.
        </p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <button onClick={start} className={cx(btn.primary, 'group')}>
            Lancer la révision<ArrowRight size={16} className="group-hover:translate-x-1 transition-transform" />
          </button>
          <button onClick={() => document.getElementById('activites')?.scrollIntoView({ behavior: 'smooth', block: 'center' })} className={btn.secondary}>
            <SlidersHorizontal size={15} className="text-muted" />Choisir une activité
          </button>
        </div>
        <dl className="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[13px]">
          <Metric label="Actifs" value={`${fmt(memory.total)} mots`} />
          <span className="text-line" aria-hidden="true">/</span>
          <Metric label="Maîtrisés" value={`${fmt(memory.mastered)} appris`} accent />
          <span className="text-line" aria-hidden="true">/</span>
          <Metric label="Aujourd'hui" value={`${m.daily.reviewedToday} / ${m.daily.totalToday}`} />
        </dl>
      </section>

      {/* Tilted deck gallery */}
      <section
        ref={deck}
        aria-label="Vos cartes"
        className="mt-6 flex items-end overflow-x-auto no-scrollbar px-6 pt-10 pb-14 [&>*]:shrink-0 [&>*+*]:-ml-5 md:[&>*+*]:-ml-9 before:content-[''] before:m-auto after:content-[''] after:m-auto"
      >
        <DeckCard tone="bg-mint" ink="text-[#153e34]" tilt="-rotate-4" width="w-[250px] md:w-[270px]" title="Dictionnaire actif" sub="Traduction et expressions" onClick={() => m.go('dictionnaire')}>
          <DeckTop chip="Lexique" chipCls="bg-[#c0e6db] text-[#1e4d40]" icon={<Search size={17} className="text-[#1e4d40]" />} />
          <div className="my-auto space-y-3">
            <p className="eyebrow text-muted">Dernier mot ajouté</p>
            {lastWord ? (
              <div className="rounded-lg bg-well p-3">
                <p className="font-serif text-lg leading-tight line-clamp-2">{m.withArticle(lastWord)}</p>
                <p className="text-xs italic text-muted mt-1 line-clamp-2">{lastWord.translation}</p>
              </div>
            ) : <p className="rounded-lg bg-well p-3 text-xs text-muted">Cherchez un premier mot : il rejoindra votre base.</p>}
            <div className="flex items-center justify-between rounded-lg bg-well px-3 py-2 text-xs text-muted">
              <span>Rechercher…</span><kbd className="px-1.5 py-0.5 rounded bg-well-3 font-mono text-[10px]">⌘K</kbd>
            </div>
          </div>
          <DeckFoot icon={<ArrowUpRight size={14} />}>{fmt(memory.total)} références</DeckFoot>
        </DeckCard>

        <DeckCard tone="bg-lilac" ink="text-[#2b2450]" tilt="-rotate-2" width="w-[260px] md:w-[280px]" title="État de la mémoire" sub="Répartition de vos mots" onClick={() => m.go('statistiques')}>
          <DeckTop chip="SRS Carte" chipCls="bg-[#d6cefa] text-[#3b336a]" icon={<CircleDot size={17} className="text-[#3b336a]" />} />
          <Bubbles m={m} />
          <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-cocoa">
            {MEMORY.map(s => (
              <span key={s.key} className="flex items-center gap-1.5"><span className={cx('w-2 h-2 rounded-full shrink-0', s.bar)} />{s.label} : {fmt(memory[s.key])}</span>
            ))}
          </div>
        </DeckCard>

        <div ref={centre} className="relative z-20 w-[300px] md:w-[330px] bg-ochre p-4 rounded-2xl shadow-[0_20px_48px_-8px_rgb(34_36_40/0.18)]">
          <span className="eyebrow absolute -top-3 right-5 px-3 py-1 rounded-full bg-ink text-white flex items-center gap-1.5 !text-[10px] shadow-md">
            <span className="w-1.5 h-1.5 rounded-full bg-apricot" />Carte active
          </span>
          <ActiveCard m={m} start={start} />
          <DeckCaption ink="text-[#4d3809]" title="Répétition espacée" sub={review.word && review.active ? `Si vous savez : +${review.nextDays} ${review.nextDays > 1 ? 'jours' : 'jour'}` : 'Aucune carte en attente'} />
        </div>

        <DeckCard tone="bg-sage" ink="text-[#28360d]" tilt="rotate-2" width="w-[260px] md:w-[280px]" title="Audio & élocution" sub="Le mot du jour à voix haute">
          <DeckTop chip="Phonétique" chipCls="bg-[#d0e49f] text-[#344510]" icon={<AudioLines size={17} className="text-[#344510]" />} />
          {listen ? (
            <>
              <div className="my-auto flex flex-col items-center gap-4">
                <button onClick={() => m.speak(m.withArticle(listen))} aria-label={`Écouter « ${listen.word} »`} className="w-14 h-14 rounded-full bg-[#344510] text-white flex items-center justify-center shadow-md hover:scale-105 transition-transform">
                  <Play size={22} className="translate-x-0.5" fill="currentColor" />
                </button>
                <Bars className="h-11" live={m.isSpeaking} />
                <p className="font-serif text-lg text-center leading-tight line-clamp-2">{m.withArticle(listen)}</p>
              </div>
              <button onClick={() => m.speak(m.withArticle(listen), 0.6)} className="pt-2 border-t border-black/5 flex items-center justify-between text-xs text-cocoa hover:text-ink">
                Écouter au ralenti<Gauge size={15} />
              </button>
            </>
          ) : <p className="my-auto text-center text-xs text-muted">Révisez vos premiers mots pour les écouter ici.</p>}
        </DeckCard>

        <DeckCard tone="bg-coral" ink="text-[#531a0e]" tilt="rotate-4" width="w-[250px] md:w-[270px]" title="Votre anthologie" sub="Mots et expressions en contexte" onClick={() => m.go('anthologie')}>
          <DeckTop chip="Anthologie" chipCls="bg-[#fbc0b1] text-[#632214]" icon={<BookOpen size={17} className="text-[#632214]" />} />
          <div className="my-auto p-3.5 bg-well rounded-lg space-y-2">
            <p className="eyebrow !text-[10px] text-muted">Expression récente</p>
            {phrase ? (
              <>
                <p className="font-serif text-lg italic leading-snug line-clamp-4">« {phrase.word} »</p>
                <p className="text-xs text-terracotta line-clamp-2">{phrase.translation}</p>
              </>
            ) : <p className="text-xs text-muted leading-relaxed">Ajoutez une expression depuis le dictionnaire, elle paraîtra ici.</p>}
          </div>
          <DeckFoot icon={<Bookmark size={14} />}>{fmt(phrases.length)} {phrases.length > 1 ? 'expressions' : 'expression'}</DeckFoot>
        </DeckCard>
      </section>

      {/* Bento */}
      <section className="max-w-[1228px] mx-auto px-5 md:px-6 mt-4 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div id="activites" className="lg:col-span-4 bg-white p-6 rounded-2xl shadow-soft flex flex-col">
          <div className="flex items-baseline justify-between">
            <h2 className="font-serif text-2xl">Activités</h2>
            <span className="text-xs text-muted">{m.activities.length - 1} exercices</span>
          </div>
          <p className="mt-3 text-[15px] leading-6 text-cocoa">Des parcours courts pour ancrer les mots déjà vus en cartes.</p>
          <div className="mt-4 space-y-2">
            {m.activities.filter(a => a.key !== 'combo').map((a, i) => (
              <button key={a.key} onClick={a.start} className="w-full flex items-center gap-3 p-2 rounded-xl bg-well hover:bg-well-2 transition-colors text-left">
                <span className={cx('w-8 h-8 rounded-lg flex items-center justify-center text-[13px] font-semibold shrink-0', a.tone)}>{String(i + 1).padStart(2, '0')}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold">{a.title}</span>
                  <span className="block text-[11px] text-muted truncate">{a.desc}</span>
                </span>
                <ChevronRight size={16} className="text-muted shrink-0" />
              </button>
            ))}
          </div>
          <button onClick={m.activities.find(a => a.key === 'combo')?.start} className={cx(btn.soft, 'mt-5 w-full !py-2.5')}>
            <Layers size={15} />Session complète
          </button>
        </div>

        <div className="lg:col-span-5 bg-white p-6 rounded-2xl shadow-soft flex flex-col">
          <div className="flex items-center justify-between gap-3">
            <span className="eyebrow text-muted">Échelle 1 • 3 • 7 • 14 • 30 jours</span>
            {memory.retention !== null && (
              <span className="px-2.5 py-0.5 rounded-full bg-apricot-pale text-[#331100] text-[11px] font-semibold whitespace-nowrap" title="Part des mots déjà vus dont la dernière réponse était juste">{memory.retention}% retenus</span>
            )}
          </div>
          <h2 className="mt-1.5 font-serif text-2xl">Courbe d’oubli &amp; rappels</h2>
          <p className="mt-2 text-[15px] leading-6 text-cocoa">Chaque bonne réponse éloigne le rappel suivant. Au bout de l’échelle, le mot est appris.</p>
          <div className="mt-4 flex-1 min-h-44 bg-well rounded-xl p-3 flex items-center"><ForgettingCurve /></div>
          <div className="mt-4 pt-3 border-t border-well-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{lastReview ? `Dernière révision : ${ago(lastReview)}` : 'Aucune révision pour le moment'}</span>
            {wave && <span className="text-terracotta font-semibold">Prochaine vague : {when(wave.ts, m.dayKey)} ({wave.count} {wave.count > 1 ? 'cartes' : 'carte'})</span>}
          </div>
        </div>

        <div className="lg:col-span-3 bg-sand p-6 rounded-2xl shadow-soft flex flex-col">
          <StillLife />
          <p className="eyebrow text-muted mt-5">Cahier d’étude</p>
          <p className="mt-1.5 font-serif text-[21px] leading-snug">« La répétition est la matrice de l’intuition. »</p>
          <button onClick={m.exportCsv} disabled={memory.total === 0} className="group mt-5 pt-4 border-t border-ink/10 flex items-center justify-between text-xs text-cocoa disabled:opacity-50">
            Exporter mes mots (CSV)
            <span className="w-8 h-8 rounded-full bg-[#e2d9c8] flex items-center justify-center group-hover:bg-ink group-hover:text-white transition-colors"><Download size={14} /></span>
          </button>
        </div>
      </section>

      <section className="max-w-[1228px] mx-auto px-5 md:px-6 mt-10">
        <div className="bg-well rounded-2xl p-4 md:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="w-10 h-10 rounded-full bg-terracotta text-white flex items-center justify-center shrink-0"><BrainCircuit size={19} /></span>
            <div>
              <p className="text-[13px] font-semibold">Prêt pour votre session d’aujourd’hui ?</p>
              <p className="text-xs text-cocoa mt-0.5">{sessionLine(m)}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {m.queueLength === 0 && m.heldBackCount > 0 && (
              <button onClick={() => { review.more(); m.go('pratique'); }} className={cx(btn.secondary, '!py-2.5')}><Plus size={15} />Encore {Math.min(20, m.heldBackCount)} cartes</button>
            )}
            <button onClick={start} className={cx(btn.primary, '!py-2.5')}>Démarrer<Play size={13} /></button>
          </div>
        </div>
      </section>
    </>
  );
}

function sessionLine(m: AppModel) {
  const left = m.review.active ? m.review.length - m.review.index : m.queueLength;
  if (left > 0) return `${left} ${left > 1 ? 'cartes vous attendent' : 'carte vous attend'}.${m.overdueCount ? ` ${m.overdueCount} révisions en retard.` : ''}`;
  if (m.heldBackCount > 0) return `Limite du jour atteinte, ${m.heldBackCount} mots attendent encore.`;
  return m.memory.total ? 'Tous vos mots sont révisés pour le moment.' : 'Ajoutez un premier mot depuis le dictionnaire.';
}

function Metric({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      <dt className="eyebrow text-muted">{label} :</dt>
      <dd className={cx('font-semibold', accent && 'text-terracotta')}>{value}</dd>
    </div>
  );
}

function DeckCard({ tone, ink, tilt, width, title, sub, onClick, children }: {
  tone: string; ink: string; tilt: string; width: string; title: string; sub: string; onClick?: () => void; children: React.ReactNode;
}) {
  return (
    <div
      onClick={onClick}
      onKeyDown={onClick ? e => { if (e.key === 'Enter' && e.target === e.currentTarget) onClick(); } : undefined}
      role={onClick ? 'link' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? title : undefined}
      className={cx('relative p-4 rounded-2xl shadow-deck transition-all duration-300 hover:rotate-0 hover:-translate-y-3 hover:z-30', onClick && 'cursor-pointer', tone, tilt, width)}
    >
      <div className="aspect-[4/5] bg-white rounded-xl p-4 flex flex-col justify-between gap-2 overflow-hidden">{children}</div>
      <DeckCaption ink={ink} title={title} sub={sub} />
    </div>
  );
}

const DeckCaption = ({ ink, title, sub }: { ink: string; title: string; sub: string }) => (
  <div className={cx('mt-2.5 px-1', ink)}>
    <p className="text-[13px] font-medium">{title}</p>
    <p className="text-[11px] opacity-80">{sub}</p>
  </div>
);
const DeckTop = ({ chip, chipCls, icon }: { chip: string; chipCls: string; icon: React.ReactNode }) => (
  <div className="flex items-center justify-between"><span className={cx('eyebrow !text-[10px] !font-semibold px-2.5 py-0.5 rounded-full', chipCls)}>{chip}</span>{icon}</div>
);
const DeckFoot = ({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) => (
  <div className="pt-2 border-t border-black/5 flex items-center justify-between text-xs text-cocoa"><span>{children}</span>{icon}</div>
);

/** The live flashcard on the home page. Same rule as in practice: answer first, then see the solution. */
function ActiveCard({ m, start }: { m: AppModel; start: () => void }) {
  const { review: r } = m;
  const w = r.word;
  const shell = 'min-h-[380px] bg-white rounded-xl p-5 md:p-6 flex flex-col';

  if (!r.active || !w) {
    return (
      <div className={cx(shell, 'items-center justify-center text-center gap-4')}>
        <span className="w-14 h-14 rounded-full bg-sage text-[#344510] flex items-center justify-center"><Check size={24} /></span>
        <p className="font-serif text-2xl leading-tight">{m.queueLength > 0 ? 'Révision en pause' : m.memory.total ? 'Tout est révisé' : 'Votre première carte'}</p>
        <p className="text-[13px] leading-relaxed text-cocoa">{sessionLine(m)}</p>
        {m.queueLength > 0
          ? <button onClick={start} className={cx(btn.primary, '!py-2.5')}>Reprendre</button>
          : m.heldBackCount > 0
            ? <button onClick={r.more} className={cx(btn.primary, '!py-2.5')}><Plus size={15} />Encore {Math.min(20, m.heldBackCount)} cartes</button>
            : <button onClick={() => m.go('dictionnaire')} className={cx(btn.primary, '!py-2.5')}><Search size={15} />Chercher un mot</button>}
      </div>
    );
  }

  const reverse = (w.review_count ?? 0) >= 2;
  const front = reverse ? w.translation : m.withArticle(w);
  const back = reverse ? m.withArticle(w) : w.translation;
  // Before the answer, a hint may only be in the language already on the card
  const hint = reverse ? m.exampleTranslation(w) : m.example(w);

  return (
    <div className={shell}>
      <div className="flex items-center justify-between gap-2">
        <span className="eyebrow text-cocoa truncate">{kindOf(w)}{w.cefr && ` • ${w.cefr}`}</span>
        <span className="px-2 py-0.5 rounded bg-well-2 text-muted font-mono text-[11px] shrink-0">{r.index + 1}/{r.length}</span>
      </div>
      <p className={cx('my-auto py-4 text-center font-serif leading-tight break-words', front.length > 38 ? 'text-xl' : front.length > 20 ? 'text-[26px]' : 'text-[32px]')}>{front}</p>

      {r.revealed ? (
        <div className="p-3 bg-well rounded-lg text-center">
          <p className="eyebrow text-muted">{reverse ? 'En français' : 'Traduction'}</p>
          <p className="font-serif text-xl text-terracotta leading-snug mt-0.5 break-words">{back}</p>
        </div>
      ) : hint ? (
        <div className="p-3 bg-well rounded-lg">
          <p className="flex items-center gap-1.5 text-xs font-medium text-terracotta"><Lightbulb size={14} />Indice contextuel</p>
          <p className="mt-1 text-[13px] leading-relaxed text-cocoa line-clamp-3">« {hint} »</p>
        </div>
      ) : null}

      <div className="mt-4 pt-4 border-t border-well-2 space-y-2">
        {!r.revealed ? (
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => r.answer('unknown')} className={PILL.no}><X size={15} className="text-danger" />Je ne sais pas</button>
            <button onClick={() => r.answer('known')} className={PILL.yes}><Check size={15} />Je sais</button>
          </div>
        ) : r.commit === 'known' ? (
          <>
            <p className="text-center text-[11px] text-muted">Votre réponse était-elle juste ?</p>
            <div className="grid grid-cols-3 gap-2">
              <button onClick={() => r.grade('forgotten')} className={PILL.no}>Non</button>
              <button onClick={() => r.grade('almost')} className={cx(PILL.base, 'bg-ochre hover:bg-amber-200')}>Presque</button>
              <button onClick={() => r.grade('remembered')} className={PILL.yes}>Oui</button>
            </div>
          </>
        ) : (
          <button onClick={() => r.grade('forgotten')} className={cx(PILL.base, 'w-full bg-ink text-white hover:bg-ink-2')}>Mot suivant<ArrowRight size={15} /></button>
        )}
        <button onClick={start} className={cx(PILL.base, 'w-full bg-well-2 hover:bg-well-3')}><Eye size={15} />Ouvrir la séance</button>
      </div>
    </div>
  );
}

const PILL = (() => {
  const base = 'min-h-10 px-2.5 py-2 rounded-full text-[13px] font-medium leading-tight transition-colors flex items-center justify-center gap-1.5 active:scale-[0.98]';
  return { base, no: cx(base, 'bg-well-3 hover:bg-slate-200 text-ink'), yes: cx(base, 'bg-terracotta text-white hover:bg-terracotta-deep') };
})();

/** Bubble sizes follow the real counts (area ∝ words) */
function Bubbles({ m }: { m: AppModel }) {
  const spots: Record<string, [number, number]> = { fresh: [128, 46], remembered: [52, 48], mastered: [92, 92], forgotten: [30, 98], almost: [164, 98] };
  const max = Math.max(1, ...MEMORY.map(s => m.memory[s.key]));
  return (
    <svg viewBox="0 0 200 130" className="w-full flex-1 min-h-0" role="img" aria-label="Répartition des mots par état de mémoire">
      {MEMORY.map(s => {
        const n = m.memory[s.key];
        if (!n) return null;
        const r = Math.max(9, 42 * Math.sqrt(n / max));
        const [x, y] = spots[s.key];
        const light = s.key === 'fresh' || s.key === 'almost' || s.key === 'remembered';
        return (
          <g key={s.key}>
            <circle cx={x} cy={y} r={r} fill={s.hex} fillOpacity="0.9" />
            {r > 12 && <text x={x} y={y + 4} textAnchor="middle" fontSize="11" fontWeight="600" fill={light ? '#331100' : '#fff'}>{n}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function ForgettingCurve() {
  // Five recalls: each decay is slower than the previous one
  const x = [24, 78, 142, 214, 296];
  const end = [78, 142, 214, 296, 384];
  const drop = [186, 162, 134, 104, 72];
  const label = ['1 j', '3 j', '7 j', '14 j', '30 j'];
  return (
    <svg viewBox="0 0 400 250" className="w-full" role="img" aria-label="Schéma : après chaque rappel réussi (1, 3, 7, 14, 30 jours) l'oubli ralentit">
      {[24, 74, 124, 174, 224].map(y => <line key={y} x1="12" x2="388" y1={y} y2={y} stroke="#e1e2ea" />)}
      {x.map((x0, i) => {
        const last = i === 4;
        return (
          <g key={x0}>
            <path d={`M ${x0},24 Q ${x0 + (end[i] - x0) * 0.35},${24 + drop[i] * 0.75} ${end[i]},${24 + drop[i]}`} fill="none" stroke={last ? '#9d4400' : '#897267'} strokeWidth={last ? 2.5 : 1.5} strokeDasharray={last ? undefined : '2 3'} />
            <circle cx={x0} cy="24" r={last ? 5 : 4} fill={last ? '#f98743' : '#9d4400'} />
            <text x={x0} y="13" textAnchor="middle" fontSize="10.5" fontWeight={last ? 600 : 400} fill={last ? '#9d4400' : '#564339'}>{label[i]}</text>
          </g>
        );
      })}
      <circle cx="384" cy="96" r="5" fill="#9d4400" />
      <text x="384" y="117" textAnchor="end" fontSize="10.5" fontWeight="600" fill="#9d4400">Appris</text>
      <text x="14" y="243" fontSize="10" fill="#5f5f5a">Souvenir après chaque rappel</text>
    </svg>
  );
}

function StillLife() {
  return (
    <svg viewBox="0 0 240 180" preserveAspectRatio="xMidYMid slice" className="w-full flex-1 min-h-44 rounded-xl" role="img" aria-label="Illustration : une pile de livres au soleil">
      <defs>
        <linearGradient id="sl-wall" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ead9c3" /><stop offset="1" stopColor="#d9bfa2" /></linearGradient>
        <linearGradient id="sl-sun" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff6e6" stopOpacity=".85" /><stop offset="1" stopColor="#fff6e6" stopOpacity="0" /></linearGradient>
      </defs>
      <rect width="240" height="180" fill="url(#sl-wall)" />
      <path d="M0 0H70L190 180H40Z" fill="url(#sl-sun)" /><path d="M95 0H122L240 172V180H214Z" fill="url(#sl-sun)" />
      <rect y="138" width="240" height="42" fill="#f3e8d8" />
      <ellipse cx="132" cy="146" rx="92" ry="8" fill="#5b2d10" opacity=".22" />
      <g><rect x="52" y="118" width="142" height="24" rx="3" fill="#8f4316" /><rect x="58" y="122" width="136" height="16" fill="#fbf3e6" /><path d="M58 127h136M58 132h136" stroke="#dcc9ae" /><rect x="52" y="118" width="10" height="24" rx="3" fill="#73330d" /></g>
      <g transform="rotate(-3 120 105)"><rect x="64" y="96" width="122" height="21" rx="3" fill="#f0a063" /><rect x="70" y="100" width="116" height="13" fill="#fff8ec" /><path d="M70 104h116M70 108.5h116" stroke="#e5d3b8" /><rect x="64" y="96" width="10" height="21" rx="3" fill="#d9803f" /></g>
      <g transform="rotate(-19 96 60)"><rect x="72" y="22" width="26" height="78" rx="3" fill="#c4622a" /><rect x="96" y="25" width="7" height="72" fill="#fff4e2" /><path d="M78 34h14M78 38h14" stroke="#ffd9b8" strokeWidth="1.5" /></g>
      <path d="M150 98 L206 146" stroke="#c39a3f" strokeWidth="5" strokeLinecap="round" /><circle cx="207" cy="147" r="5" fill="#a67f2a" />
    </svg>
  );
}

function ago(ts: number) {
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  if (min < 60 * 24) return `il y a ${Math.round(min / 60)} h`;
  return `il y a ${Math.round(min / 1440)} j`;
}

function when(ts: number, dayKey: (d: Date) => string) {
  const d = new Date(ts), now = new Date(), tomorrow = new Date();
  tomorrow.setDate(now.getDate() + 1);
  const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (dayKey(d) === dayKey(now)) return hm;
  if (dayKey(d) === dayKey(tomorrow)) return 'demain';
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
