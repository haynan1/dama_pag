import { Game, type GameResult } from '@dama/engine';
import type { RewardSummary, Side } from '@dama/protocol';
import { importGameSchema } from '@dama/protocol/schemas';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context.ts';
import type { GameRecord } from '../../db/games.ts';
import { nowIso } from '../../db/ids.ts';
import { sideAccuracy } from '../../progress/service.ts';
import { HttpError, parse, requireProfile } from '../security.ts';

const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{8,32}$/) });

/** Fins que só o anfitrião declara; os demais o motor confere sozinho ao refazer os lances. */
const DECLARED = new Set(['resign', 'timeout', 'agreement']);

/**
 * Rotas que só existem no servidor embutido do app Android — nunca no servidor da rede, em que
 * vários perfis dividem o mesmo processo:
 *
 * - `GET /api/hosting/:id`: o código de uma sala que ESTE aparelho hospeda, para reabrir a porta na
 *   Wi-Fi depois que o app volta (o convidado reconecta com o mesmo código).
 * - `POST /api/games/import`: guarda no histórico de quem foi convidado a partida jogada no celular
 *   de outra pessoa.
 */
export function deviceRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/hosting/:id', async (req) => {
    const profile = requireProfile(req, ctx.profiles);
    const { id } = parse(idParam, req.params);
    const r = ctx.manager.get(id)?.record;
    const seated = r && (r.whiteId === profile.id || r.blackId === profile.id);
    if (!r || !seated || r.mode !== 'lan' || r.status === 'finished' || !r.roomCode) {
      throw new HttpError(404, 'not-found', 'Nenhuma sala aberta neste aparelho para esta partida');
    }
    return { gameId: r.id, code: r.roomCode, hostName: profile.name };
  });

  app.post('/api/games/import', async (req, reply) => {
    const profile = requireProfile(req, ctx.profiles);
    const input = parse(importGameSchema, req.body);
    // Idempotente: o convidado pode reenviar depois de uma queda sem duplicar a partida.
    if (ctx.games.exists(input.id)) return reply.code(200).send({ id: input.id, rewards: null });

    let game: Game;
    try {
      game = Game.replay(input.variant, input.startFen, input.moves);
    } catch (err) {
      if (err instanceof Error) throw new HttpError(400, 'invalid-game', 'Partida inválida: lance ilegal');
      throw err;
    }
    const claimed = input.result;
    const toColor = (side: Side | null) => (side === null ? null : side === 'white' ? 1 : -1);
    if (game.result) {
      // O tabuleiro decide sozinho: o resultado declarado tem de ser o mesmo.
      if (game.result.reason !== claimed.reason || game.result.winner !== toColor(claimed.winner)) {
        throw new HttpError(400, 'invalid-game', 'Resultado não confere com os lances');
      }
    } else {
      const coherent =
        DECLARED.has(claimed.reason) && (claimed.reason === 'agreement') === (claimed.winner === null);
      if (!coherent) throw new HttpError(400, 'invalid-game', 'Resultado não confere com os lances');
      game.finish({ winner: toColor(claimed.winner), reason: claimed.reason } as GameResult);
    }

    const plies = new Set(input.reviews.map((r) => r.ply));
    if (plies.size !== input.reviews.length || input.reviews.some((r) => r.ply >= input.moves.length)) {
      throw new HttpError(400, 'invalid-game', 'Revisões não conferem com os lances');
    }
    const reviews = [...input.reviews].sort((a, b) => a.ply - b.ply);
    const now = nowIso();
    const record: GameRecord = {
      id: input.id,
      variant: input.variant,
      mode: 'lan',
      status: 'finished',
      roomCode: null,
      // Só o seu lugar aponta para um perfil daqui: o adversário vive no aparelho dele.
      whiteId: input.you === 'white' ? profile.id : null,
      blackId: input.you === 'black' ? profile.id : null,
      whiteName: input.names.white,
      blackName: input.names.black,
      aiLevel: null,
      aiSide: null,
      duel: null,
      startFen: game.startFen,
      moves: game.moves.map((m) => m.key),
      timeControl: input.timeControl,
      clock: null,
      mentor: false,
      assisted: false,
      hints: 0,
      takebacks: 0,
      winner: claimed.winner,
      endReason: claimed.reason,
      whiteAccuracy: sideAccuracy(reviews, 'white'),
      blackAccuracy: sideAccuracy(reviews, 'black'),
      createdAt: now,
      updatedAt: now,
      finishedAt: now,
    };
    let rewards: RewardSummary | null = null;
    ctx.db.transaction(() => {
      ctx.games.insert(record);
      for (const r of reviews) ctx.games.upsertReview(record.id, r);
    });
    // Sem o adversário aqui, a partida não mexe no rating; XP, conquistas e estudos valem.
    rewards = ctx.progress.finishGame(record, game, reviews).get(profile.id) ?? null;
    return reply.code(201).send({ id: record.id, rewards });
  });
}
