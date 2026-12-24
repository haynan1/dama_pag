import { z } from 'zod';
import { DEVICE_ID_PATTERN, profileNameError, ROOM_CODE_PATTERN } from './index.ts';

/**
 * Schemas de entrada (cliente → servidor). Tudo que chega da rede passa por aqui.
 * Módulo separado para o zod não entrar no bundle do navegador.
 */

export const variantSchema = z.enum(['brazilian', 'international', 'canadian']);
export const colorChoiceSchema = z.enum(['white', 'black', 'random']);
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/);
const moveKeySchema = z.string().regex(/^\d{1,3}(-\d{1,3}|x\d{1,3}:\d{1,3}(\.\d{1,3}){0,40})$/);
const fenSchema = z
  .string()
  .max(600)
  .regex(/^[WB]:[WBK0-9,:\-.\s]*$/i);

export const timeControlSchema = z
  .object({
    initialSec: z
      .number()
      .int()
      .min(60)
      .max(60 * 90),
    incrementSec: z.number().int().min(0).max(60),
  })
  .nullable();

export const profileNameSchema = z
  .string()
  .trim()
  .superRefine((name, ctx) => {
    const error = profileNameError(name);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

export const createProfileSchema = z.object({ name: profileNameSchema });
export const updateProfileSchema = z.object({ name: profileNameSchema });

const aiLevelSchema = z.number().int().min(1).max(10);

export const createGameSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('ai'),
    variant: variantSchema,
    level: aiLevelSchema,
    color: colorChoiceSchema,
    mentor: z.boolean(),
    timeControl: timeControlSchema,
    startFen: fenSchema.optional(),
  }),
  z.object({
    mode: z.literal('lan'),
    variant: variantSchema,
    color: colorChoiceSchema,
    timeControl: timeControlSchema,
  }),
  z.object({
    mode: z.literal('local'),
    variant: variantSchema,
    timeControl: timeControlSchema,
    names: z.object({ white: profileNameSchema, black: profileNameSchema }),
  }),
  // IA contra IA: sem relógio (o ritmo é o de quem assiste) e sem lado para ninguém.
  z.object({
    mode: z.literal('duel'),
    variant: variantSchema,
    levels: z.object({ white: aiLevelSchema, black: aiLevelSchema }),
  }),
]);
export type CreateGameInput = z.infer<typeof createGameSchema>;

export const deviceIdSchema = z.string().regex(DEVICE_ID_PATTERN);

export const roomCodeSchema = z.string().trim().toUpperCase().regex(ROOM_CODE_PATTERN, 'Código inválido');

export const analysisRequestSchema = z.object({
  variant: variantSchema,
  fen: fenSchema,
  kind: z.enum(['analyze', 'lookahead']),
});
export type AnalysisRequest = z.infer<typeof analysisRequestSchema>;

export const createStudySchema = z.object({
  variant: variantSchema,
  fen: fenSchema,
  title: z.string().trim().min(1).max(80),
  notes: z.string().trim().max(2000).default(''),
  gameId: idSchema.optional(),
  ply: z.number().int().min(0).max(2000).optional(),
});
export const updateStudySchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  notes: z.string().trim().max(2000).optional(),
});
export const studyAttemptSchema = z.object({ key: moveKeySchema });

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), gameId: idSchema }),
  z.object({ type: z.literal('unsubscribe'), gameId: idSchema }),
  z.object({ type: z.literal('move'), gameId: idSchema, ply: z.number().int().min(0), key: moveKeySchema }),
  z.object({ type: z.literal('undo'), gameId: idSchema }),
  // `side` só vale no modo `local`: o mesmo aparelho joga pelos dois, então diz quem desiste.
  z.object({ type: z.literal('resign'), gameId: idSchema, side: z.enum(['white', 'black']).optional() }),
  z.object({ type: z.literal('draw'), gameId: idSchema, action: z.enum(['offer', 'accept', 'decline']) }),
  z.object({ type: z.literal('pause'), gameId: idSchema, paused: z.boolean() }),
  // Só no modo `duel`: um lance por vez com o duelo pausado, e o ritmo.
  z.object({ type: z.literal('step'), gameId: idSchema }),
  z.object({ type: z.literal('speed'), gameId: idSchema, speed: z.enum(['slow', 'normal', 'fast']) }),
  z.object({ type: z.literal('mentor'), gameId: idSchema, enabled: z.boolean() }),
  z.object({ type: z.literal('hint'), gameId: idSchema }),
  z.object({ type: z.literal('lookahead'), gameId: idSchema }),
  z.object({ type: z.literal('ping') }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

const sideSchema = z.enum(['white', 'black']);
const shortText = z.string().max(400);

const reviewSchema = z.object({
  ply: z.number().int().min(0).max(4000),
  side: sideSchema,
  notation: z.string().min(1).max(200),
  classification: z
    .enum(['brilliant', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder', 'forced'])
    .nullable(),
  accuracy: z.number().min(0).max(100).nullable(),
  evalWhite: z.number().int().min(-100_000).max(100_000),
  bestNotation: z.string().max(200).nullable(),
  bestPv: z.array(z.string().max(200)).max(40),
  headline: shortText.nullable(),
  details: z.array(shortText).max(12),
});

/**
 * Partida jogada numa sala hospedada em OUTRO celular, guardada no histórico de quem foi
 * convidado. Só o servidor embutido do app aceita (rota fora do servidor da rede): o anfitrião é
 * quem arbitrou a partida, e aqui ela é refeita lance a lance antes de ser gravada.
 */
export const importGameSchema = z.object({
  id: idSchema,
  variant: variantSchema,
  startFen: fenSchema,
  moves: z.array(moveKeySchema).max(2000),
  you: sideSchema,
  names: z.object({ white: profileNameSchema, black: profileNameSchema }),
  result: z.object({
    winner: sideSchema.nullable(),
    reason: z.enum([
      'no-moves',
      'resign',
      'timeout',
      'agreement',
      'abandon',
      'repetition',
      'kings-only',
      'short-endgame',
    ]),
  }),
  timeControl: timeControlSchema,
  reviews: z.array(reviewSchema).max(2000),
});
export type ImportGameInput = z.infer<typeof importGameSchema>;
