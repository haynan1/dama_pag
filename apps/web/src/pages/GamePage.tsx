import { Position, VARIANTS } from '@dama/engine';
import type { Side } from '@dama/protocol';
import {
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowsDownUp,
  Browser,
  CircleNotch,
  Copy,
  CornersIn,
  CornersOut,
  DeviceMobile,
  Flag,
  GridFour,
  Handshake,
  Palette,
  WifiHigh,
  WifiSlash,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { Board, type BoardArrow } from '../components/Board.tsx';
import { EvalBar } from '../components/game/EvalBar.tsx';
import { MentorPanel } from '../components/game/MentorPanel.tsx';
import { MoveList } from '../components/game/MoveList.tsx';
import { PlayerCard } from '../components/game/PlayerCard.tsx';
import { ResultDialog } from '../components/game/ResultDialog.tsx';
import { WatchBar } from '../components/game/WatchBar.tsx';
import { PieceColorsSheet } from '../components/PieceColors.tsx';
import { QrCode } from '../components/QrCode.tsx';
import { useToast } from '../components/Toasts.tsx';
import { Badge, Button, Card, Segmented, Skeleton } from '../components/ui.tsx';
import { copyText } from '../lib/clipboard.ts';
import { REASON_LABEL, SIDE_LABEL } from '../lib/format.ts';
import { useFullscreen } from '../lib/fullscreen.ts';
import { useCoordinates } from '../lib/preferences.ts';
import { useMeta } from '../lib/queries.ts';
import { useGame } from '../lib/useGame.ts';
import { usePlayback } from '../lib/usePlayback.ts';
import { TARGET } from '../platform/runtime.ts';
import { useRoomGuest } from '../room/context.ts';
import { ensureHosting, type HostState, useHostState } from '../room/host.ts';
import { DEFAULT_ROOM_PORT as ROOM_PORT, ROOMS_AVAILABLE } from '../room/native.ts';
import s from './GamePage.module.css';

type Tab = 'mentor' | 'moves';

/**
 * Visitando uma sala (`useRoomGuest() !== 'none'`): a partida vive no celular de outra pessoa;
 * esta tela só a mostra e manda os lances por aquela conexão (ver room/guest.ts, RemoteGame.tsx e
 * a página do navegador em room/web/).
 */
export function GamePage({ id }: { id: string }) {
  const guest = useRoomGuest();
  const remote = guest !== 'none';
  const live = useGame(id);
  const { game, display } = live;
  const host = useHostState();
  // Sala entre celulares: este aparelho abre a porta na Wi-Fi enquanto a partida não termina.
  const hosts =
    ROOMS_AVAILABLE && !remote && game?.mode === 'lan' && game.you !== null && game.status !== 'finished';
  useEffect(() => {
    if (hosts) ensureHosting(id);
  }, [hosts, id]);
  const meta = useMeta();
  const toast = useToast();
  const [flipped, setFlipped] = useState(false);
  const [tab, setTab] = useState<Tab | null>(null);
  const [hintStage, setHintStage] = useState<0 | 1 | 2>(0);
  const [preview, setPreview] = useState<BoardArrow[] | null>(null);
  const [confirmResign, setConfirmResign] = useState(false);
  const [dialogClosed, setDialogClosed] = useState(false);
  const fullscreen = useFullscreen({ restore: true });
  const [coordinates, setCoordinates] = useCoordinates();
  const [colorsOpen, setColorsOpen] = useState(false);
  // Encenação a partir da posição confirmada pelo servidor; qualquer lance novo a encerra.
  const boardColRef = useRef<HTMLDivElement>(null);
  const playback = usePlayback(game?.variant, game?.fen, boardColRef);
  // Assistir não pode custar tempo de relógio: pausa enquanto encena e retoma ao terminar.
  const autoPaused = useRef(false);
  const { send } = live;
  useEffect(() => {
    if (playback.active || !autoPaused.current) return;
    autoPaused.current = false;
    send({ type: 'pause', paused: false });
  }, [playback.active, send]);
  // Saiu da tela no meio da encenação: não deixa a partida presa no modo estudo.
  useEffect(
    () => () => {
      if (!autoPaused.current) return;
      autoPaused.current = false;
      send({ type: 'pause', paused: false });
    },
    [send],
  );

  // Atalho "F" alterna a tela cheia (fora de campos de texto).
  useEffect(() => {
    if (!fullscreen.supported) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'f' && e.key !== 'F') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      fullscreen.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen.supported, fullscreen.toggle]);

  // Nova posição: zera dica e prévia.
  const ply = game?.moves.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reinicia a cada lance.
  useEffect(() => {
    setHintStage(0);
    setPreview(null);
    setConfirmResign(false);
  }, [ply]);

  const counts = useMemo(() => {
    if (!display || !game) return null;
    const pos = Position.fromFen(game.variant, display.fen);
    return {
      white: { men: pos.counts[0]!, kings: pos.counts[1]! },
      black: { men: pos.counts[2]!, kings: pos.counts[3]! },
    };
  }, [display, game]);

  if (!game || !display || !counts) {
    return (
      <div className={s.layout} aria-busy="true">
        <div className={s.boardCol}>
          <Skeleton height={60} />
          <Skeleton height="min(80vw, 640px)" />
          <Skeleton height={60} />
        </div>
      </div>
    );
  }

  const you = game.you;
  // Mesmo aparelho: quem tem a vez joga por ali; o tabuleiro fica parado (brancas embaixo).
  const local = game.mode === 'local';
  const active = game.status === 'active';
  const actor: Side | null = local ? (active ? game.turn : null) : you;
  const baseOrientation: Side = you ?? 'white';
  const orientation: Side = flipped ? (baseOrientation === 'white' ? 'black' : 'white') : baseOrientation;
  const top: Side = orientation === 'white' ? 'black' : 'white';
  const bottom: Side = orientation;
  const yourTurn = active && actor !== null && game.turn === actor && !game.paused;
  const nameOf = (side: Side) => game.players[side].name;
  const activeTab: Tab = tab ?? (game.mentor ? 'mentor' : 'moves');
  const lastEval = game.reviews.at(-1)?.evalWhite ?? live.lastReview?.evalWhite ?? 0;
  const showEval = game.mentor || game.status === 'finished';

  const hintArrows: BoardArrow[] =
    live.hint && hintStage === 2 ? [{ path: live.hint.path, tone: 'hint' }] : [];
  const frame = playback.frame;
  const watchedPly = frame?.phase === 'play' ? playback.scene?.plies[frame.ply] : undefined;
  const arrows: BoardArrow[] = frame
    ? watchedPly
      ? [{ path: watchedPly.path, tone: watchedPly.actor === 'you' ? 'brass' : 'steel' }]
      : []
    : (preview ?? hintArrows);
  const highlight = !frame && live.hint && hintStage >= 1 ? [live.hint.square] : [];

  const statusText = (() => {
    if (game.status === 'waiting') return 'Aguardando adversário';
    if (game.result) {
      const r = game.result;
      if (local && r.winner) return `${nameOf(r.winner)} venceu por ${REASON_LABEL[r.reason]}`;
      return r.winner
        ? `${SIDE_LABEL[r.winner]} venceram por ${REASON_LABEL[r.reason]}`
        : `Empate por ${REASON_LABEL[r.reason]}`;
    }
    if (frame) return 'Assistindo a linha';
    if (game.paused) return 'Modo estudo — partida pausada';
    if (local) return `Vez de ${nameOf(game.turn)} · ${SIDE_LABEL[game.turn].toLowerCase()}`;
    if (yourTurn) return 'Sua vez';
    if (game.aiThinking) return 'IA pensando…';
    return `Vez das ${SIDE_LABEL[game.turn].toLowerCase()}`;
  })();

  const player = (side: Side) => (
    <PlayerCard
      side={side}
      player={game.players[side]}
      isYou={!local && you === side}
      local={local}
      toMove={active && game.turn === side}
      thinking={game.aiThinking && game.turn === side}
      pieces={counts[side]}
      clock={game.clock}
      receivedAt={live.receivedAt}
      paused={game.paused}
    />
  );

  const inviteUrls = (meta.data?.lanUrls ?? [location.origin]).map((u) => `${u}/sala/${game.roomCode}`);

  return (
    <div className={s.layout}>
      <div ref={boardColRef} className={s.boardCol} data-watching={playback.active || undefined}>
        <div className={s.topBar}>
          <Link
            href="/"
            className={s.back}
            aria-label={guest === 'browser' ? 'Sair da sala' : 'Voltar ao início'}
          >
            <ArrowLeft aria-hidden="true" />
          </Link>
          <div className={s.status} role="status" aria-live="polite">
            <span className={`${s.statusDot} ${yourTurn ? s.statusYou : ''}`} aria-hidden="true" />
            {statusText}
          </div>
          <Badge>
            {VARIANTS[game.variant].name} {VARIANTS[game.variant].short}
          </Badge>
          {live.connection !== 'open' && (
            <Badge tone="warn">
              <WifiSlash aria-hidden="true" /> reconectando
            </Badge>
          )}
          {fullscreen.supported && (
            <button
              type="button"
              className={s.iconButton}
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

        <div className={s.playerTop}>{player(top)}</div>
        <div className={s.boardRow}>
          {showEval && <EvalBar evalWhite={lastEval} orientation={orientation} />}
          <div className={`${s.boardWrap} ${game.paused ? s.pausedBoard : ''}`}>
            <Board
              variant={game.variant}
              fen={frame?.fen ?? display.fen}
              orientation={orientation}
              movable={yourTurn && !frame ? actor : null}
              onMove={(key) => live.move(key)}
              lastMove={frame ? frame.lastMove : display.lastMove}
              pace={frame?.pace ?? (display.lastMoveByOpponent ? 'opponent' : 'own')}
              arrows={arrows}
              highlight={highlight}
              label={`Tabuleiro ${VARIANTS[game.variant].short}. ${statusText}.`}
            />
            {game.status === 'waiting' && TARGET === 'app' && (
              <DeviceRoom
                code={game.roomCode}
                host={host}
                onRetry={() => ensureHosting(id)}
                onCancel={() => live.send({ type: 'resign' })}
              />
            )}
            {game.status === 'waiting' && TARGET !== 'app' && (
              <div className={s.waiting}>
                <p className="eyebrow">Convide alguém da sua rede</p>
                <p className={s.roomCode}>
                  <span className="visually-hidden">Código da sala: </span>
                  {game.roomCode}
                </p>
                <div className={s.inviteList}>
                  {inviteUrls.map((u) => (
                    <button
                      key={u}
                      type="button"
                      className={`${s.invite} mono`}
                      onClick={() =>
                        void copyText(u).then((ok) =>
                          toast(
                            ok ? 'Link copiado' : 'Não foi possível copiar. Selecione e copie manualmente.',
                            ok ? 'success' : 'error',
                          ),
                        )
                      }
                    >
                      {u}
                      <Copy aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <p className={s.waitingNote}>
                  <CircleNotch className={s.spin} aria-hidden="true" /> Aguardando o adversário entrar…
                </p>
                <Button variant="ghost" onClick={() => live.send({ type: 'resign' })}>
                  Cancelar sala
                </Button>
              </div>
            )}
          </div>
        </div>
        <div className={s.playerBottom}>{player(bottom)}</div>

        <PieceColorsSheet open={colorsOpen} onClose={() => setColorsOpen(false)} />
        {playback.active ? (
          <div className={s.watch}>
            <WatchBar playback={playback} />
          </div>
        ) : (
          <div className={s.controls} role="toolbar" aria-label="Ações da partida">
            <Button variant="ghost" onClick={() => setFlipped((f) => !f)} aria-label="Virar tabuleiro">
              <ArrowsDownUp aria-hidden="true" />
              <span className={s.controlLabel}>Virar</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => setCoordinates(!coordinates)}
              aria-pressed={coordinates}
              aria-label="Mostrar o nome das casas"
              title="Mostrar o nome de cada casa (a1, c3…)"
            >
              <GridFour weight={coordinates ? 'fill' : 'regular'} aria-hidden="true" />
              <span className={s.controlLabel}>Casas</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => setColorsOpen(true)}
              aria-haspopup="dialog"
              aria-label="Cores das peças"
              title="Trocar a cor das peças"
            >
              <Palette aria-hidden="true" />
              <span className={s.controlLabel}>Cores</span>
            </Button>
            {game.canUndo && (
              <Button
                variant="ghost"
                onClick={() => live.send({ type: 'undo' })}
                aria-label={local ? 'Voltar um lance' : 'Desfazer lance'}
              >
                <ArrowCounterClockwise aria-hidden="true" />
                <span className={s.controlLabel}>{local ? 'Voltar' : 'Desfazer'}</span>
              </Button>
            )}
            {active && local && (
              <LocalActions
                key={ply}
                white={nameOf('white')}
                black={nameOf('black')}
                turn={game.turn}
                onDraw={() => live.send({ type: 'draw', action: 'offer' })}
                onResign={(side) => live.send({ type: 'resign', side })}
              />
            )}
            {active && you && !local && (
              <>
                <Button
                  variant="ghost"
                  onClick={() =>
                    live.send({
                      type: 'draw',
                      action: game.drawOffer && game.drawOffer !== you ? 'accept' : 'offer',
                    })
                  }
                  disabled={game.drawOffer === you}
                  aria-label={game.drawOffer && game.drawOffer !== you ? 'Aceitar empate' : 'Propor empate'}
                >
                  <Handshake aria-hidden="true" />
                  <span className={s.controlLabel}>
                    {game.drawOffer === you
                      ? 'Empate proposto'
                      : game.drawOffer
                        ? 'Aceitar empate'
                        : 'Empate'}
                  </span>
                </Button>
                {confirmResign ? (
                  <Button variant="danger" onClick={() => live.send({ type: 'resign' })} autoFocus>
                    <Flag weight="fill" aria-hidden="true" /> Confirmar abandono
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmResign(true)}
                    aria-label="Abandonar partida"
                  >
                    <Flag aria-hidden="true" />
                    <span className={s.controlLabel}>Abandonar</span>
                  </Button>
                )}
              </>
            )}
            {game.drawOffer && game.drawOffer !== you && active && (
              <Button variant="ghost" onClick={() => live.send({ type: 'draw', action: 'decline' })}>
                Recusar empate
              </Button>
            )}
          </div>
        )}
      </div>

      <Card className={s.panel}>
        {game.mentorAllowed && (
          <div className={s.tabs}>
            <Segmented
              label="Painel"
              value={activeTab}
              onChange={setTab}
              options={[
                { value: 'mentor', label: 'Mentor' },
                { value: 'moves', label: `Lances · ${Math.ceil(game.moves.length / 2)}` },
              ]}
            />
          </div>
        )}
        {activeTab === 'mentor' && game.mentorAllowed ? (
          <MentorPanel
            game={game}
            yourTurn={yourTurn}
            hint={live.hint}
            tree={live.tree}
            busy={live.busy}
            lastReview={live.lastReview}
            hintStage={hintStage}
            onHintStage={setHintStage}
            onRequestHint={() => live.send({ type: 'hint' })}
            onRequestTree={() => live.send({ type: 'lookahead' })}
            onToggleMentor={(enabled) => live.send({ type: 'mentor', enabled })}
            onPause={(paused) => {
              // O jogador assumiu o modo estudo: a encenação não o desfaz ao terminar.
              autoPaused.current = false;
              live.send({ type: 'pause', paused });
            }}
            onPreview={setPreview}
            onWatch={(lines) => {
              // Só pausa se a encenação de fato começou; senão nada a retomaria depois.
              if (!playback.watch(lines)) return;
              if (active && game.clock && !game.paused) {
                autoPaused.current = true;
                send({ type: 'pause', paused: true });
              }
            }}
          />
        ) : (
          <MoveList
            moves={game.moves}
            reviews={game.reviews}
            blackStarts={Position.fromFen(game.variant, game.startFen).side === -1}
          />
        )}
        {game.status === 'finished' && guest !== 'browser' && (
          <div className={s.finishedBar}>
            <Link href={`/historico/${game.id}`}>Revisão completa com gráfico e explicações →</Link>
          </div>
        )}
      </Card>

      {game.status === 'finished' && game.result && !dialogClosed && (
        <ResultDialog game={game} rewards={live.rewards} onClose={() => setDialogClosed(true)} />
      )}
    </div>
  );
}

/** Empate e abandono quando os dois dividem o aparelho: cada ação pede a confirmação de quem age. */
function LocalActions({
  white,
  black,
  turn,
  onDraw,
  onResign,
}: {
  white: string;
  black: string;
  turn: Side;
  onDraw: () => void;
  onResign: (side: Side) => void;
}) {
  const [confirm, setConfirm] = useState<'draw' | 'resign' | null>(null);
  if (confirm === 'draw') {
    return (
      <div className={s.confirmGroup} role="group" aria-label="Confirmar empate">
        <Button variant="primary" onClick={onDraw} autoFocus>
          <Handshake weight="fill" aria-hidden="true" /> Os dois aceitam
        </Button>
        <Button variant="ghost" onClick={() => setConfirm(null)}>
          Voltar
        </Button>
      </div>
    );
  }
  if (confirm === 'resign') {
    // Quem tem a vez vem primeiro: é quase sempre quem desiste.
    const order: Side[] = turn === 'white' ? ['white', 'black'] : ['black', 'white'];
    return (
      <div className={s.confirmGroup} role="group" aria-label="Quem abandona?">
        {order.map((side, i) => (
          <Button key={side} variant="danger" onClick={() => onResign(side)} autoFocus={i === 0}>
            <Flag weight="fill" aria-hidden="true" /> {side === 'white' ? white : black} abandona
          </Button>
        ))}
        <Button variant="ghost" onClick={() => setConfirm(null)}>
          Voltar
        </Button>
      </div>
    );
  }
  return (
    <>
      <Button variant="ghost" onClick={() => setConfirm('draw')} aria-label="Combinar empate">
        <Handshake aria-hidden="true" />
        <span className={s.controlLabel}>Empate</span>
      </Button>
      <Button variant="ghost" onClick={() => setConfirm('resign')} aria-label="Abandonar partida">
        <Flag aria-hidden="true" />
        <span className={s.controlLabel}>Abandonar</span>
      </Button>
    </>
  );
}

/** Sala aberta neste celular: o código para ditar e, se a busca automática falhar, o endereço. */
function DeviceRoom({
  code,
  host,
  onRetry,
  onCancel,
}: {
  code: string | null;
  host: HostState;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const copy = (text: string, what: string) =>
    void copyText(text).then((ok) =>
      toast(ok ? `${what} copiado` : 'Não foi possível copiar.', ok ? 'success' : 'error'),
    );
  const open = host.status === 'open';
  // Navegadores precisam da porta sempre; no app, a padrão pode ficar de fora.
  const pages = open ? host.addresses.map((a) => `http://${a}:${host.port}`) : [];
  const typed = open ? host.addresses.map((a) => (host.port === ROOM_PORT ? a : `${a}:${host.port}`)) : [];
  return (
    <div className={s.waiting}>
      <p className="eyebrow">{open ? 'Sala aberta neste celular' : 'Sala neste celular'}</p>
      <p className={s.roomCode}>
        <span className="visually-hidden">Código da sala: </span>
        {code}
      </p>
      {open && (
        <>
          {pages[0] && code && (
            <div className={s.joinWays}>
              <section className={s.joinWay} aria-labelledby="sala-navegador">
                <h2 id="sala-navegador" className={s.joinWayTitle}>
                  <Browser aria-hidden="true" /> Computador, tablet ou iPhone
                </h2>
                <div className={s.qr}>
                  <QrCode
                    value={`${pages[0]}/#${code}`}
                    label="QR code para entrar na sala pelo navegador, com o código já preenchido"
                  />
                </div>
                <p className={s.waitingHelp}>Aponte a câmera, ou abra no navegador:</p>
                {pages.map((page) => (
                  <button
                    key={page}
                    type="button"
                    className={`${s.invite} mono`}
                    onClick={() => copy(page, 'Endereço')}
                    aria-label={`Copiar endereço ${page}`}
                  >
                    {page.replace('http://', '')}
                    <Copy aria-hidden="true" />
                  </button>
                ))}
              </section>
              <section className={s.joinWay} aria-labelledby="sala-app">
                <h2 id="sala-app" className={s.joinWayTitle}>
                  <DeviceMobile aria-hidden="true" /> Outro Android com o Dama
                </h2>
                <p className={s.waitingHelp}>
                  <strong>Jogar com outra pessoa → Entrar numa sala</strong>. Se ela não aparecer, digite{' '}
                  {typed.map((t, i) => (
                    <span key={t}>
                      {i > 0 && ' ou '}
                      <span className="mono">{t}</span>
                    </span>
                  ))}
                  .
                </p>
              </section>
            </div>
          )}
          <p className={s.waitingNote}>
            <CircleNotch className={s.spin} aria-hidden="true" /> Aguardando o outro jogador, na mesma Wi-Fi…
          </p>
        </>
      )}
      {host.status === 'opening' && (
        <p className={s.waitingNote}>
          <CircleNotch className={s.spin} aria-hidden="true" /> Abrindo a sala na Wi-Fi…
        </p>
      )}
      {host.status === 'error' && (
        <>
          <p className={s.waitingHelp} role="alert">
            {host.message} Confira se a Wi-Fi está ligada.
          </p>
          <Button onClick={onRetry}>
            <WifiHigh aria-hidden="true" /> Tentar de novo
          </Button>
        </>
      )}
      {!ROOMS_AVAILABLE && (
        <p className={s.waitingHelp}>Salas entre celulares funcionam no app Android instalado.</p>
      )}
      <Button variant="ghost" onClick={onCancel}>
        Cancelar sala
      </Button>
    </div>
  );
}
