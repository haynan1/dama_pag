import { chooseMove, Game, moveKey, moveNotation, reviewMove, Searcher } from '@dama/engine';
import type { DuelStanding, GameSummaryView, GameView, ReviewView, ServerMessage } from '@dama/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiRunner } from '../src/ai/runner.ts';
import type { AiMoveResult, AiTask } from '../src/ai/tasks.ts';
import { Database } from '../src/db/database.ts';
import { createEmbeddedServer, type EmbeddedServer } from '../src/embedded.ts';
import { DUEL_PACE, DuelDriver, type DuelHost, duelVariety, trustDeeperSearch } from '../src/games/duel.ts';
import { startServer, TestClient } from './harness.ts';

/** Duelos entre IAs: o condutor (ritmo, pausa, plateia) e o registro separado das suas partidas. */

const silent = { info() {}, warn() {}, error() {} };

/** Joga de verdade, mas raso: uma partida inteira em instantes. */
class QuickAi implements AiRunner {
  readonly tasks: AiTask[] = [];
  private readonly searcher = new Searcher(14);
  async run<T extends AiTask>(task: T) {
    this.tasks.push(task);
    await new Promise((r) => setTimeout(r, 0));
    if (task.kind !== 'ai-move' && task.kind !== 'review') throw new Error(`não esperado: ${task.kind}`);
    const pos = Game.replay(task.variant, task.startFen, task.moves).position;
    if (task.kind === 'review') return reviewMove(this.searcher, pos, task.playedKey, { depth: 2 }) as never;
    const d = chooseMove(this.searcher, pos, 1)!;
    return {
      key: moveKey(d.move),
      notation: moveNotation(pos.geo, d.move),
      pdn: '',
      score: d.score,
      depth: d.depth,
      nodes: d.nodes,
      timeMs: d.timeMs,
    } as never;
  }
  stats() {
    return { workers: 1, busy: 0, queued: 0 };
  }
  async close() {}
}

describe('condutor do duelo', () => {
  const decision = { key: '1-2', score: 0, depth: 4 } as AiMoveResult;
  let watched: boolean;
  let played: number;
  let thoughts: number;
  let failing: boolean;
  let broken: boolean;
  let driver: DuelDriver;

  beforeEach(() => {
    vi.useFakeTimers();
    watched = true;
    played = 0;
    thoughts = 0;
    failing = false;
    broken = false;
    const host: DuelHost = {
      live: () => watched,
      think: () => {
        thoughts++;
        return failing ? Promise.reject(new Error('sem IA')) : Promise.resolve(decision);
      },
      play: () => {
        if (broken) throw new Error('disco cheio');
        played++;
        driver.pump();
      },
      changed: () => {},
      failed: () => {},
    };
    driver = new DuelDriver(host);
  });
  afterEach(() => {
    driver.stop();
    vi.useRealTimers();
  });

  it('respeita o ritmo e acelera na hora quando ele muda', async () => {
    driver.watch();
    await vi.advanceTimersByTimeAsync(DUEL_PACE.normal - 50);
    expect(played).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(played).toBe(1);
    driver.setSpeed('fast');
    await vi.advanceTimersByTimeAsync(DUEL_PACE.fast);
    expect(played).toBe(2);
  });

  it('sem plateia não pensa nem joga, e continua quando alguém volta', async () => {
    watched = false;
    driver.pump();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([thoughts, played]).toEqual([0, 0]);
    watched = true;
    driver.watch();
    await vi.advanceTimersByTimeAsync(DUEL_PACE.normal + 10);
    expect(played).toBe(1);
    watched = false;
    driver.pump();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(played).toBe(1);
  });

  it('pausado não anda; "próximo" joga exatamente um lance', async () => {
    driver.watch();
    driver.setPaused(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(played).toBe(0);
    driver.step();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(played).toBe(1);
    expect(driver.busy).toBe(false);
    // Tocar de novo enquanto a IA ainda pensa não acumula lances.
    driver.step();
    driver.step();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(played).toBe(2);
  });

  it('espera o comentário do lance antes do próximo', async () => {
    let done = () => {};
    driver.watch();
    driver.comment(new Promise<void>((r) => (done = r)));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(played).toBe(0);
    done();
    await vi.advanceTimersByTimeAsync(DUEL_PACE.normal * 0.6 + 10);
    expect(played).toBe(1);
  });

  it('IA que falha repetidamente deixa o duelo pausado, e retomar tenta de novo', async () => {
    failing = true;
    driver.watch();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(thoughts).toBe(3);
    expect(driver.paused).toBe(true);
    failing = false;
    driver.setPaused(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(played).toBe(1);
  });

  it('falha ao gravar o lance pausa o duelo em vez de derrubar o servidor', async () => {
    broken = true;
    driver.watch();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([driver.paused, played, thoughts]).toEqual([true, 0, 1]);
    broken = false;
    driver.setPaused(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(played).toBe(1);
  });

  it('só a abertura é sorteada', () => {
    expect(duelVariety(0)).toBeGreaterThan(0);
    expect(duelVariety(40)).toBe(0);
  });
});

describe('comentário de quem viu mais longe', () => {
  const review: ReviewView = {
    ply: 21,
    side: 'black',
    notation: 'd6-c5',
    classification: 'mistake',
    accuracy: 40,
    evalWhite: 120,
    bestNotation: 'f6-g5',
    bestPv: ['f6-g5'],
    headline: 'Entrega material',
    details: ['Melhor era f6-g5.'],
  };
  const own = { level: 10, variety: 0, score: 15, depth: 20 };

  it('não acusa erro num lance escolhido com busca mais funda', () => {
    expect(trustDeeperSearch(review, own, 12, ['d6-c5', 'a1-b2'])).toMatchObject({
      classification: 'best',
      accuracy: 100,
      evalWhite: -15,
      bestNotation: 'd6-c5',
      headline: null,
    });
  });

  it('mantém o julgamento de busca igual, de abertura sorteada e de nível que erra de propósito', () => {
    expect(trustDeeperSearch(review, { ...own, depth: 12 }, 12, [])).toBe(review);
    expect(trustDeeperSearch(review, { ...own, variety: 30 }, 12, [])).toBe(review);
    expect(trustDeeperSearch(review, { ...own, level: 3 }, 12, [])).toBe(review);
  });
});

describe('duelo pelo servidor', () => {
  let db: Database;
  let ai: QuickAi;
  let server: EmbeddedServer;
  const call = (method: string, url: string, body?: unknown) => server.handle({ method, url, body });
  const open = async (levels = { white: 9, black: 3 }) => {
    const res = await call('POST', '/api/games', { mode: 'duel', variant: 'brazilian', levels });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  };
  const watch = (id: string, connect = server.connect.bind(server)) => {
    const seen: ServerMessage[] = [];
    const conn = connect((m) => seen.push(structuredClone(m)));
    conn.receive({ type: 'subscribe', gameId: id });
    const last = () => {
      const state = [...seen].reverse().find((m) => m.type === 'state');
      return (state as { game: GameView }).game;
    };
    return { ...conn, seen, last, send: (m: object) => conn.receive({ gameId: id, ...m }) };
  };
  const duels = async () =>
    (await call('GET', '/api/duels')).body as { duels: GameSummaryView[]; standings: DuelStanding[] };

  beforeEach(async () => {
    db = new Database(':memory:');
    ai = new QuickAi();
    server = createEmbeddedServer({ db, ai, log: silent, duelPace: { slow: 0, normal: 0, fast: 0 } });
    expect((await call('POST', '/api/profiles', { name: 'Ana' })).status).toBe(201);
  });
  afterEach(() => server.shutdown());

  it('joga sozinho até o fim, comenta todos os lances e fica fora de tudo que é seu', async () => {
    const before = (await call('GET', '/api/me')).body;
    const progress = (await call('GET', '/api/me/progress')).body;
    const id = await open();
    // Ninguém assistindo: nada acontece.
    await new Promise((r) => setTimeout(r, 30));
    expect(ai.tasks).toHaveLength(0);

    const tv = watch(id);
    expect(tv.last()).toMatchObject({
      mode: 'duel',
      you: null,
      canUndo: false,
      mentorAllowed: false,
      clock: null,
      duel: { speed: 'normal', canControl: true },
      players: {
        white: { kind: 'ai', name: 'Grande Mestre', level: 9 },
        black: { kind: 'ai', name: 'Casual', level: 3 },
      },
    });
    await vi.waitFor(() => expect(tv.last().status).toBe('finished'), { timeout: 30_000 });
    // As revisões finais chegam depois do último lance.
    await vi.waitFor(async () => expect((await duels()).duels[0]?.duel?.white.accuracy).not.toBeNull());
    const game = tv.last();
    expect(game.reviews).toHaveLength(game.moves.length);
    expect(game.reviews.every((r) => r.classification !== null)).toBe(true);

    // Cada lado jogou no seu nível.
    const levels = ai.tasks.flatMap((t) => (t.kind === 'ai-move' ? [t.level] : []));
    expect(levels.slice(0, 4)).toEqual([9, 3, 9, 3]);

    // Registro à parte: nem histórico, nem "continuar", nem estatística, XP, conquista ou estudo.
    expect((await call('GET', '/api/games')).body).toEqual({ games: [] });
    expect((await call('GET', '/api/me')).body).toEqual(before);
    expect((await call('GET', '/api/me/progress')).body).toEqual(progress);
    expect(tv.seen.some((m) => m.type === 'rewards')).toBe(false);

    const record = await duels();
    expect(record.duels).toHaveLength(1);
    expect(record.duels[0]).toMatchObject({
      id,
      you: null,
      outcome: null,
      winner: game.result!.winner,
      opponent: 'Grande Mestre × Casual',
      duel: { white: { level: 9 }, black: { level: 3 } },
    });
    expect(record.standings.map((s) => s.level).sort()).toEqual([3, 9]);
    for (const s of record.standings) expect(s.wins + s.draws + s.losses).toBe(1);

    // A revisão completa e o PDN continuam disponíveis.
    const detail = (await call('GET', `/api/games/${id}`)).body as { reviews: unknown[] };
    expect(detail.reviews).toHaveLength(game.moves.length);
    expect(String((await call('GET', `/api/games/${id}/pdn`)).body)).toContain('IA contra IA');
    tv.close();
  }, 40_000);

  it('ninguém joga no lugar da IA', async () => {
    const id = await open();
    const owner = watch(id);
    owner.send({ type: 'pause', paused: true });
    expect(owner.last().paused).toBe(true);
    const errors = () => owner.seen.flatMap((m) => (m.type === 'error' ? [m.code] : []));
    owner.send({ type: 'move', ply: owner.last().moves.length, key: '22-18' });
    for (const type of ['undo', 'resign', 'hint', 'lookahead']) owner.send({ type });
    owner.send({ type: 'draw', action: 'offer' });
    owner.send({ type: 'mentor', enabled: true });
    await vi.waitFor(() => expect(errors()).toHaveLength(7));
    expect(new Set(errors())).toEqual(new Set(['forbidden']));
    owner.close();
  });

  it('avança um lance por vez com o duelo pausado', async () => {
    const id = await open();
    const tv = watch(id);
    tv.send({ type: 'pause', paused: true });
    const at = tv.last().moves.length;
    tv.send({ type: 'step' });
    await vi.waitFor(() => expect(tv.last().moves).toHaveLength(at + 1));
    await new Promise((r) => setTimeout(r, 50));
    expect(tv.last()).toMatchObject({ paused: true, aiThinking: false });
    expect(tv.last().moves).toHaveLength(at + 1);
    tv.send({ type: 'speed', speed: 'fast' });
    expect(tv.last().duel?.speed).toBe('fast');
    tv.close();
  });

  it('apagar no meio encerra o duelo sem deixar rastro', async () => {
    const id = await open();
    const tv = watch(id);
    await vi.waitFor(() => expect(tv.last().moves.length).toBeGreaterThan(2));
    expect((await call('DELETE', `/api/duels/${id}`)).status).toBe(204);
    const count = ai.tasks.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(ai.tasks.length).toBe(count);
    expect(await duels()).toEqual({ duels: [], standings: [] });
    expect(db.get('SELECT 1 FROM move_reviews LIMIT 1')).toBeUndefined();
    tv.close();
  });

  it('recusa níveis fora da escala', async () => {
    for (const levels of [{ white: 0, black: 5 }, { white: 5, black: 11 }, { white: 5 }]) {
      const res = await call('POST', '/api/games', { mode: 'duel', variant: 'brazilian', levels });
      expect(res.status).toBe(400);
    }
  });
});

describe('duelo na rede', () => {
  it('outro perfil só assiste: não controla, não apaga e não vê no próprio registro', async () => {
    const server = await startServer();
    try {
      const ana = new TestClient(server);
      const bia = new TestClient(server);
      await ana.signUp('Ana');
      await bia.signUp('Bia');
      const levels = { white: 2, black: 1 };
      const res = await ana.request('POST', '/api/games', { mode: 'duel', variant: 'brazilian', levels });
      const { id } = res.json() as { id: string };

      const ws = await bia.connect();
      ws.send({ type: 'subscribe', gameId: id });
      const game = await ws.waitState((g) => g.id === id);
      expect(game).toMatchObject({ you: null, duel: { canControl: false } });
      for (const msg of [
        { type: 'pause', paused: true },
        { type: 'step' },
        { type: 'speed', speed: 'fast' },
      ]) {
        ws.messages.length = 0;
        ws.send({ gameId: id, ...msg });
        await ws.wait((m) => m.type === 'error' && m.code === 'forbidden');
      }
      expect((await bia.request('DELETE', `/api/duels/${id}`)).status).toBe(404);
      expect((await bia.request('GET', '/api/duels')).json()).toEqual({ duels: [], standings: [] });
      expect((await new TestClient(server).request('GET', '/api/duels')).status).toBe(401);
      ws.close();
      expect((await ana.request('DELETE', `/api/duels/${id}`)).status).toBe(204);
    } finally {
      await server.close();
    }
  });
});
