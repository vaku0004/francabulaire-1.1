import React, { useMemo } from 'react';
import { ArrowRight, Clock, Download, Sparkles, TrendingUp } from 'lucide-react';
import type { AppModel, ForecastRange, ProgressStats } from './model';
import { btn, cx, Eyebrow, fmt, MEMORY, ru, Stamp } from './ui';

const DAY = 86_400_000;
const PILL = 'bg-white/80 text-[11px] font-medium px-2.5 py-0.5 rounded-full whitespace-nowrap';

interface Props {
  m: AppModel;
  ps: ProgressStats;
  cards: Record<string, number>;
  exercises: Record<string, number>;
  range: ForecastRange;
  setRange: (r: ForecastRange) => void;
  limits: { review: number; fresh: number };
}

export default function StatsPage({ m, ps, cards, exercises, range, setRange, limits }: Props) {
  const { memory, words } = m;
  const t = (r: string, f: string) => (m.isRussian ? r : f);

  // A word is learned on its 6th success and its next card comes 60 days later, so until then its last
  // review is the day it was learned. (A learned word re-typed correctly in an activity climbs past 6
  // and drops out, so this can only under-count, never over-count.)
  const learned = useMemo(() => {
    const now = Date.now();
    const at = words.filter(w => w.status === 'mastered' && w.review_count === 6 && w.last_grade === 'remembered' && w.last_reviewed_at).map(w => w.last_reviewed_at as number);
    const month = at.filter(x => x > now - 30 * DAY);
    const buckets = Array.from({ length: 6 }, (_, i) => month.filter(x => Math.min(5, Math.floor((x - (now - 30 * DAY)) / (5 * DAY))) === i).length);
    return { month: month.length, previous: at.filter(x => x <= now - 30 * DAY && x > now - 60 * DAY).length, buckets };
  }, [words]);
  const delta = learned.month - learned.previous;

  const activeDays = useMemo(() => {
    let n = 0;
    for (let i = 0; i < 30; i++) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const k = m.dayKey(d);
      if ((cards[k] || 0) + (exercises[k] || 0) > 0) n++;
    }
    return n;
  }, [cards, exercises]);

  const in90 = ps.forecast[Math.min(89, ps.forecast.length - 1)];
  const gain = Math.max(0, (in90?.mastered ?? 0) - memory.mastered);
  const seen = ps.seenCount;

  return (
    <div className="max-w-[1228px] mx-auto px-5 md:px-6 pt-8 md:pt-10 space-y-8">
      <div className="flex items-end justify-between gap-6">
        <div className="max-w-2xl">
          <Eyebrow className="text-cocoa">Analyse mémorielle • Répétition espacée</Eyebrow>
          <h1 className="mt-2 font-serif text-[38px] leading-[46px] md:text-[56px] md:leading-[64px] tracking-tight">Statistiques &amp; <span className="italic">Prévisions.</span></h1>
          <p className="mt-2 text-[15px] md:text-[17px] leading-7 text-cocoa">Suivi détaillé de votre acquisition lexicale : bilan mensuel, progression semestrielle et projection de maîtrise.</p>
        </div>
        <Stamp text={`+${learned.month} mots appris • Ce mois • `} className="hidden md:flex">
          <span className="w-12 h-12 rounded-full bg-apricot text-white flex items-center justify-center"><Sparkles size={20} /></span>
        </Stamp>
      </div>

      {/* Three headline figures */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Kpi tone="bg-mint" label="Bilan mensuel • 30 jours"
          pill={learned.month + learned.previous > 0 ? `${delta >= 0 ? '+' : '−'}${Math.abs(delta)} vs mois dernier` : undefined}
          title={t('Выучено за месяц', 'Appris ce mois')}
          value={t(`${fmt(learned.month)} ${ru(learned.month, 'слово', 'слова', 'слов')}`, `${fmt(learned.month)} ${learned.month > 1 ? 'mots' : 'mot'}`)}>
          <div className="flex items-center justify-between gap-3">
            <Small label="Moyenne quotidienne" value={`${(learned.month / 30).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ${learned.month >= 60 ? 'mots' : 'mot'} / jour`} />
            <div className="flex items-end gap-1.5 h-9" aria-hidden="true">
              {learned.buckets.map((b, i) => <span key={i} className={cx('w-1.5 rounded-full', b > 0 && b === Math.max(...learned.buckets) ? 'bg-apricot' : 'bg-[#b9dfd1]')} style={{ height: `${Math.max(12, (b / Math.max(1, ...learned.buckets)) * 100)}%` }} />)}
            </div>
          </div>
        </Kpi>
        <Kpi tone="bg-lilac" label="Régularité • Jours actifs" pill={m.streak > 0 ? 'Série active' : 'À relancer'}
          title={t('Дней с карточками подряд', 'Jours d’affilée')}
          value={t(`${fmt(m.streak)} ${ru(m.streak, 'день', 'дня', 'дней')}`, `${fmt(m.streak)} ${m.streak > 1 ? 'jours' : 'jour'}`)}>
          <p className="text-[13px] font-semibold">{t(`Активных дней за месяц: ${activeDays} из 30`, `Jours actifs ce mois : ${activeDays} sur 30`)}</p>
          <div className="mt-2 h-2 bg-well-2 rounded-full overflow-hidden"><div className="h-full bg-ink rounded-full" style={{ width: `${(activeDays / 30) * 100}%` }} /></div>
        </Kpi>
        <Kpi tone="bg-ochre" label="Projection • 90 jours" pill={in90 ? `au ${new Date(in90.ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}` : undefined}
          title={t('Прогноз прогресса', 'Progression prévue')}
          value={t(`+${fmt(gain)} ${ru(gain, 'слово', 'слова', 'слов')}`, `+${fmt(gain)} ${gain > 1 ? 'mots' : 'mot'}`)}>
          <div className="flex items-center justify-between gap-3">
            <Small label="Si chaque révision réussit" value={`Total estimé : ${fmt(in90?.mastered ?? 0)} appris`} />
            <TrendingUp size={20} className="text-terracotta shrink-0" />
          </div>
        </Kpi>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl p-5 sm:p-6 shadow-soft">
          <p className="eyebrow text-cocoa">Trajectoire lexicale</p>
          <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
            <h2 className="font-serif text-2xl leading-8 max-w-sm">Courbe d’acquisition &amp; prévision</h2>
            <div className="flex p-1 rounded-full bg-well" role="group" aria-label="Horizon de la prévision">
              {([[30, '1 mois'], [90, '3 mois'], [180, '6 mois'], [365, '1 an']] as [ForecastRange, string][]).map(([d, l]) => (
                <button key={d} onClick={() => setRange(d)} aria-pressed={range === d} className={cx('px-3 py-1 rounded-full text-xs font-medium transition-colors', range === d ? 'bg-ink text-white' : 'text-cocoa hover:text-ink')}>{l}</button>
              ))}
            </div>
          </div>
          <Trajectory m={m} ps={ps} range={range} />
        </div>

        <div className="lg:col-span-5 bg-coral rounded-2xl p-5 sm:p-6 shadow-soft flex flex-col gap-5">
          <div>
            <p className="eyebrow text-cocoa">État de rétention</p>
            <h2 className="mt-1 font-serif text-2xl leading-8">Répartition du corpus ({fmt(memory.total)} mots)</h2>
          </div>
          <div className="h-3.5 bg-white rounded-full overflow-hidden flex p-0.5 gap-0.5">
            {MEMORY.map(s => memory[s.key] > 0 && <span key={s.key} className={cx(s.bar, 'first:rounded-l-full last:rounded-r-full')} style={{ width: `${(memory[s.key] / Math.max(1, memory.total)) * 100}%` }} title={`${s.label} : ${memory[s.key]}`} />)}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {MEMORY.map(s => (
              <div key={s.key} className={cx('bg-white rounded-xl px-3.5 py-3 flex items-center justify-between text-[13px]', s.key === 'fresh' && 'col-span-2')}>
                <span className="flex items-center gap-2"><span className={cx('w-2.5 h-2.5 rounded-full', s.bar)} />{s.label}</span><b className="font-semibold">{fmt(memory[s.key])}</b>
              </div>
            ))}
          </div>
          <div className="mt-auto bg-white rounded-xl p-4 flex items-center justify-between gap-4">
            <div>
              <p className="eyebrow text-cocoa">Rythme quotidien</p>
              <p className="mt-0.5 text-[13px] font-semibold">{m.daily.reviewedToday} / {m.daily.totalToday} cartes aujourd’hui</p>
              {m.overdueCount > 0 && <p className="text-xs text-danger mt-0.5">{m.overdueCount} révisions en retard, avant les nouveaux mots</p>}
            </div>
            <span className="w-10 h-10 rounded-full bg-sand text-terracotta flex items-center justify-center shrink-0"><Clock size={18} /></span>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white rounded-2xl p-5 sm:p-6 shadow-soft">
          <p className="eyebrow text-cocoa">Échelle de mémoire</p>
          <h2 className="mt-1 font-serif text-2xl leading-8">Où en est chaque mot</h2>
          <div className="mt-5 space-y-2">
            {ps.stages.map((s, i) => (
              <div key={s.label} className="flex items-center gap-3 text-xs">
                <span className="w-14 text-right text-cocoa shrink-0">{s.label}</span>
                <span className="flex-1 h-5 bg-well rounded-full overflow-hidden">
                  <span className="block h-full rounded-full" style={{ background: LADDER[i], width: `${(s.count / Math.max(1, ...ps.stages.map(x => x.count))) * 100}%`, minWidth: s.count ? 8 : 0 }} />
                </span>
                <b className="w-10 text-right font-semibold shrink-0">{fmt(s.count)}</b>
              </div>
            ))}
          </div>
          <p className="mt-5 text-xs leading-5 text-muted">Chaque mot monte l’échelle 1 → 3 → 7 → 14 → 30 jours, puis devient « Appris ». Une erreur le fait redescendre d’un cran.</p>
        </div>
        <div className="lg:col-span-7 bg-white rounded-2xl p-5 sm:p-6 shadow-soft"><History14 m={m} cards={cards} exercises={exercises} /></div>
      </section>

      {ps.total > 0 && (
        <section className="bg-skyblue rounded-2xl p-6 md:p-10 grid gap-6 md:grid-cols-2 md:items-center shadow-soft">
          <div>
            <p className="eyebrow text-blue-600">En clair</p>
            <p className="mt-2 font-serif text-xl md:text-2xl leading-snug">
              {ps.allMasteredDayIdx !== null
                ? <>En révisant chaque jour, vos {fmt(ps.total)} mots seront tous appris vers le <em>{new Date(ps.forecast[ps.allMasteredDayIdx].ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</em>.</>
                : <>À {limits.review} cartes et {limits.fresh} nouveaux mots par jour, vous aurez <em>{fmt(ps.forecast[ps.forecast.length - 1]?.mastered ?? 0)} mots appris</em> dans un an, sur {fmt(ps.total)}.</>}
            </p>
            <p className="mt-3 text-[13px] leading-5 text-slate-600">
              {ps.unseenCount > 0 && <>{fmt(ps.unseenCount)} mots jamais vus{ps.allSeenDayIdx !== null && <>, tous découverts vers le {new Date(ps.forecast[ps.allSeenDayIdx].ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}</>}. </>}
              Prévision optimiste : elle suppose que chaque révision réussit. Un jour sauté décale la courbe.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2.5 text-center">
            {[['3 mois', 89], ['6 mois', 179], ['1 an', 364]].map(([l, i]) => {
              const f = ps.forecast[Math.min(i as number, ps.forecast.length - 1)];
              return (
                <div key={l} className="bg-white rounded-xl py-4 px-1">
                  <p className="eyebrow !text-[10px] text-slate-500">Dans {l}</p>
                  <p className="font-serif text-[28px] leading-9 text-terracotta">{fmt(f?.mastered ?? 0)}</p>
                  <p className="text-[11px] text-slate-500">appris · {Math.round(((f?.mastered ?? 0) / ps.total) * 100)}%</p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="bg-sand rounded-2xl p-6 md:px-10 md:py-8 flex flex-col md:flex-row md:items-center justify-between gap-5">
        <div>
          <p className="eyebrow text-cocoa">Session du jour</p>
          <h2 className="mt-1 font-serif text-2xl leading-8">Prêt à maintenir votre courbe de prévision ?</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => { if (!m.review.active && m.review.paused) m.review.resume(); m.go('pratique'); }} className={btn.primary}>Lancer la révision<ArrowRight size={15} /></button>
          <button onClick={m.exportCsv} disabled={seen + ps.unseenCount === 0} className={btn.secondary}><Download size={15} />Exporter mes mots</button>
        </div>
      </section>
    </div>
  );
}

const LADDER = ['#c6c6cb', '#ba1a1a', '#e0602a', '#f98743', '#f0c95c', '#a5cc8a', '#2e3036'];

function Kpi({ tone, label, pill, title, value, children }: { tone: string; label: string; pill?: string; title: string; value: string; children: React.ReactNode }) {
  return (
    <article className={cx('rounded-2xl p-6 shadow-soft flex flex-col justify-between gap-6', tone)}>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="eyebrow text-cocoa">{label}</span>{pill && <span className={PILL}>{pill}</span>}</div>
        <h2 className="mt-3 font-serif text-2xl leading-8">{title}</h2>
        <p className="mt-1 font-serif text-4xl leading-[44px] font-medium">{value}</p>
      </div>
      <div className="bg-white rounded-xl p-4">{children}</div>
    </article>
  );
}
const Small = ({ label, value }: { label: string; value: string }) => (
  <div><p className="text-[11px] text-cocoa">{label}</p><p className="text-[13px] font-semibold">{value}</p></div>
);

/** Six months behind (words already met), then the simulated months ahead (met + learned). */
function Trajectory({ m, ps, range }: { m: AppModel; ps: ProgressStats; range: ForecastRange }) {
  const { past, future } = useMemo(() => {
    const now = new Date();
    const met = m.words.filter(w => w.last_reviewed_at).map(w => w.first_reviewed_at ?? w.created_at);
    const past = Array.from({ length: 6 }, (_, i) => {
      const back = 5 - i;
      const end = back === 0 ? now : new Date(now.getFullYear(), now.getMonth() - back + 1, 0, 23, 59, 59);
      return { label: end.toLocaleDateString('fr-FR', { month: 'short' }), v: met.filter(x => x <= end.getTime()).length };
    });
    const steps = 3;
    const future = Array.from({ length: steps }, (_, i) => {
      const f = ps.forecast[Math.min(Math.round(((i + 1) * range) / steps) - 1, ps.forecast.length - 1)];
      return { label: f ? new Date(f.ts).toLocaleDateString('fr-FR', range <= 90 ? { day: 'numeric', month: 'short' } : { month: 'short', year: '2-digit' }) : '', seen: f?.seen ?? 0, mastered: f?.mastered ?? 0 };
    });
    return { past, future };
  }, [m.words, ps, range]);

  const top = niceMax(Math.max(10, past[5].v, ...future.map(f => f.seen)));
  const x = (i: number) => 52 + i * 69;
  const y = (v: number) => 212 - (v / top) * 184;
  const path = (pts: [number, number][]) => pts.map(([a, b], i) => `${i ? 'L' : 'M'} ${a} ${b.toFixed(1)}`).join(' ');
  const hist = past.map((p, i) => [x(i), y(p.v)] as [number, number]);
  const seen: [number, number][] = [hist[5], ...future.map((f, i) => [x(6 + i), y(f.seen)] as [number, number])];
  const mast: [number, number][] = [[x(5), y(m.memory.mastered)], ...future.map((f, i) => [x(6 + i), y(f.mastered)] as [number, number])];
  const last = future[2];
  // Two end labels must not collide when the curves meet
  const close = Math.abs(y(last.seen) - y(last.mastered)) < 16;

  return (
    <>
      <svg viewBox="0 0 640 250" className="mt-4 w-full h-auto" role="img" aria-label={`Mots vus : ${past[5].v} aujourd'hui, ${last.seen} prévus. Mots appris : ${m.memory.mastered} aujourd'hui, ${last.mastered} prévus.`}>
        <defs>
          <linearGradient id="tr-a" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#2e3036" stopOpacity=".12" /><stop offset="1" stopColor="#2e3036" stopOpacity="0" /></linearGradient>
          <linearGradient id="tr-b" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#f98743" stopOpacity=".16" /><stop offset="1" stopColor="#f98743" stopOpacity="0" /></linearGradient>
        </defs>
        {[0, .25, .5, .75, 1].map(k => (
          <g key={k}><line x1="52" x2="604" y1={y(top * k)} y2={y(top * k)} stroke="#ededf5" /><text x="42" y={y(top * k) + 4} textAnchor="end" fontSize="11" fill="#564339">{fmt(top * k)}</text></g>
        ))}
        <line x1={x(5)} x2={x(5)} y1="24" y2="212" stroke="#ddc1b4" strokeDasharray="3 3" />
        <path d={`${path(hist)} L ${x(5)} 212 L ${x(0)} 212 Z`} fill="url(#tr-a)" />
        <path d={`${path(seen)} L ${x(8)} 212 L ${x(5)} 212 Z`} fill="url(#tr-b)" />
        <path d={path(hist)} fill="none" stroke="#2e3036" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        <path d={path(seen)} fill="none" stroke="#f98743" strokeWidth="2.5" strokeDasharray="6 5" strokeLinecap="round" />
        <path d={path(mast)} fill="none" stroke="#1a7440" strokeWidth="2.5" strokeDasharray="2 5" strokeLinecap="round" />
        {hist.map(([a, b], i) => <circle key={i} cx={a} cy={b} r={i === 5 ? 5 : 4} fill={i === 5 ? '#2e3036' : '#fff'} stroke={i === 5 ? '#fff' : '#2e3036'} strokeWidth="2" />)}
        {seen.slice(1).map(([a, b], i) => <circle key={i} cx={a} cy={b} r={i === 2 ? 5 : 4} fill={i === 2 ? '#f98743' : '#fff'} stroke={i === 2 ? '#fff' : '#f98743'} strokeWidth="2" />)}
        {mast.slice(1).map(([a, b], i) => <circle key={i} cx={a} cy={b} r="3.5" fill="#1a7440" stroke="#fff" strokeWidth="1.5" />)}
        <text x={x(5)} y={hist[5][1] - 13} textAnchor="middle" fontSize="11" fontWeight="600" fill="#1f1f1f">{fmt(past[5].v)}</text>
        <text x={x(8)} y={y(last.seen) - 11} textAnchor="middle" fontSize="11" fontWeight="600" fill="#9d4400">{fmt(last.seen)}</text>
        <text x={x(8)} y={y(last.mastered) + (close ? 18 : -9)} textAnchor="middle" fontSize="11" fontWeight="600" fill="#1a7440">{fmt(last.mastered)}</text>
        {[...past.map(p => p.label), ...future.map(f => f.label)].map((l, i) => <text key={i} x={x(i)} y="236" textAnchor="middle" fontSize="11" fontWeight={i === 5 ? 600 : 400} fill={i > 5 ? '#9d4400' : '#564339'}>{l}</text>)}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-cocoa">
        <span className="flex items-center gap-2"><span className="w-4 h-0.5 rounded-full bg-ink" />Mots vus</span>
        <span className="flex items-center gap-2"><span className="w-4 border-t-2 border-dashed border-apricot" />Mots vus, prévision</span>
        <span className="flex items-center gap-2"><span className="w-4 border-t-2 border-dotted border-emerald-600" />Mots appris, prévision</span>
      </div>
    </>
  );
}

function niceMax(v: number) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  // Every quarter of the axis must be a whole number
  return Math.max(20, [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10].map(k => k * p).find(k => k >= v * 1.05) ?? 12 * p);
}

function History14({ m, cards, exercises }: { m: AppModel; cards: Record<string, number>; exercises: Record<string, number> }) {
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (13 - i));
    const k = m.dayKey(d);
    return { k, label: d.getDate(), title: d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }), c: cards[k] || 0, e: exercises[k] || 0 };
  });
  const max = Math.max(1, ...days.flatMap(d => [d.c, d.e]));
  const sum = (f: (d: (typeof days)[number]) => number) => days.reduce((s, d) => s + f(d), 0);
  return (
    <div className="h-full flex flex-col">
      <p className="eyebrow text-cocoa">Activité réelle • 14 jours</p>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-serif text-2xl leading-8">Votre rythme</h2>
        <span className="text-xs text-cocoa">{fmt(sum(d => d.c))} cartes · {fmt(sum(d => d.e))} exercices</span>
      </div>
      <div className="mt-5 flex-1 min-h-44 flex items-stretch gap-1.5 sm:gap-2.5">
        {days.map(d => (
          <div key={d.k} className="flex-1 flex flex-col items-center gap-2" title={`${d.title} : ${d.c} cartes, ${d.e} exercices`}>
            <div className="flex-1 w-full flex items-end justify-center gap-0.5">
              <span className="w-1/2 max-w-3 rounded-t-md bg-ink" style={{ height: `${(d.c / max) * 100}%`, minHeight: 3, opacity: d.c ? 1 : .12 }} />
              <span className="w-1/2 max-w-3 rounded-t-md bg-apricot" style={{ height: `${(d.e / max) * 100}%`, minHeight: 3, opacity: d.e ? 1 : .25 }} />
            </div>
            <span className="text-[10px] text-muted">{d.label}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-cocoa">
        <span className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-ink" />Cartes</span>
        <span className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-apricot" />Exercices</span>
        <span className="text-muted">Historique enregistré sur cet appareil</span>
      </div>
    </div>
  );
}
