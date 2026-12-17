import type { ClientMessage, ServerMessage } from '@dama/protocol';
import { openSocket, type SocketLike } from '@dama/transport';

type Listener = (message: ServerMessage) => void;
export type ConnectionState = 'connecting' | 'open' | 'closed';

const OPEN = 1;

/**
 * Códigos de fechamento 4000–4999: o outro lado encerrou de vez (sala cheia, código errado, sala
 * encerrada). Reconectar não adiantaria, então a conexão para e avisa quem estiver ouvindo.
 */
export const FINAL_CLOSE = 4000;

/**
 * Conexão de partidas com reconexão exponencial e reassinatura automática das partidas abertas.
 * Uma por aba para o servidor (o cookie de sessão autentica o handshake); outra, com transporte
 * próprio, para a sala hospedada no celular de outra pessoa (ver room/guest.ts).
 */
export class Socket {
  private readonly open: () => SocketLike;
  private ws: SocketLike | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly stateListeners = new Set<(s: ConnectionState) => void>();
  private readonly subscriptions = new Map<string, number>();
  private readonly outbox: ClientMessage[] = [];
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private ended = false;
  state: ConnectionState = 'closed';

  constructor(open: () => SocketLike) {
    this.open = open;
  }

  private setState(s: ConnectionState): void {
    this.state = s;
    for (const l of this.stateListeners) l(s);
  }

  connect(): void {
    if (this.ended || (this.ws && this.ws.readyState <= OPEN)) return;
    this.setState('connecting');
    const ws = this.open();
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setState('open');
      for (const gameId of this.subscriptions.keys()) this.raw({ type: 'subscribe', gameId });
      for (const m of this.outbox.splice(0)) this.raw(m);
      this.heartbeat = setInterval(() => this.raw({ type: 'ping' }), 25_000);
    };
    ws.onmessage = (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch (err) {
        if (err instanceof SyntaxError) return;
        throw err;
      }
      for (const l of this.listeners) l(msg);
    };
    ws.onclose = (event) => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      if (this.ws !== ws) return;
      this.ws = null;
      if (event?.code >= FINAL_CLOSE && event.code < 5000) this.ended = true;
      this.setState('closed');
      if (!this.ended) this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.timer || (this.subscriptions.size === 0 && this.listeners.size === 0)) return;
    const delay = Math.min(10_000, 400 * 2 ** this.attempt) * (0.7 + Math.random() * 0.6);
    this.attempt++;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private raw(message: ClientMessage): void {
    this.ws?.send(JSON.stringify(message));
  }

  send(message: ClientMessage): void {
    if (this.ws?.readyState === OPEN) this.raw(message);
    else {
      if (message.type !== 'ping' && message.type !== 'subscribe') this.outbox.push(message);
      this.connect();
    }
  }

  /** Assina uma partida; devolve a função para cancelar. Conta referências por partida. */
  subscribe(gameId: string): () => void {
    const count = this.subscriptions.get(gameId) ?? 0;
    this.subscriptions.set(gameId, count + 1);
    if (count === 0) this.send({ type: 'subscribe', gameId });
    this.connect();
    return () => {
      const n = (this.subscriptions.get(gameId) ?? 1) - 1;
      if (n <= 0) {
        this.subscriptions.delete(gameId);
        if (this.ws?.readyState === OPEN) this.raw({ type: 'unsubscribe', gameId });
      } else this.subscriptions.set(gameId, n);
    };
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onState(listener: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Entrega uma mensagem produzida aqui mesmo (ex.: prêmios calculados no aparelho). */
  inject(message: ServerMessage): void {
    for (const l of this.listeners) l(message);
  }

  /** Encerra de vez: sem reconexão, assinaturas e fila descartadas. */
  dispose(): void {
    this.ended = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.subscriptions.clear();
    this.outbox.length = 0;
    const ws = this.ws;
    this.ws = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    ws?.close();
    this.setState('closed');
  }
}

export const socket = new Socket(openSocket);
