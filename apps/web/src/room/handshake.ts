import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { JoinFailure } from './native.ts';

/**
 * Entrada na sala pelo navegador: o mesmo desafio e resposta do app (RoomHandshake.java), em
 * mensagens de texto do WebSocket em vez de linhas. O código da sala nunca trafega — vai a prova
 * HMAC-SHA256(código, "dama-room-v1:" + nonce + ":" + aparelho).
 *
 * Por que `@noble/hashes` e não Web Crypto: a página da sala chega por http:// de um IP da rede
 * local, e `crypto.subtle` só existe em contexto seguro (https ou localhost). A noble é auditada,
 * sem dependências, e a mesma prova bate com a do Java (vetor compartilhado nos testes).
 */

const VERSION = 'DAMA1';
const NONCE = /^[0-9a-f]{32}$/;
const REASON = /^[a-z]{1,16}$/;
const MAX_NAME = 24;
const KNOWN: ReadonlySet<string> = new Set(['code', 'blocked', 'busy', 'version']);

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Mesmo corte do Java: sem controle nem formatação invisível, 24 caracteres, sem espaços nas pontas. */
export function cleanName(raw: string): string {
  let out = '';
  let count = 0;
  for (const ch of raw) {
    if (count === MAX_NAME) break;
    if (/[\p{Cc}\p{Cf}]/u.test(ch)) continue;
    out += ch;
    count++;
  }
  return out.trim();
}

export function proof(code: string, nonce: string, device: string): string {
  return hex(hmac(sha256, encoder.encode(code), encoder.encode(`dama-room-v1:${nonce}:${device}`)));
}

/** Nonce do desafio, ou `null` se a mensagem não é um desafio desta versão. */
export function parseChallenge(message: string): string | null {
  const parts = message.split(' ');
  return parts.length === 3 && parts[0] === VERSION && parts[1] === 'CHALLENGE' && NONCE.test(parts[2]!)
    ? parts[2]!
    : null;
}

export function helloLine(code: string, nonce: string, device: string, name: string): string {
  const who = cleanName(name) || 'Convidado';
  return `${VERSION} HELLO ${proof(code, nonce, device)} ${device} ${base64url(encoder.encode(who))}`;
}

/** `null` para OK; o motivo da recusa; `version` para qualquer outra coisa. */
export function parseVerdict(message: string): JoinFailure | null {
  if (message === `${VERSION} OK`) return null;
  const prefix = `${VERSION} DENIED `;
  if (message.startsWith(prefix)) {
    const reason = message.slice(prefix.length);
    if (REASON.test(reason) && KNOWN.has(reason)) return reason as JoinFailure;
  }
  return 'version';
}
