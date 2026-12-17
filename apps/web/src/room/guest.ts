import type { PluginListenerHandle } from '@capacitor/core';
import type { GameView, ServerMessage, Side } from '@dama/protocol';
import { api } from '../lib/api.ts';
import { FINAL_CLOSE, Socket } from '../lib/socket.ts';
import type { SocketLike } from '../lib/transport.ts';
import { helloLine, parseChallenge, parseVerdict } from './handshake.ts';
import { type JoinFailure, joinFailure, LocalRoom, quiet } from './native.ts';
import { parseHostLine } from './wire.ts';

/**
 * Entrar numa sala hospedada no celular de outra pessoa. A partida inteira vive no aparelho do
 * anfitrião; aqui fica uma conexão com reconexão automática (a mesma classe `Socket` do servidor,
 * com outro transporte) e, no app, a cópia da partida no seu histórico no fim.
 *
 * Dois jeitos de chegar: pelo app (plugin nativo, `NativeLink`) ou por qualquer navegador que
 * abriu a página servida pela própria sala (`BrowserLink`). O resto é igual.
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

/** O que um meio de conexão avisa ao transporte, já depois do desafio com o código. */
export interface LinkEvents {
  opened(): void;
  line(data: string): void;
  /** Não entrou (código errado, sala cheia, rede…). */
  failed(failure: JoinFailure): void;
  /** Caiu depois de ter entrado. */
  closed(): void;
}

/** Uma tentativa de conexão com o anfitrião: pelo plugin nativo (app) ou WebSocket (navegador). */
export interface RoomLink {
  open(events: LinkEvents): void;
  send(data: string): void;
  close(): void;
}

let nextConn = 1;
/** A tentativa mais recente: só ela pode mandar o nativo desligar o cliente (que é um só). */
let latestConn = 0;

/** App: uma conexão TCP autenticada pelo plugin nativo (RoomClient.java). */
export class NativeLink implements RoomLink {
  private readonly conn = nextConn++;
  private handles: PluginListenerHandle[] = [];
  private state: 'idle' | 'joining' | 'open' | 'done' = 'idle';
  /** O anfitrião se apresenta logo após o OK — às vezes antes de `join` resolver aqui. */
  private early: string[] = [];
  private readonly target: RoomTarget;

  constructor(target: RoomTarget) {
    this.target = target;
    latestConn = this.conn;
  }

  open(events: LinkEvents): void {
    this.state = 'joining';
    quiet(this.start(events), 'entrar na sala');
  }

  private async start(events: LinkEvents): Promise<void> {
    this.handles = await Promise.all([
      LocalRoom.addListener('hostMessage', ({ conn, data }) => {
        if (conn !== this.conn) return;
        if (this.state === 'joining') this.early.push(data);
        else if (this.state === 'open') events.line(data);
      }),
      LocalRoom.addListener('hostClosed', ({ conn }) => {
        if (conn !== this.conn || this.state !== 'open') return;
        this.release();
        events.closed();
      }),
    ]);
    try {
      await LocalRoom.join({ ...this.target, device: deviceId(), conn: this.conn });
    } catch (err) {
      if (this.state === 'done') return;
      this.release();
      events.failed(joinFailure(err));
      return;
    }
    if (this.state !== 'joining') {
      // Fechada enquanto entrava: não deixa a conexão nativa pendurada.
      if (latestConn === this.conn) quiet(LocalRoom.leave(), 'sair');
      return;
    }
    this.state = 'open';
    events.opened();
    for (const line of this.early.splice(0)) if (this.state === 'open') events.line(line);
  }

  send(data: string): void {
    if (this.state === 'open') quiet(LocalRoom.sendToHost({ data }), 'enviar');
  }

  close(): void {
    if (this.state === 'done') return;
    if (latestConn === this.conn && this.state === 'open') quiet(LocalRoom.leave(), 'sair');
    this.release();
  }

  private release(): void {
    this.state = 'done';
    for (const h of this.handles) quiet(h.remove(), 'soltar ouvinte');
    this.handles = [];
  }
}

/** Tempo para o anfitrião desafiar e responder; depois disso a tentativa conta como sem resposta. */
const BROWSER_HANDSHAKE_MS = 10_000;

/**
 * Navegador (computador, tablet, celular sem o app): a página veio da própria sala, então o
 * WebSocket vai para a mesma origem. O desafio é o mesmo do app (ver handshake.ts).
 */
export class BrowserLink implements RoomLink {
  private ws: WebSocket | null = null;
  private state: 'challenge' | 'verdict' | 'open' | 'done' = 'challenge';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly url: string;
  private readonly code: string;
  private readonly name: string;

  constructor(url: string, code: string, name: string) {
    this.url = url;
    this.code = code;
    this.name = name;
  }

  open(events: LinkEvents): void {
    const fail = (failure: JoinFailure) => {
      if (this.state === 'done') return;
      this.finish();
      events.failed(failure);
    };
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (err) {
      if (!(err instanceof SyntaxError) && !(err instanceof DOMException)) throw err;
      fail('unreachable');
      return;
    }
    this.ws = ws;
    this.timer = setTimeout(() => fail('timeout'), BROWSER_HANDSHAKE_MS);
    ws.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      if (this.state === 'challenge') {
        const nonce = parseChallenge(event.data);
        if (!nonce) return fail('version');
        this.state = 'verdict';
        ws.send(helloLine(this.code, nonce, deviceId(), this.name));
      } else if (this.state === 'verdict') {
        const refused = parseVerdict(event.data);
        if (refused) return fail(refused);
        this.state = 'open';
        if (this.timer) clearTimeout(this.timer);
        events.opened();
      } else if (this.state === 'open') {
        events.line(event.data);
      }
    };
    ws.onclose = () => {
      if (this.state === 'open') {
        this.finish();
        events.closed();
      } else {
        fail('unreachable');
      }
    };
  }

  send(data: string): void {
    if (this.state === 'open') this.ws?.send(data);
  }

  close(): void {
    this.finish();
  }

  private finish(): void {
    if (this.state === 'done') return;
    this.state = 'done';
    if (this.timer) clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.close();
    }
  }
}

/** O transporte da `Socket` sobre um meio de conexão com o anfitrião. */
class RemoteTransport implements SocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private readonly session: RemoteSession;
  private readonly link: RoomLink;

  constructor(session: RemoteSession) {
    this.session = session;
    this.link = session.newLink();
    this.link.open({
      opened: () => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.(new Event('open'));
      },
      line: (data) => this.receive(data),
      failed: (failure) => {
        this.session.failed(failure);
        this.finish(FINAL_FAILURES.has(failure) ? FINAL_CLOSE : 1006);
      },
      closed: () => this.finish(1006),
    });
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
    if (this.readyState === 1) this.link.send(data);
  }

  close(code = 1000): void {
    if (this.readyState >= 2) return;
    this.link.close();
    this.finish(code);
  }

  private finish(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code }));
  }
}

/**
 * Uma visita a uma sala. `start()` resolve com a partida quando o anfitrião apresenta a sala, ou
 * rejeita com o motivo de não ter entrado. Depois disso, a conexão se refaz sozinha nas quedas.
 */
export interface Visit {
  readonly code: string;
  readonly name: string;
  /** Nova tentativa de conexão (a primeira e cada reconexão). */
  readonly link: () => RoomLink;
  /** Guarda a partida no histórico deste aparelho no fim: só no app, que tem servidor próprio. */
  readonly keepsHistory: boolean;
}

export class RemoteSession {
  readonly visit: Visit;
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

  constructor(visit: Visit) {
    this.visit = visit;
    this.socket = new Socket(() => new RemoteTransport(this));
    this.socket.on((msg) => this.observe(msg));
  }

  newLink(): RoomLink {
    return this.visit.link();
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
   * Prêmios do anfitrião são do perfil que ele criou para você lá — não valem aqui. No app, os
   * seus vêm da cópia da partida no seu histórico (ver `importGame`); no navegador, não há.
   */
  intercept(msg: ServerMessage): boolean {
    if (msg.type !== 'rewards') return false;
    this.rewardsSeen = true;
    if (this.visit.keepsHistory) this.scheduleImport(800);
    return true;
  }

  private observe(msg: ServerMessage): void {
    if (msg.type !== 'state' || msg.game.id !== this.gameId) return;
    this.latest = msg.game;
    if (!this.visit.keepsHistory || msg.game.status !== 'finished' || this.imported) return;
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

/** Pelo app: o anfitrião num endereço da Wi-Fi (achado na busca ou digitado). */
export function joinRoom(target: RoomTarget): Promise<RemoteSession> {
  return visit({
    code: target.code,
    name: target.name,
    link: () => new NativeLink(target),
    keepsHistory: true,
  });
}

/** Pelo navegador: a página veio da sala, o WebSocket vai para a mesma origem. */
export function joinRoomInBrowser(code: string, name: string): Promise<RemoteSession> {
  const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
  return visit({ code, name, link: () => new BrowserLink(url, code, name), keepsHistory: false });
}

async function visit(v: Visit): Promise<RemoteSession> {
  current?.leave();
  const session = new RemoteSession(v);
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
