import type { EndReason, VariantId } from '@dama/engine';
import type { DuelStanding, GameMode, GameStatus, GameSummaryView, ReviewView, Side } from '@dama/protocol';
import { nowIso } from './ids.ts';
import type { SqlDatabase } from './sql.ts';

export interface TimeControl {
  readonly initialSec: number;
  readonly incrementSec: number;
}

export interface ClockState {
  whiteMs: number;
  blackMs: number;
}

/** IA contra IA: quem criou o duelo e o nível de cada lado. */
export interface Duel {
  readonly ownerId: string;
  readonly white: number;
  readonly black: number;
}

export interface GameRecord {
  id: string;
  variant: VariantId;
  mode: GameMode;
  status: GameStatus;
  roomCode: string | null;
  whiteId: string | null;
  blackId: string | null;
  whiteName: string;
  blackName: string;
  aiLevel: number | null;
  aiSide: Side | null;
  /** Preenchido só no modo `duel`; nele `whiteId` e `blackId` são nulos. */
  duel: Duel | null;
  startFen: string;
  moves: string[];
  timeControl: TimeControl | null;
  clock: ClockState | null;
  mentor: boolean;
  assisted: boolean;
  hints: number;
  takebacks: number;
  winner: Side | null;
  endReason: EndReason | null;
  whiteAccuracy: number | null;
  blackAccuracy: number | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

interface GameRow {
  id: string;
  variant: VariantId;
  /** Coluna com CHECK (ai, lan): a partida no mesmo aparelho é `lan` + `local = 1` (migração 2). */
  mode: 'ai' | 'lan';
  local: number;
  status: GameStatus;
  room_code: string | null;
  white_id: string | null;
  black_id: string | null;
  white_name: string;
  black_name: string;
  ai_level: number | null;
  ai_side: Side | null;
  duel_owner_id: string | null;
  duel_white_level: number | null;
  duel_black_level: number | null;
  start_fen: string;
  moves: string;
  time_control: string | null;
  clock: string | null;
  mentor: number;
  assisted: number;
  hints: number;
  takebacks: number;
  winner: Side | null;
  end_reason: EndReason | null;
  white_accuracy: number | null;
  black_accuracy: number | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

function duelOf(r: GameRow): Duel | null {
  if (r.duel_owner_id === null || r.duel_white_level === null || r.duel_black_level === null) return null;
  return { ownerId: r.duel_owner_id, white: r.duel_white_level, black: r.duel_black_level };
}

function fromRow(r: GameRow): GameRecord {
  const duel = duelOf(r);
  return {
    id: r.id,
    variant: r.variant,
    mode: duel ? 'duel' : r.local === 1 ? 'local' : r.mode,
    status: r.status,
    roomCode: r.room_code,
    whiteId: r.white_id,
    blackId: r.black_id,
    whiteName: r.white_name,
    blackName: r.black_name,
    aiLevel: r.ai_level,
    aiSide: r.ai_side,
    duel,
    startFen: r.start_fen,
    moves: JSON.parse(r.moves) as string[],
    timeControl: r.time_control ? (JSON.parse(r.time_control) as TimeControl) : null,
    clock: r.clock ? (JSON.parse(r.clock) as ClockState) : null,
    mentor: r.mentor === 1,
    assisted: r.assisted === 1,
    hints: r.hints,
    takebacks: r.takebacks,
    winner: r.winner,
    endReason: r.end_reason,
    whiteAccuracy: r.white_accuracy,
    blackAccuracy: r.black_accuracy,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    finishedAt: r.finished_at,
  };
}

function toParams(g: GameRecord): Record<string, string | number | null> {
  return {
    id: g.id,
    variant: g.variant,
    mode: g.mode === 'local' ? 'lan' : g.mode === 'duel' ? 'ai' : g.mode,
    local: g.mode === 'local' ? 1 : 0,
    status: g.status,
    room_code: g.roomCode,
    white_id: g.whiteId,
    black_id: g.blackId,
    white_name: g.whiteName,
    black_name: g.blackName,
    ai_level: g.aiLevel,
    ai_side: g.aiSide,
    duel_owner_id: g.duel?.ownerId ?? null,
    duel_white_level: g.duel?.white ?? null,
    duel_black_level: g.duel?.black ?? null,
    start_fen: g.startFen,
    moves: JSON.stringify(g.moves),
    time_control: g.timeControl ? JSON.stringify(g.timeControl) : null,
    clock: g.clock ? JSON.stringify(g.clock) : null,
    mentor: g.mentor ? 1 : 0,
    assisted: g.assisted ? 1 : 0,
    hints: g.hints,
    takebacks: g.takebacks,
    winner: g.winner,
    end_reason: g.endReason,
    white_accuracy: g.whiteAccuracy,
    black_accuracy: g.blackAccuracy,
    created_at: g.createdAt,
    updated_at: g.updatedAt,
    finished_at: g.finishedAt,
  };
}

const FIELDS = [
  'id',
  'variant',
  'mode',
  'local',
  'status',
  'room_code',
  'white_id',
  'black_id',
  'white_name',
  'black_name',
  'ai_level',
  'ai_side',
  'duel_owner_id',
  'duel_white_level',
  'duel_black_level',
  'start_fen',
  'moves',
  'time_control',
  'clock',
  'mentor',
  'assisted',
  'hints',
  'takebacks',
  'winner',
  'end_reason',
  'white_accuracy',
  'black_accuracy',
  'created_at',
  'updated_at',
  'finished_at',
] as const;

interface ReviewRow {
  ply: number;
  side: Side;
  notation: string;
  classification: ReviewView['classification'];
  accuracy: number | null;
  eval_white: number;
  best_notation: string | null;
  best_pv: string;
  headline: string | null;
  details: string;
}

export class GameRepo {
  private readonly db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.db = db;
  }

  insert(g: GameRecord): void {
    const cols = FIELDS.join(', ');
    const vals = FIELDS.map((f) => `:${f}`).join(', ');
    this.db.run(`INSERT INTO games (${cols}) VALUES (${vals})`, toParams(g));
  }

  save(g: GameRecord): void {
    g.updatedAt = nowIso();
    const sets = FIELDS.filter((f) => f !== 'id' && f !== 'created_at')
      .map((f) => `${f} = :${f}`)
      .join(', ');
    const params = toParams(g);
    delete params['created_at'];
    this.db.run(`UPDATE games SET ${sets} WHERE id = :id`, params);
  }

  byId(id: string): GameRecord | undefined {
    const row = this.db.get<GameRow>('SELECT * FROM games WHERE id = :id', { id });
    return row ? fromRow(row) : undefined;
  }

  exists(id: string): boolean {
    return this.db.get<{ one: number }>('SELECT 1 AS one FROM games WHERE id = :id', { id }) !== undefined;
  }

  /** Código em uso por qualquer partida que ainda não terminou (coluna UNIQUE). */
  roomCodeTaken(code: string): boolean {
    return (
      this.db.get<{ one: number }>('SELECT 1 AS one FROM games WHERE room_code = :code', { code }) !==
      undefined
    );
  }

  byRoomCode(code: string): GameRecord | undefined {
    const row = this.db.get<GameRow>(`SELECT * FROM games WHERE room_code = :code AND status = 'waiting'`, {
      code,
    });
    return row ? fromRow(row) : undefined;
  }

  listForProfile(profileId: string, limit: number, before?: string): GameSummaryView[] {
    const rows = this.db.all<GameRow>(
      `SELECT * FROM games
       WHERE (white_id = :pid OR black_id = :pid) AND status != 'waiting'
         AND (:before IS NULL OR created_at < :before)
       ORDER BY created_at DESC LIMIT :limit`,
      { pid: profileId, limit, before: before ?? null },
    );
    return rows.map((r) => summarize(fromRow(r), profileId));
  }

  activeForProfile(profileId: string): GameSummaryView[] {
    const rows = this.db.all<GameRow>(
      `SELECT * FROM games WHERE (white_id = :pid OR black_id = :pid) AND status IN ('active', 'waiting')
       ORDER BY updated_at DESC LIMIT 10`,
      { pid: profileId },
    );
    return rows.map((r) => summarize(fromRow(r), profileId));
  }

  /** Duelos entre IAs criados pelo perfil: o registro separado das partidas dele. */
  listDuels(ownerId: string, limit: number, before?: string): GameSummaryView[] {
    const rows = this.db.all<GameRow>(
      `SELECT * FROM games
       WHERE duel_owner_id = :ownerId AND (:before IS NULL OR created_at < :before)
       ORDER BY created_at DESC LIMIT :limit`,
      { ownerId, limit, before: before ?? null },
    );
    return rows.map((r) => summarize(fromRow(r), ownerId));
  }

  /** Aproveitamento de cada nível nos duelos terminados. Níveis iguais contam pelos dois lados. */
  duelStandings(ownerId: string): DuelStanding[] {
    return this.db.all<DuelStanding>(
      `SELECT level, COUNT(*) AS games, SUM(winner IS side) AS wins,
              SUM(winner IS NULL) AS draws, SUM(winner IS NOT NULL AND winner IS NOT side) AS losses
       FROM (
         SELECT duel_white_level AS level, 'white' AS side, winner FROM games
         WHERE duel_owner_id = :ownerId AND status = 'finished'
         UNION ALL
         SELECT duel_black_level AS level, 'black' AS side, winner FROM games
         WHERE duel_owner_id = :ownerId AND status = 'finished'
       )
       GROUP BY level
       ORDER BY (2.0 * SUM(winner IS side) + SUM(winner IS NULL)) / COUNT(*) DESC, games DESC, level DESC
       LIMIT 10`,
      { ownerId },
    );
  }

  /** Apaga um duelo do dono (as revisões vão junto, em cascata). `false` se não existe ou não é dele. */
  deleteDuel(id: string, ownerId: string): boolean {
    const res = this.db.run('DELETE FROM games WHERE id = :id AND duel_owner_id = :ownerId', { id, ownerId });
    return Number(res.changes) > 0;
  }

  upsertReview(gameId: string, r: ReviewView): void {
    this.db.run(
      `INSERT INTO move_reviews (game_id, ply, side, notation, classification, accuracy, eval_white, best_notation, best_pv, headline, details)
       VALUES (:gameId, :ply, :side, :notation, :classification, :accuracy, :evalWhite, :bestNotation, :bestPv, :headline, :details)
       ON CONFLICT (game_id, ply) DO UPDATE SET
         side = excluded.side, notation = excluded.notation, classification = excluded.classification,
         accuracy = excluded.accuracy, eval_white = excluded.eval_white, best_notation = excluded.best_notation,
         best_pv = excluded.best_pv, headline = excluded.headline, details = excluded.details`,
      {
        gameId,
        ply: r.ply,
        side: r.side,
        notation: r.notation,
        classification: r.classification,
        accuracy: r.accuracy,
        evalWhite: r.evalWhite,
        bestNotation: r.bestNotation,
        bestPv: JSON.stringify(r.bestPv),
        headline: r.headline,
        details: JSON.stringify(r.details),
      },
    );
  }

  /** Remove revisões de lances desfeitos. */
  truncateReviews(gameId: string, fromPly: number): void {
    this.db.run('DELETE FROM move_reviews WHERE game_id = :gameId AND ply >= :fromPly', { gameId, fromPly });
  }

  reviews(gameId: string): ReviewView[] {
    return this.db
      .all<ReviewRow>('SELECT * FROM move_reviews WHERE game_id = :gameId ORDER BY ply LIMIT 4000', {
        gameId,
      })
      .map((r) => ({
        ply: r.ply,
        side: r.side,
        notation: r.notation,
        classification: r.classification,
        accuracy: r.accuracy,
        evalWhite: r.eval_white,
        bestNotation: r.best_notation,
        bestPv: JSON.parse(r.best_pv) as string[],
        headline: r.headline,
        details: JSON.parse(r.details) as string[],
      }));
  }
}

export function summarize(g: GameRecord, profileId: string): GameSummaryView {
  // No mesmo aparelho os dois lugares são do dono, e num duelo nenhum é: não há "você" nem
  // resultado pessoal.
  const shared = g.mode === 'local' || g.mode === 'duel';
  const you: Side | null = shared
    ? null
    : g.whiteId === profileId
      ? 'white'
      : g.blackId === profileId
        ? 'black'
        : null;
  const outcome =
    g.status !== 'finished' || !you ? null : g.winner === null ? 'draw' : g.winner === you ? 'win' : 'loss';
  return {
    id: g.id,
    variant: g.variant,
    mode: g.mode,
    status: g.status,
    you,
    opponent: shared ? `${g.whiteName} × ${g.blackName}` : you === 'white' ? g.blackName : g.whiteName,
    aiLevel: g.aiLevel,
    outcome,
    winner: g.status === 'finished' ? g.winner : null,
    names: { white: g.whiteName, black: g.blackName },
    duel: g.duel && {
      white: { level: g.duel.white, accuracy: g.whiteAccuracy },
      black: { level: g.duel.black, accuracy: g.blackAccuracy },
    },
    reason: g.endReason,
    plies: g.moves.length,
    accuracy: you === 'white' ? g.whiteAccuracy : you === 'black' ? g.blackAccuracy : null,
    assisted: g.assisted,
    createdAt: g.createdAt,
    finishedAt: g.finishedAt,
  };
}
