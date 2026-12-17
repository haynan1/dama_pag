import type { GameView, ServerMessage } from '@dama/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sala entre celulares, lado JavaScript: o formato do que trafega, a conexão que para de vez
 * quando reconectar não adianta e a visita do convidado (entrar, prêmios, cópia no histórico).
 * O plugin nativo é simulado; o nativo de verdade tem testes próprios na JVM.
 */

type Listener = (event: Record<string, unknown>) => void;
const native = vi.hoisted(() => {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    emit(event: string, data: Record<string, unknown>) {
      for (const l of listeners.get(event) ?? []) l(data);
    },
    joinResult: null as null | { code: string },
    joins: [] as Record<string, unknown>[],
    sent: [] as string[],
    imports: [] as unknown[],
  };
});

vi.mock('../src/room/native.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/room/native.ts')>();
  return {
    ...real,
    ROOMS_AVAILABLE: true,
    LocalRoom: {
      addListener: async (event: string, fn: Listener) => {
        const set = native.listeners.get(event) ?? new Set();
        set.add(fn);
        native.listeners.set(event, set);
        return { remove: async () => set.delete(fn) };
      },
      join: async (options: Record<string, unknown>) => {
        native.joins.push(options);
        if (native.joinResult) throw Object.assign(new Error(native.joinResult.code), native.joinResult);
      },
      sendToHost: async ({ data }: { data: string }) => {
        native.sent.push(data);
        return { sent: true };
      },
      leave: async () => undefined,
    },
  };
});

vi.mock('../src/lib/api.ts', () => ({
  api: {
    importGame: async (input: unknown) => {
      native.imports.push(input);
      return {
        id: 'x',
        rewards: {
          xpGained: 42,
          breakdown: [],
          ratingBefore: 1200,
          ratingAfter: 1200,
          levelBefore: 1,
          levelAfter: 1,
          achievements: [],
          accuracy: null,
          studiesCreated: 0,
        },
      };
    },
  },
}));

const { parseHostLine } = await import('../src/room/wire.ts');
const { FINAL_CLOSE, Socket } = await import('../src/lib/socket.ts');
const { deviceId, joinRoom, leaveRoom, toImport } = await import('../src/room/guest.ts');
const { parseRoomAddress } = await import('../src/pages/NearbyRooms.tsx');

const GAME = 'partida-remota-01';
const lastConn = () => native.joins.at(-1)!['conn'] as number;
const hostSays = (message: unknown) =>
  native.emit('hostMessage', { conn: lastConn(), data: JSON.stringify(message) });
const flush = () => new Promise((r) => setTimeout(r, 0));

function finishedGame(overrides: Partial<GameView> = {}): GameView {
  return {
    id: GAME,
    variant: 'brazilian',
    mode: 'lan',
    status: 'finished',
    roomCode: null,
    startFen: 'W:W21,22,23,24,25,26,27,28,29,30,31,32:B1,2,3,4,5,6,7,8,9,10,11,12',
    fen: 'W:W21:B1',
    turn: 'white',
    moves: [{ ply: 0, key: '22-18', notation: 'c3-d4', side: 'white', path: [22, 18], captures: [] }],
    players: {
      white: { kind: 'human', name: 'Ana', profileId: 'a', level: null, connected: true },
      black: { kind: 'human', name: 'Bia', profileId: 'b', level: null, connected: true },
    },
    you: 'black',
    result: { winner: 'black', reason: 'resign' },
    clock: null,
    paused: false,
    mentor: false,
    mentorAllowed: false,
    canUndo: false,
    drawOffer: null,
    aiThinking: false,
    assisted: false,
    reviews: [],
    ...overrides,
  };
}

beforeEach(() => {
  native.listeners.clear();
  native.joins.length = 0;
  native.sent.length = 0;
  native.imports.length = 0;
  native.joinResult = null;
  localStorage.clear();
});
afterEach(() => leaveRoom());

describe('o que trafega entre os celulares', () => {
  it('aceita a apresentação só no formato e versão certos', () => {
    expect(parseHostLine(JSON.stringify({ type: 'welcome', v: 1, gameId: GAME, hostName: 'Ana' }))).toEqual({
      type: 'welcome',
      v: 1,
      gameId: GAME,
      hostName: 'Ana',
    });
    expect(
      parseHostLine(JSON.stringify({ type: 'welcome', v: 2, gameId: GAME, hostName: 'Ana' })),
    ).toBeNull();
    expect(
      parseHostLine(JSON.stringify({ type: 'welcome', v: 1, gameId: '../x', hostName: 'Ana' })),
    ).toBeNull();
    expect(parseHostLine('{')).toBeNull();
    expect(parseHostLine('null')).toBeNull();
    expect(parseHostLine('{"type":"pong"}')).toEqual({ type: 'pong' });
  });

  it('endereço digitado: IPv4 com porta opcional, nada de nomes', () => {
    expect(parseRoomAddress(' 192.168.0.12 ')).toEqual({ host: '192.168.0.12', port: 5811 });
    expect(parseRoomAddress('10.0.0.5:40123')).toEqual({ host: '10.0.0.5', port: 40123 });
    expect(parseRoomAddress('192.168.0.256')).toBeNull();
    expect(parseRoomAddress('10.0.0.5:80')).toBeNull();
    expect(parseRoomAddress('sala.example.com')).toBeNull();
  });

  it('o id do aparelho é aleatório, válido e estável', () => {
    const id = deviceId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(deviceId()).toBe(id);
  });
});

describe('conexão de partidas', () => {
  it('fechamento final não reconecta; mensagens locais chegam aos ouvintes', () => {
    vi.useFakeTimers();
    let opened = 0;
    const transports: { onclose: ((e: CloseEvent) => void) | null }[] = [];
    const socket = new Socket(() => {
      opened++;
      const t = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onclose: null as ((e: CloseEvent) => void) | null,
        send() {},
        close() {},
      };
      transports.push(t);
      return t;
    });
    const seen: ServerMessage[] = [];
    socket.on((m) => seen.push(m));
    socket.connect();
    transports[0]!.onclose?.(new CloseEvent('close', { code: 1006 }));
    vi.advanceTimersByTime(20_000);
    expect(opened).toBe(2);
    transports[1]!.onclose?.(new CloseEvent('close', { code: FINAL_CLOSE }));
    vi.advanceTimersByTime(60_000);
    expect(opened).toBe(2);
    socket.inject({ type: 'pong' });
    expect(seen).toEqual([{ type: 'pong' }]);
    vi.useRealTimers();
  });
});

describe('visita a uma sala', () => {
  it('entra com o código, recebe a partida pela apresentação e envia lances pela conexão', async () => {
    const joined = joinRoom({ host: '192.168.0.10', port: 5811, code: 'ABC234', name: 'Bia' });
    await flush();
    expect(native.joins[0]).toMatchObject({ host: '192.168.0.10', port: 5811, code: 'ABC234', name: 'Bia' });
    expect(native.joins[0]!['device']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    hostSays({ type: 'welcome', v: 1, gameId: GAME, hostName: 'Ana' });
    const session = await joined;
    expect(session.gameId).toBe(GAME);
    expect(session.hostName).toBe('Ana');

    session.socket.subscribe(GAME);
    await flush();
    expect(native.sent.map((d) => JSON.parse(d))).toContainEqual({ type: 'subscribe', gameId: GAME });
  });

  it('código errado: não entra, não tenta de novo e explica o motivo', async () => {
    native.joinResult = { code: 'code' };
    await expect(joinRoom({ host: '192.168.0.10', port: 5811, code: 'ABC234', name: 'Bia' })).rejects.toBe(
      'code',
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(native.joins).toHaveLength(1);
  });

  it('evento de uma conexão antiga não derruba a nova', async () => {
    const joined = joinRoom({ host: '192.168.0.10', port: 5811, code: 'ABC234', name: 'Bia' });
    await flush();
    hostSays({ type: 'welcome', v: 1, gameId: GAME, hostName: 'Ana' });
    const session = await joined;
    const states: string[] = [];
    session.socket.onState((s) => states.push(s));
    native.emit('hostClosed', { conn: lastConn() - 1 });
    expect(states).toEqual([]);
    expect(session.socket.state).toBe('open');
  });

  it('no fim, ignora os prêmios do anfitrião e guarda a partida aqui, com os seus prêmios', async () => {
    const joined = joinRoom({ host: '192.168.0.10', port: 5811, code: 'ABC234', name: 'Bia' });
    await flush();
    hostSays({ type: 'welcome', v: 1, gameId: GAME, hostName: 'Ana' });
    const session = await joined;
    const seen: ServerMessage[] = [];
    session.socket.on((m) => seen.push(m));

    hostSays({ type: 'state', game: finishedGame() });
    hostSays({ type: 'rewards', gameId: GAME, rewards: { xpGained: 999 } });
    await new Promise((r) => setTimeout(r, 900));
    await flush();

    expect(native.imports).toEqual([toImport(finishedGame(), 'black')]);
    expect(native.imports[0]).toMatchObject({
      you: 'black',
      moves: ['22-18'],
      names: { white: 'Ana', black: 'Bia' },
    });
    const rewards = seen.filter((m) => m.type === 'rewards');
    expect(rewards).toHaveLength(1);
    expect(rewards[0]).toMatchObject({ rewards: { xpGained: 42 } });
  });

  it('sala cheia encerra a visita sem reconectar', async () => {
    const joined = joinRoom({ host: '192.168.0.10', port: 5811, code: 'ABC234', name: 'Bia' });
    await flush();
    hostSays({ type: 'welcome', v: 1, gameId: GAME, hostName: 'Ana' });
    const session = await joined;
    session.socket.subscribe(GAME);
    hostSays({ type: 'error', code: 'room-full', message: 'A sala já está cheia' });
    expect(session.endedWith).toBe('A sala já está cheia');
    await new Promise((r) => setTimeout(r, 50));
    expect(native.joins).toHaveLength(1);
    expect(session.socket.state).toBe('closed');
  });
});
