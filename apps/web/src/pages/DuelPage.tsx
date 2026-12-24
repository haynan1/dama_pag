import { Position, VARIANTS } from '@dama/engine';
import type { DuelSpeed, ReviewView, Side } from '@dama/protocol';
import {
  ArrowLeft,
  ArrowRight,
  ArrowsClockwise,
  ArrowsDownUp,
  CaretLeft,
  CaretRight,
  CornersIn,
  CornersOut,
  GridFour,
  Palette,
  Pause,
  Play,
  WifiSlash,
} from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Board } from '../components/Board.tsx';
import { EvalGraph } from '../components/EvalGraph.tsx';
import { EvalBar } from '../components/game/EvalBar.tsx';
import { MoveList } from '../components/game/MoveList.tsx';
import { PlayerCard } from '../components/game/PlayerCard.tsx';
import { PieceColorsSheet } from '../components/PieceColors.tsx';
import { useToast } from '../components/Toasts.tsx';
import { Badge, Button, Card, ClassificationBadge, Segmented, Skeleton } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { duelPositions, duelWinnerText, REPLAY_PACE } from '../lib/duel.ts';
import { REASON_LABEL, SIDE_LABEL } from '../lib/format.ts';
import { useFullscreen, useFullscreenShortcut } from '../lib/fullscreen.ts';
import { useCoordinates } from '../lib/preferences.ts';
import { keys } from '../lib/queries.ts';
import { useGame } from '../lib/useGame.ts';
import { useMediaQuery } from '../lib/useMediaQuery.ts';
import { useKeepAwake } from '../platform/screen.ts';
import s from './DuelPage.module.css';
import g from './GamePage.module.css';

const SPEEDS = [
  { value: 'slow', label: 'Lento' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Rápido' },
] as const satisfies readonly { value: DuelSpeed; label: string }[];

/** Mesmo corte do GamePage.module.css: dali em diante o painel fica ao lado do tabuleiro. */
const SIDE_PANEL = '(min-width: 1100px)';

/** Altura do comentário e do transporte, descontada do tabuleiro para tudo caber na tela. */
const BAR_HEIGHT = { '--watch': '156px' } as CSSProperties;

/**
 * Duelo entre IAs, para assistir. Funciona como um player: ao vivo, o tabuleiro acompanha a
 * partida; voltar um lance pausa e deixa rever com calma; tocar "continuar" retorna ao ao vivo.
 * Terminado, o mesmo player repassa a partida inteira.
 */
export default function DuelPage({ id }: { id: string }) {
  const live = useGame(id);
  const { game, send } = live;
  const qc = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  /** Lance exibido; `null` acompanha o último. -1 é a posição inicial. */
  const [view, setView] = useState<number | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<DuelSpeed>('normal');
  const [flipped, setFlipped] = useState(false);
  const [colorsOpen, setColorsOpen] = useState(false);
  const [rematching, setRematching] = useState(false);
  const [coordinates, setCoordinates] = useCoordinates();
  const fullscreen = useFullscreen({ restore: true });
  useFullscreenShortcut(fullscreen);
  const sidePanel = useMediaQuery(SIDE_PANEL);

  const active = game?.status === 'active';
  const finished = game?.status === 'finished';
  const control = active && game.duel?.canControl === true;
  const running = active && !game.paused;
  const moves = game?.moves;
  const total = moves?.length ?? 0;
  const shown = view ?? total - 1;

  useKeepAwake(running || replaying);

  // App em segundo plano ou aba escondida: o duelo espera em vez de seguir sem ninguém ver.
  const resume = useRef(false);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (!control || !running) return;
        resume.current = true;
        send({ type: 'pause', paused: true });
      } else if (resume.current) {
        resume.current = false;
        send({ type: 'pause', paused: false });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [control, running, send]);

  // O registro muda quando o duelo anda ou termina: a lista busca de novo ao voltar para ela.
  useEffect(
    () => () => {
      void qc.invalidateQueries({ queryKey: keys.duels });
    },
    [qc],
  );

  /** Mostra um lance. O último (ou além dele) volta a acompanhar a partida. */
  const show = useCallback(
    (ply: number) => {
      setReplaying(false);
      setView(ply >= total - 1 ? null : Math.max(-1, ply));
      // Rever pede calma: a partida espera onde está.
      if (control && running && ply < total - 1) send({ type: 'pause', paused: true });
    },
    [total, control, running, send],
  );

  const captures = shown >= 0 ? (moves?.[shown]?.captures.length ?? 0) : 0;
  useEffect(() => {
    if (!replaying) return;
    if (shown >= total - 1) {
      setReplaying(false);
      setView(null);
      return;
    }
    // Captura em série leva mais tempo para andar no tabuleiro.
    const hold = REPLAY_PACE[replaySpeed] * (1 + Math.max(0, captures - 1) * 0.25);
    const t = setTimeout(() => setView(shown + 1), hold);
    return () => clearTimeout(t);
  }, [replaying, replaySpeed, shown, total, captures]);

  const togglePlay = useCallback(() => {
    if (finished) {
      if (!replaying && shown >= total - 1) setView(-1);
      setReplaying(!replaying);
      return;
    }
    const wasBehind = view !== null;
    setView(null);
    if (control) send({ type: 'pause', paused: running && !wasBehind });
  }, [finished, replaying, shown, total, view, control, running, send]);

  const next = useCallback(() => {
    if (shown < total - 1) show(shown + 1);
    else if (control && !running) send({ type: 'step' });
  }, [shown, total, show, control, running, send]);

  // Teclado de player: espaço alterna, setas andam. Dentro de um controle, a tecla é dele.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !(e.target instanceof Element)) return;
      if (e.target.closest('button, a, input, select, textarea, dialog, [role="slider"]')) return;
      if (e.key === ' ') togglePlay();
      else if (e.key === 'ArrowLeft') show(shown - 1);
      else if (e.key === 'ArrowRight') next();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, next, show, shown]);

  const variant = game?.variant;
  const startFen = game?.startFen;
  const positions = useMemo(
    () => (variant && startFen && moves ? duelPositions(variant, startFen, moves) : []),
    [variant, startFen, moves],
  );
  const fen = positions[shown + 1] ?? game?.fen;
  const counts = useMemo(
    () => (variant && fen ? Position.fromFen(variant, fen).counts : null),
    [variant, fen],
  );

  if (!game || !variant || !fen || !counts) {
    return (
      <div className={g.layout} aria-busy="true">
        <div className={g.boardCol}>
          <Skeleton height={60} />
          <Skeleton height="min(80vw, 640px)" />
          <Skeleton height={60} />
        </div>
      </div>
    );
  }

  const names = { white: game.players.white.name, black: game.players.black.name };
  const following = view === null;
  const playing = finished ? replaying : running && following;
  const speed = active ? (game.duel?.speed ?? 'normal') : replaySpeed;
  const move = shown >= 0 ? game.moves[shown] : undefined;
  const review = game.reviews.find((r) => r.ply === shown);
  const evaluation = game.reviews.filter((r) => r.ply <= shown).at(-1)?.evalWhite ?? 0;
  const toMove: Side = Position.fromFen(variant, fen).side === 1 ? 'white' : 'black';
  const top: Side = flipped ? 'white' : 'black';
  const bottom: Side = flipped ? 'black' : 'white';

  const statusText =
    game.result && following && !replaying
      ? 'Encerrado'
      : !following
        ? shown < 0
          ? 'Posição inicial'
          : `Lance ${shown + 1} de ${total}`
        : game.paused
          ? 'Pausado'
          : 'Ao vivo';

  const setSpeed = (value: DuelSpeed) => {
    // O ritmo escolhido vale também para rever depois do fim.
    setReplaySpeed(value);
    if (active) send({ type: 'speed', speed: value });
  };

  /** Mesmos níveis com as cores trocadas: o jeito justo de tirar a dúvida. */
  const rematch = async () => {
    const { white, black } = game.players;
    if (white.level === null || black.level === null) return;
    setRematching(true);
    try {
      const created = await api.createGame({
        mode: 'duel',
        variant: game.variant,
        levels: { white: black.level, black: white.level },
      });
      navigate(`/duelo/${created.id}`, { replace: true });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Não foi possível criar o duelo', 'error');
      setRematching(false);
    }
  };

  const player = (side: Side) => (
    <PlayerCard
      side={side}
      player={game.players[side]}
      isYou={false}
      toMove={!(finished && following) && toMove === side}
      thinking={following && game.aiThinking && game.turn === side}
      pieces={
        side === 'white' ? { men: counts[0]!, kings: counts[1]! } : { men: counts[2]!, kings: counts[3]! }
      }
      clock={null}
      receivedAt={live.receivedAt}
      paused={game.paused}
    />
  );

  const bar = (
    <section className={s.bar} data-side={move?.side ?? 'none'} aria-label="Comentário e controles">
      {game.result && following && !replaying ? (
        <div className={s.result} role="status">
          <div>
            <p className="eyebrow">{REASON_LABEL[game.result.reason]}</p>
            <h1 className={s.resultTitle}>{duelWinnerText(names, game.result.winner)}</h1>
          </div>
          <Button
            variant="primary"
            onClick={() => void rematch()}
            loading={rematching}
            title="Mesmos níveis, cores trocadas"
          >
            <ArrowsClockwise weight="bold" aria-hidden="true" /> Revanche
          </Button>
        </div>
      ) : (
        <Comment
          notation={move?.notation}
          who={move && (names.white === names.black ? SIDE_LABEL[move.side] : names[move.side])}
          review={review}
        />
      )}
      <div className={s.transport}>
        <button
          type="button"
          className={s.control}
          onClick={() => show(shown - 1)}
          disabled={shown < 0}
          aria-label="Lance anterior"
          aria-keyshortcuts="ArrowLeft"
        >
          <CaretLeft weight="bold" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`${s.control} ${s.primary}`}
          onClick={togglePlay}
          disabled={active && !control && following}
          aria-label={playing ? 'Pausar' : finished ? 'Rever a partida' : 'Continuar'}
          aria-keyshortcuts="Space"
        >
          {playing ? <Pause weight="fill" aria-hidden="true" /> : <Play weight="fill" aria-hidden="true" />}
        </button>
        <button
          type="button"
          className={s.control}
          onClick={next}
          disabled={following && !(control && game.paused)}
          aria-label="Próximo lance"
          aria-keyshortcuts="ArrowRight"
        >
          <CaretRight weight="bold" aria-hidden="true" />
        </button>
        {(finished || control) && (
          <div className={s.speed}>
            <Segmented label="Ritmo" value={speed} onChange={setSpeed} options={SPEEDS} />
          </div>
        )}
      </div>
    </section>
  );

  return (
    <div className={g.layout}>
      <div className={g.boardCol} style={sidePanel ? undefined : BAR_HEIGHT}>
        <div className={g.topBar}>
          <Link href="/duelos" className={g.back} aria-label="Voltar aos duelos">
            <ArrowLeft aria-hidden="true" />
          </Link>
          <div className={g.status}>
            <span className={`${g.statusDot} ${playing ? g.statusYou : ''}`} aria-hidden="true" />
            {statusText}
          </div>
          <Badge>
            {VARIANTS[variant].name} {VARIANTS[variant].short}
          </Badge>
          {live.connection !== 'open' && (
            <Badge tone="warn">
              <WifiSlash aria-hidden="true" /> reconectando
            </Badge>
          )}
          {fullscreen.supported && (
            <button
              type="button"
              className={g.iconButton}
              onClick={fullscreen.toggle}
              aria-pressed={fullscreen.active}
              aria-label="Tela cheia"
              aria-keyshortcuts="F"
              title={fullscreen.active ? 'Sair da tela cheia (F)' : 'Tela cheia (F)'}
            >
              {fullscreen.active ? <CornersIn aria-hidden="true" /> : <CornersOut aria-hidden="true" />}
            </button>
          )}
        </div>

        <div className={g.playerTop}>{player(top)}</div>
        <div className={g.boardRow}>
          <EvalBar evalWhite={evaluation} orientation={bottom} />
          <div className={g.boardWrap}>
            <Board
              variant={variant}
              fen={fen}
              orientation={bottom}
              movable={null}
              lastMove={move ? { path: move.path, captures: move.captures } : null}
              pace={playing && speed !== 'fast' ? 'own' : 'quick'}
              label={`Tabuleiro ${VARIANTS[variant].short}, lance ${shown + 1} de ${total}.`}
            />
          </div>
        </div>
        <div className={g.playerBottom}>{player(bottom)}</div>

        <div className={g.watch}>
          {!sidePanel && bar}

          <div className={g.controls} role="toolbar" aria-label="Tabuleiro">
            <Button variant="ghost" onClick={() => setFlipped((f) => !f)} aria-label="Virar tabuleiro">
              <ArrowsDownUp aria-hidden="true" />
              <span className={g.controlLabel}>Virar</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => setCoordinates(!coordinates)}
              aria-pressed={coordinates}
              aria-label="Mostrar o nome das casas"
            >
              <GridFour weight={coordinates ? 'fill' : 'regular'} aria-hidden="true" />
              <span className={g.controlLabel}>Casas</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => setColorsOpen(true)}
              aria-haspopup="dialog"
              aria-label="Cores das peças"
            >
              <Palette aria-hidden="true" />
              <span className={g.controlLabel}>Cores</span>
            </Button>
          </div>
        </div>
        <PieceColorsSheet open={colorsOpen} onClose={() => setColorsOpen(false)} />
      </div>

      <Card className={`${g.panel} ${s.panel}`}>
        {sidePanel && <div className={s.side}>{bar}</div>}
        {finished && (
          <div className={s.links}>
            <Link href={`/historico/${id}`}>
              Revisão completa <ArrowRight aria-hidden="true" />
            </Link>
            <Link href="/?duelo">Novo duelo</Link>
          </div>
        )}
        {total > 0 && (
          <div className={s.graph}>
            <EvalGraph reviews={game.reviews} plies={total} current={Math.max(0, shown)} onSelect={show} />
          </div>
        )}
        <MoveList
          moves={game.moves}
          reviews={game.reviews}
          current={view}
          onSelect={show}
          blackStarts={Position.fromFen(variant, game.startFen).side === -1}
        />
      </Card>
    </div>
  );
}

/** O lance na tela em uma frase: quem jogou, o que o motor achou e por quê. */
function Comment({
  notation,
  who,
  review,
}: {
  notation: string | undefined;
  who: string | undefined;
  review: ReviewView | undefined;
}) {
  if (!notation || !who) {
    return (
      <div className={s.comment}>
        <p className={s.headline}>Posição inicial.</p>
      </div>
    );
  }
  const classified = review?.classification;
  return (
    <div className={s.comment} aria-live="polite" aria-atomic="true">
      <p className={s.move}>
        <span className={s.who}>{who}</span>
        <strong className="mono">{notation}</strong>
        {classified && <ClassificationBadge value={classified} />}
      </p>
      <p className={s.headline}>
        {classified ? [review.headline, review.details[0]].filter(Boolean).join(' · ') : 'Avaliando o lance…'}
      </p>
    </div>
  );
}
