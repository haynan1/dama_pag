import type { ServerMessage } from '@dama/protocol';

/**
 * O que trafega entre os dois celulares depois do desafio com o código da sala (feito no nativo):
 * uma linha JSON por mensagem. Do convidado para o anfitrião, `ClientMessage` (o servidor
 * embutido do anfitrião valida tudo). Do anfitrião para o convidado, `ServerMessage` e, ao entrar,
 * a apresentação abaixo — é por ela que o convidado sabe qual partida assinar.
 */

export const WIRE_VERSION = 1;

export interface Welcome {
  readonly type: 'welcome';
  readonly v: number;
  readonly gameId: string;
  readonly hostName: string;
}

const ID = /^[A-Za-z0-9_-]{8,32}$/;

/** Mensagem do anfitrião, conferida no formato mínimo. O que não reconhece vira `null`. */
export function parseHostLine(line: string): ServerMessage | Welcome | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  if (typeof value !== 'object' || value === null) return null;
  const msg = value as Record<string, unknown>;
  if (msg['type'] === 'welcome') {
    return msg['v'] === WIRE_VERSION &&
      typeof msg['gameId'] === 'string' &&
      ID.test(msg['gameId']) &&
      typeof msg['hostName'] === 'string'
      ? { type: 'welcome', v: WIRE_VERSION, gameId: msg['gameId'], hostName: msg['hostName'].slice(0, 24) }
      : null;
  }
  return typeof msg['type'] === 'string' ? (value as ServerMessage) : null;
}
