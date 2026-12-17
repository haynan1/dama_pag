import { Game, moveKey, Position } from '@dama/engine';
import type { GameSummaryView, GameView, ServerMessage } from '@dama/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiPool } from '../src/ai/pool.ts';
import { Database } from '../src/db/database.ts';
import { createEmbeddedServer, type EmbeddedServer } from '../src/embedded.ts';

/**
 * Duas pessoas sem computador: revezando o mesmo aparelho (modo `local`) e cada uma no seu celular,
 * numa sala hospedada no servidor embutido de um deles (`connectRemote`). Mais a importação da
 * partida para o histórico de quem foi convidado.
 */

const silent = { info() {}, warn() {}, error() {} };
let db: Database;
let server: EmbeddedServer;

beforeAll(async () => {
  db = new Database(':memory:');
  server = createEmbeddedServer({ db, ai: new AiPool(1), log: silent });
  expect((await call('POST', '/api/profiles', { name: 'Ana' })).status).toBe(201);
});
afterAll(async () => {
  await server.shutdown();
});

const call = (method: string, url: string, body?: unknown) => server.handle({ method, url, body });
const legal = (g: GameView) => moveKey(Position.fromFen(g.variant, g.fen).legalMoves()[0]!);
const me = async () =>
  (await call('GET', '/api/me')).body as {
    profile: { xp: number; rating: number; stats: { games: number } };
  };
const history = async () =>
  ((await call('GET', '/api/games?limit=50')).body as { games: GameSummaryView[] }).games;

interface Probe {
  send(m: unknown): void;
  state(test: (g: GameView) => boolean): Promise<GameView>;
  wait(test: (m: ServerMessage) => boolean): Promise<ServerMessage>;
  close(): void;
}

/** Uma conexão de partida (local ou remota) com espera pelo que chega. */
function probe(
  open: (send: (m: ServerMessage) => void) => { receive(d: unknown): void; close(): void },
): Probe {
  const seen: ServerMessage[] = [];
  const waiters: { test: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  const conn = open((m) => {
    const msg = structuredClone(m);
    seen.push(msg);
    for (const w of waiters.splice(0)) {
      if (w.test(msg)) w.resolve(msg);
      else waiters.push(w);
    }
  });
  const wait = (test: (m: ServerMessage) => boolean): Promise<ServerMessage> => {
    const found = [...seen].reverse().find(test);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('tempo esgotado')), 15_000);
      waiters.push({
        test,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  };
  return {
    send: (m) => conn.receive(m),
    wait,
    state: (test) =>
      wait((m) => m.type === 'state' && test(m.game)).then((m) => (m as { game: GameView }).game),
    close: () => conn.close(),
  };
}

const guest = (gameId: string, device: string, name = 'Bia') =>
  probe((send) => server.connectRemote({ gameId, device, name }, send));

function denied(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'sem-código';
  }
  return 'aceito';
}

describe('duas pessoas no mesmo aparelho', () => {
  it('cada um joga na sua vez, volta lance, desiste pelo lado escolhido e não mexe no perfil', async () => {
    const before = await me();
    const created = await call('POST', '/api/games', {
      mode: 'local',
      variant: 'brazilian',
      timeControl: { initialSec: 300, incrementSec: 3 },
      names: { white: 'Ana', black: 'Bia' },
    });
    expect(created.status).toBe(201);
    const { id } = created.body as { id: string };

    const ws = probe((send) => server.connect(send));
    ws.send({ type: 'subscribe', gameId: id });
    let game = await ws.state((g) => g.id === id);
    expect(game).toMatchObject({
      mode: 'local',
      status: 'active',
      you: null,
      mentor: false,
      mentorAllowed: false,
      canUndo: false,
      players: { white: { name: 'Ana', kind: 'human' }, black: { name: 'Bia', kind: 'human' } },
    });
    expect(game.clock?.running).toBe('white');

    // Brancas e pretas pelo mesmo aparelho, sem IA respondendo.
    ws.send({ type: 'move', gameId: id, ply: 0, key: legal(game) });
    game = await ws.state((g) => g.moves.length === 1);
    expect(game).toMatchObject({ turn: 'black', canUndo: true, aiThinking: false });
    expect(game.clock?.running).toBe('black');
    ws.send({ type: 'move', gameId: id, ply: 1, key: legal(game) });
    game = await ws.state((g) => g.moves.length === 2);

    // Voltar é um lance só: os dois estão ali para combinar.
    ws.send({ type: 'undo', gameId: id });
    game = await ws.state((g) => g.moves.length === 1);
    expect(game.turn).toBe('black');

    // Mentor e pausa continuam exclusivos do jogo contra a IA.
    ws.send({ type: 'hint', gameId: id });
    await ws.wait((m) => m.type === 'error' && m.code === 'forbidden');

    // A sala de outro aparelho não alcança uma partida local.
    expect(denied(() => guest(id, 'aparelho-de-fora-0001'))).toBe('not-found');

    // Vez das pretas, mas quem desiste são as brancas: o aparelho diz o lado.
    ws.send({ type: 'resign', gameId: id, side: 'white' });
    game = await ws.state((g) => g.status === 'finished');
    expect(game.result).toEqual({ winner: 'black', reason: 'resign' });
    ws.close();

    const after = await me();
    expect(after.profile).toMatchObject({ xp: before.profile.xp, rating: before.profile.rating });
    expect(after.profile.stats.games).toBe(before.profile.stats.games);
    const listed = (await history()).find((g) => g.id === id);
    expect(listed).toMatchObject({ mode: 'local', you: null, outcome: null, opponent: 'Ana × Bia' });
    const pdn = await call('GET', `/api/games/${id}/pdn`);
    expect(pdn.body).toContain('[Event "Partida no mesmo aparelho"]');
  });

  it('empate é combinado na hora; nomes inválidos são recusados', async () => {
    const created = await call('POST', '/api/games', {
      mode: 'local',
      variant: 'international',
      timeControl: null,
      names: { white: 'Ana', black: 'Bia' },
    });
    const { id } = created.body as { id: string };
    const ws = probe((send) => server.connect(send));
    ws.send({ type: 'subscribe', gameId: id });
    await ws.state((g) => g.id === id);
    ws.send({ type: 'draw', gameId: id, action: 'offer' });
    const game = await ws.state((g) => g.status === 'finished');
    expect(game.result).toEqual({ winner: null, reason: 'agreement' });
    ws.close();

    const bad = await call('POST', '/api/games', {
      mode: 'local',
      variant: 'brazilian',
      timeControl: null,
      names: { white: '<script>', black: 'B' },
    });
    expect(bad.status).toBe(400);
  });
});

describe('sala hospedada num celular', () => {
  it('convidado entra pela Wi-Fi, joga só a própria vez, cai, volta e a sala não aceita terceiros', async () => {
    const created = await call('POST', '/api/games', {
      mode: 'lan',
      variant: 'brazilian',
      color: 'white',
      timeControl: null,
    });
    const { id, roomCode } = created.body as { id: string; roomCode: string };
    const host = probe((send) => server.connect(send));
    host.send({ type: 'subscribe', gameId: id });
    await host.state((g) => g.status === 'waiting' && g.roomCode === roomCode);

    // O anfitrião recupera o código para abrir a porta na Wi-Fi.
    expect((await call('GET', `/api/hosting/${id}`)).body).toEqual({
      gameId: id,
      code: roomCode,
      hostName: 'Ana',
    });

    expect(denied(() => guest(id, 'curto'))).toBe('forbidden');
    const bia = guest(id, 'aparelho-da-bia-0001', 'Bia');
    bia.send({ type: 'subscribe', gameId: id });
    let seen = await bia.state((g) => g.status === 'active');
    expect(seen).toMatchObject({
      you: 'black',
      roomCode: null,
      players: { black: { name: 'Bia', connected: true } },
    });
    let hostView = await host.state((g) => g.status === 'active');
    expect(hostView.you).toBe('white');

    // A conexão do visitante só alcança a partida dele.
    bia.send({ type: 'subscribe', gameId: 'AAAAAAAAAAAAAAAA' });
    await bia.wait((m) => m.type === 'error' && m.code === 'forbidden');

    // Não é a vez dela: o servidor do anfitrião recusa.
    bia.send({ type: 'move', gameId: id, ply: 0, key: legal(seen) });
    await bia.wait((m) => m.type === 'error' && m.code === 'not-your-turn');
    host.send({ type: 'move', gameId: id, ply: 0, key: legal(hostView) });
    seen = await bia.state((g) => g.moves.length === 1);
    bia.send({ type: 'move', gameId: id, ply: 1, key: legal(seen) });
    hostView = await host.state((g) => g.moves.length === 2);

    // Caiu da Wi-Fi: volta para o mesmo lugar, mesmo com a sala já começada.
    bia.close();
    await host.state((g) => !g.players.black.connected);
    expect((await call('GET', `/api/hosting/${id}`)).status).toBe(200);
    const again = guest(id, 'aparelho-da-bia-0001', 'Bia');
    again.send({ type: 'subscribe', gameId: id });
    seen = await again.state((g) => g.moves.length === 2);
    expect(seen.you).toBe('black');

    // Terceiro aparelho com o código certo: sala cheia.
    expect(denied(() => guest(id, 'aparelho-do-caio-0001', 'Caio'))).toBe('room-full');

    again.send({ type: 'resign', gameId: id });
    hostView = await host.state((g) => g.status === 'finished');
    expect(hostView.result).toEqual({ winner: 'white', reason: 'resign' });
    expect((await call('GET', `/api/hosting/${id}`)).status).toBe(404);
    expect(denied(() => guest(id, 'aparelho-da-bia-0001'))).toBe('not-found');
    host.close();
    again.close();
  });
});

describe('partida jogada no celular de outra pessoa', () => {
  const variant = 'brazilian' as const;
  const startFen = Position.initial(variant).fen();
  const game = Game.create(variant);
  for (let i = 0; i < 6; i++) game.play(moveKey(game.position.legalMoves()[0]!));
  const moves = game.moves.map((m) => m.key);
  const base = {
    variant,
    startFen,
    moves,
    you: 'black',
    names: { white: 'Ana', black: 'Bia' },
    result: { winner: 'black', reason: 'resign' },
    timeControl: null,
    reviews: [
      {
        ply: 1,
        side: 'black',
        notation: game.moves[1]!.notation,
        classification: 'best',
        accuracy: 100,
        evalWhite: -10,
        bestNotation: null,
        bestPv: [],
        headline: 'Lance sólido',
        details: [],
      },
    ],
  };

  it('entra no histórico de quem foi convidado, sem mexer no rating, e só uma vez', async () => {
    const before = await me();
    const imported = await call('POST', '/api/games/import', { ...base, id: 'remota-000000001' });
    expect(imported.status).toBe(201);
    const after = await me();
    expect(after.profile.rating).toBe(before.profile.rating);
    expect(after.profile.stats.games).toBe(before.profile.stats.games + 1);
    expect((await history()).find((g) => g.id === 'remota-000000001')).toMatchObject({
      mode: 'lan',
      you: 'black',
      outcome: 'win',
      opponent: 'Ana',
      plies: 6,
    });
    const detail = await call('GET', '/api/games/remota-000000001');
    expect((detail.body as { reviews: unknown[] }).reviews).toHaveLength(1);

    const repeated = await call('POST', '/api/games/import', { ...base, id: 'remota-000000001' });
    expect(repeated.status).toBe(200);
    expect((await me()).profile.stats.games).toBe(after.profile.stats.games);
  });

  it('recusa lance ilegal, resultado incoerente e revisão de lance que não existe', async () => {
    const illegal = await call('POST', '/api/games/import', {
      ...base,
      id: 'remota-000000002',
      moves: [...moves.slice(0, 2), '1-32'],
    });
    expect(illegal.status).toBe(400);
    const incoherent = await call('POST', '/api/games/import', {
      ...base,
      id: 'remota-000000003',
      result: { winner: 'white', reason: 'agreement' },
    });
    expect(incoherent.status).toBe(400);
    const noMoves = await call('POST', '/api/games/import', {
      ...base,
      id: 'remota-000000004',
      result: { winner: 'black', reason: 'no-moves' },
    });
    expect(noMoves.status).toBe(400);
    const ghostReview = await call('POST', '/api/games/import', {
      ...base,
      id: 'remota-000000005',
      reviews: [{ ...base.reviews[0], ply: 40 }],
    });
    expect(ghostReview.status).toBe(400);
  });
});
