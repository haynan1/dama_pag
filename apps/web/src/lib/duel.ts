import { moveKey, Position, type VariantId } from '@dama/engine';
import type { DuelSpeed, MoveView, Side } from '@dama/protocol';

/** Rever um duelo terminado: tempo de cada lance na tela. */
export const REPLAY_PACE: Readonly<Record<DuelSpeed, number>> = { slow: 4000, normal: 2000, fast: 800 };

interface Names {
  readonly white: string;
  readonly black: string;
}

/** Dois níveis iguais têm o mesmo nome: aí quem identifica é a cor. */
export function duelWinnerText(names: Names, winner: Side | null): string {
  if (!winner) return 'Empate';
  if (names.white === names.black) return winner === 'white' ? 'Brancas venceram' : 'Pretas venceram';
  return `${names[winner]} venceu`;
}

/** Posições do duelo: `[0]` é a inicial e `[n + 1]`, a que ficou depois do lance `n`. */
export function duelPositions(
  variant: VariantId,
  startFen: string,
  moves: readonly Pick<MoveView, 'key'>[],
): string[] {
  const pos = Position.fromFen(variant, startFen);
  const fens = [pos.fen()];
  for (const { key } of moves) {
    const move = pos.legalMoves().find((m) => moveKey(m) === key);
    if (!move) break;
    pos.make(move);
    fens.push(pos.fen());
  }
  return fens;
}
