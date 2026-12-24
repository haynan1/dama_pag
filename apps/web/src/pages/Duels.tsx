import { VARIANTS } from '@dama/engine';
import type { DuelStanding, GameSummaryView } from '@dama/protocol';
import { CaretRight, Cpu, Plus, Trash } from '@phosphor-icons/react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'wouter';
import { RecordTabs } from '../components/RecordTabs.tsx';
import { useToast } from '../components/Toasts.tsx';
import { Badge, Button, Card, Empty, Skeleton, ui } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { duelWinnerText } from '../lib/duel.ts';
import { dateText, movesText, REASON_LABEL } from '../lib/format.ts';
import { keys, useMeta } from '../lib/queries.ts';
import s from './Duels.module.css';
import p from './pages.module.css';

const PAGE = 30;

/** Registro dos duelos entre IAs: quem vence quem e cada partida para rever. */
export default function Duels() {
  const query = useInfiniteQuery({
    queryKey: keys.duels,
    queryFn: ({ pageParam }) => api.duels(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.duels.length >= PAGE ? last.duels.at(-1)?.createdAt : undefined),
  });
  const duels = query.data?.pages.flatMap((pg) => pg.duels) ?? [];
  const standings = query.data?.pages[0]?.standings ?? [];

  return (
    <div className={p.page}>
      <header className={p.header}>
        <div>
          <p className="eyebrow">Histórico</p>
          <h1 className={p.title}>Duelos de IA</h1>
          <p className={p.lede}>
            Um registro só das máquinas. Nada daqui conta para o seu histórico, rating ou conquistas.
          </p>
        </div>
        <Link href="/?duelo" className={`${ui.button} ${ui.primary}`}>
          <Plus weight="bold" aria-hidden="true" /> Novo duelo
        </Link>
      </header>
      <RecordTabs current="duels" />

      {query.isPending ? (
        <Card>
          <div style={{ display: 'grid', gap: 12, padding: 24 }}>
            <Skeleton height={48} />
            <Skeleton height={48} />
            <Skeleton height={48} />
          </div>
        </Card>
      ) : query.isError ? (
        <Card>
          <Empty icon={<Cpu aria-hidden="true" />} title="Não foi possível carregar os duelos">
            <Button onClick={() => void query.refetch()}>Tentar de novo</Button>
          </Empty>
        </Card>
      ) : duels.length === 0 ? (
        <Card>
          <Empty icon={<Cpu aria-hidden="true" />} title="Nenhum duelo ainda">
            <Link href="/?duelo">Escolha dois níveis e assista</Link>
          </Empty>
        </Card>
      ) : (
        <div className={s.grid}>
          <Card aria-label="Duelos">
            <ul className={p.list}>
              {duels.map((d) => (
                <DuelRow key={d.id} duel={d} />
              ))}
            </ul>
          </Card>
          {standings.length > 0 && <Standings standings={standings} />}
        </div>
      )}
      {query.hasNextPage && (
        <Button onClick={() => void query.fetchNextPage()} loading={query.isFetchingNextPage}>
          Carregar mais
        </Button>
      )}
    </div>
  );
}

function DuelRow({ duel: d }: { duel: GameSummaryView }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const finished = d.status === 'finished';

  const remove = async () => {
    setDeleting(true);
    try {
      await api.deleteDuel(d.id);
      await qc.invalidateQueries({ queryKey: keys.duels });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Não foi possível apagar o duelo', 'error');
      setDeleting(false);
      setConfirming(false);
    }
  };

  return (
    <li className={s.row}>
      <Link href={`/duelo/${d.id}`} className={`${p.listItem} ${s.rowLink}`}>
        <span className={p.listMain}>
          <strong>
            {d.names.white} × {d.names.black}
          </strong>
          <span className={p.listMeta}>
            {VARIANTS[d.variant].name} · {movesText(d.plies)} · {dateText(d.createdAt)}
            {d.reason && ` · ${REASON_LABEL[d.reason]}`}
          </span>
          <span className={s.outcome}>
            {finished ? (
              <Badge tone={d.winner ? 'brass' : 'neutral'}>{duelWinnerText(d.names, d.winner)}</Badge>
            ) : (
              <Badge tone="good">continuar assistindo</Badge>
            )}
          </span>
        </span>
        <CaretRight aria-hidden="true" />
      </Link>
      {confirming ? (
        <span className={s.confirm} role="group" aria-label="Apagar este duelo?">
          <Button size="small" variant="danger" onClick={() => void remove()} loading={deleting} autoFocus>
            Apagar
          </Button>
          <Button size="small" variant="ghost" onClick={() => setConfirming(false)} disabled={deleting}>
            Manter
          </Button>
        </span>
      ) : (
        <button
          type="button"
          className={s.trash}
          onClick={() => setConfirming(true)}
          aria-label={`Apagar duelo ${d.names.white} contra ${d.names.black}`}
        >
          <Trash aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

function Standings({ standings }: { standings: readonly DuelStanding[] }) {
  const levels = useMeta().data?.aiLevels ?? [];
  return (
    <Card aria-labelledby="aproveitamento">
      <div className={p.cardBody}>
        <h2 id="aproveitamento" className={p.sectionTitle} style={{ marginBottom: 0 }}>
          Aproveitamento por nível
        </h2>
        <ol className={s.standings}>
          {standings.map((st) => {
            const share = (n: number) => `${(n / st.games) * 100}%`;
            const score = Math.round(((st.wins + st.draws / 2) / st.games) * 100);
            return (
              <li key={st.level} className={s.standing}>
                <span className={s.standingName}>
                  <strong>{levels.find((l) => l.level === st.level)?.name ?? `Nível ${st.level}`}</strong>
                  <span className="mono">{score}%</span>
                </span>
                <span className={s.bar} aria-hidden="true">
                  <i className={s.wins} style={{ width: share(st.wins) }} />
                  <i className={s.draws} style={{ width: share(st.draws) }} />
                </span>
                <span className={p.listMeta}>
                  nível {st.level} · {st.wins} {st.wins === 1 ? 'vitória' : 'vitórias'} · {st.draws}{' '}
                  {st.draws === 1 ? 'empate' : 'empates'} · {st.losses}{' '}
                  {st.losses === 1 ? 'derrota' : 'derrotas'}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </Card>
  );
}
