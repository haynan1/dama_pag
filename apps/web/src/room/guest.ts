import type { PluginListenerHandle } from '@capacitor/core';
import type { GameView, ServerMessage, Side } from '@dama/protocol';
import { api } from '../lib/api.ts';
import { FINAL_CLOSE, Socket } from '../lib/socket.ts';
import type { SocketLike } from '../lib/transport.ts';
import { type JoinFailure, joinFailure, LocalRoom, quiet } from './native.ts';
import { parseHostLine } from './wire.ts';

/**
 * Entrar numa sala hospedada no celular de outra pessoa. A partida inteira vive no aparelho do
 * anfitrião; aqui fica uma conexão com reconexão automática (a mesma classe `Socket` do servidor,
 * com outro transporte) e, no fim, a cópia da partida no seu histórico.
 */

export interface RoomTarget {
  readonly host: string;
  readonly port: number;
  readonly code: string;
  readonly name: string;
}

const DEVICE_KEY = 'dama:device-id';
/** Falhas em que tentar de novo não muda nada. */
const FINAL_FAILURES = new Set<JoinFailure>(['code', 'blocked', 'busy', 'version', 'not-local']);
/** Erros do anfitrião que encerram a sala para este aparelho. */
const FINAL_ERRORS = new Set(['room-full', 'not-found']);

/** Id aleatório deste aparelho: o anfitrião reconhece quem volta, e nada mais. */
export function deviceId(): string {
  try {
    const saved = localStorage.getItem(DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{16,64}$/.test(saved)) return saved;
  } catch {
    // armazenamento indisponível: id de sessão
  }
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const id = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  try {
    localStorage.setItem(DEVICE_KEY, id);
  } catch {
    // segue sem guardar
  }
  return id;
}

let nextConn = 1;
/** A tentativa mais recente: só ela pode mandar o nativo desligar o cliente (que é um só). */
let latestConn = 0;

/** O transporte da `Socket` sobre o plugin nativo: uma conexão TCP autenticada com o anfitrião. */
class RemoteTransport implements SocketLike {
  readyState = 0;
  private readonly conn = nextConn++;
  /** O anfitrião se apresenta logo após o OK — às vezes antes de `join` resolver aqui. */
  private early: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private handles: PluginListenerHandle[] = [];
  private readonly session: RemoteSession;

  constructor(session: RemoteSession) {
    this.session = session;
    latestConn = this.conn;
    quiet(this.start(), 'entrar na sala');
  }

  private async start(): Promise<void> {
    this.handles = await Promise.all([
      LocalRoom.addListener('hostMessage', ({ conn, data }) => {
        if (conn !== this.conn) return;
        if (this.readyState === 0) this.early.push(data);
        else this.receive(data);
      }),
      LocalRoom.addListener('hostClosed', ({ conn }) => {
        if (conn === this.conn) this.finish(1006);
      }),
    ]);
    try {
      await LocalRoom.join({ ...this.session.target, device: deviceId(), conn: this.conn });
    } catch (err) {
      const failure = joinFailure(err);
      this.session.failed(failure);
      this.finish(FINAL_FAILURES.has(failure) ? FINAL_CLOSE : 1006);
      return;
    }
    if (this.readyState !== 0) {
      // Fechada enquanto entrava: não deixa a conexão nativa pendurada.
      if (latestConn === this.conn) quiet(LocalRoom.leave(), 'sair');
      return;
    }
    this.readyState = 1;
    this.onopen?.(new Event('open'));
    for (const line of this.early.splice(0)) this.receive(line);
  }

  private receive(line: string): void {
    if (this.readyState !== 1) return;
    const msg = parseHostLine(line);
    if (!msg) return;
    if (msg.type === 'welcome') {
      this.session.welcomed(msg.gameId, msg.hostName);
      return;
    }
    if (this.session.intercept(msg)) return;
    this.onmessage?.(new MessageEvent('message', { data: line }));
    if (msg.type === 'error' && FINAL_ERRORS.has(msg.code)) {
      this.session.ended(msg.message);
      this.close(FINAL_CLOSE);
    }
  }

  send(data: string): void {
    if (this.readyState === 1) quiet(LocalRoom.sendToHost({ data }), 'enviar');
  }

  close(code = 1000): void {
    if (this.readyState >= 2) return;
    if (latestConn === this.conn) quiet(LocalRoom.leave(), 'sair');
    this.finish(code);
  }

  private finish(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const h of this.handles) quiet(h.remove(), 'soltar ouvinte');
    this.handles = [];
    this.onclose?.(new CloseEvent('close', { code }));
  }
}

/**
 * Uma visita a uma sala. `start()` resolve com a partida quando o anfitrião apresenta a sala, ou
 * rejeita com o motivo de não ter entrado. Depois disso, a conexão se refaz sozinha nas quedas.
 */
export class RemoteSession {
  readonly target: RoomTarget;
  readonly socket: Socket;
  hostName = '';
  gameId: string | null = null;
  /** Motivo do fim da visita (sala cheia, encerrada…), para a tela explicar. */
  endedWith: string | null = null;
  private resolveStart: ((gameId: string) => void) | null = null;
  private rejectStart: ((failure: JoinFailure) => void) | null = null;
  private latest: GameView | null = null;
  private rewardsSeen = false;
  private importTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private imported = false;
  private importAttempts = 0;

  constructor(target: RoomTarget) {
    this.target = target;
    this.socket = new Socket(() => new RemoteTransport(this));
    this.socket.on((msg) => this.observe(msg));
  }

  start(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.resolveStart = resolve;
      this.rejectStart = reject;
      this.socket.connect();
    });
  }

  welcomed(gameId: string, hostName: string): void {
    // A primeira apresentação define a partida; uma volta (reconexão) não a troca.
    if (this.gameId === null) this.gameId = gameId;
    this.hostName = hostName;
    this.resolveStart?.(this.gameId);
    this.resolveStart = null;
    this.rejectStart = null;
  }

  failed(failure: JoinFailure): void {
    if (this.rejectStart) {
      // Primeira tentativa: quem está na tela de entrar decide o que fazer.
      this.rejectStart(failure);
      this.resolveStart = null;
      this.rejectStart = null;
      this.socket.dispose();
    }
  }

  ended(message: string): void {
    this.endedWith = message;
  }

  /**
   * Prêmios do anfitrião são do perfil que ele criou para você lá — não valem aqui. Os seus vêm
   * da cópia da partida no seu histórico (ver `importGame`).
   */
  intercept(msg: ServerMessage): boolean {
    if (msg.type !== 'rewards') return false;
    this.rewardsSeen = true;
    this.scheduleImport(800);
    return true;
  }

  private observe(msg: ServerMessage): void {
    if (msg.type !== 'state' || msg.game.id !== this.gameId) return;
    this.latest = msg.game;
    if (msg.game.status !== 'finished' || this.imported) return;
    // As revisões terminam logo depois do fim; os prêmios do anfitrião marcam esse momento.
    if (this.rewardsSeen) this.scheduleImport(800);
    else this.fallbackTimer ??= setTimeout(() => void this.importGame(), 20_000);
  }

  private scheduleImport(ms: number): void {
    if (this.imported) return;
    if (this.importTimer) clearTimeout(this.importTimer);
    this.importTimer = setTimeout(() => void this.importGame(), ms);
  }

  private async importGame(): Promise<void> {
    const g = this.latest;
    if (this.imported || !g || g.status !== 'finished' || !g.result || !g.you) return;
    this.imported = true;
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    try {
      const { rewards } = await api.importGame(toImport(g, g.you));
      // Os seus prêmios entram como se viessem da partida: a tela de resultado os mostra.
      if (rewards) this.socket.inject({ type: 'rewards', gameId: g.id, rewards });
    } catch (err) {
      // Banco ocupado ou servidor do app reiniciando: tenta de novo, espaçando, até 3 vezes.
      this.imported = false;
      this.importAttempts++;
      console.error('não foi possível guardar a partida da sala', err);
      if (this.importAttempts < 3) this.scheduleImport(2_000 * this.importAttempts);
    }
  }

  leave(): void {
    if (this.importTimer) clearTimeout(this.importTimer);
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.socket.dispose();
  }
}

export function toImport(g: GameView, you: Side) {
  return {
    id: g.id,
    variant: g.variant,
    startFen: g.startFen,
    moves: g.moves.map((m) => m.key),
    you,
    names: { white: g.players.white.name, black: g.players.black.name },
    result: { winner: g.result!.winner, reason: g.result!.reason },
    timeControl: null,
    reviews: g.reviews.map((r) => ({ ...r, bestPv: [...r.bestPv], details: [...r.details] })),
  };
}

/** A visita em andamento (uma por vez), compartilhada entre a tela de entrar e a da partida. */
let current: RemoteSession | null = null;

export function currentSession(): RemoteSession | null {
  return current;
}

export async function joinRoom(target: RoomTarget): Promise<RemoteSession> {
  current?.leave();
  const session = new RemoteSession(target);
  current = session;
  try {
    await session.start();
  } catch (failure) {
    if (current === session) current = null;
    throw failure;
  }
  return session;
}

export function leaveRoom(): void {
  current?.leave();
  current = null;
}
