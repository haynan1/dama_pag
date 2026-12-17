import { type PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { isNative, TARGET } from '../platform/runtime.ts';

/**
 * Ponte com o plugin nativo LocalRoom (android/.../LocalRoomPlugin.java): a porta da sala na
 * Wi-Fi, a busca por salas próximas e a conexão de quem entra. Os dados são linhas JSON opacas
 * para o nativo; a validação de verdade é a do servidor embutido do anfitrião.
 */

export interface FoundRoom {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly port: number;
}

/** Por que não entrou. `code`: código errado; `blocked`: tentativas demais; `busy`: sala cheia. */
export type JoinFailure = 'code' | 'blocked' | 'busy' | 'version' | 'unreachable' | 'timeout' | 'not-local';

interface LocalRoomPlugin {
  host(options: { code: string; hostName: string }): Promise<{ port: number; addresses: string[] }>;
  stopHosting(): Promise<void>;
  sendToPeer(options: { peer: string; data: string }): Promise<{ sent: boolean }>;
  closePeer(options: { peer: string }): Promise<void>;
  discover(): Promise<void>;
  stopDiscovery(): Promise<void>;
  join(options: {
    host: string;
    port: number;
    code: string;
    device: string;
    name: string;
    conn: number;
  }): Promise<void>;
  sendToHost(options: { data: string }): Promise<{ sent: boolean }>;
  leave(): Promise<void>;
  addListener(
    event: 'peer',
    fn: (e: { peer: string; device: string; name: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: 'peerMessage',
    fn: (e: { peer: string; data: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(event: 'peerClosed', fn: (e: { peer: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'roomFound', fn: (e: FoundRoom) => void): Promise<PluginListenerHandle>;
  addListener(event: 'roomLost', fn: (e: { id: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'discoveryFailed', fn: () => void): Promise<PluginListenerHandle>;
  addListener(
    event: 'hostMessage',
    fn: (e: { conn: number; data: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(event: 'hostClosed', fn: (e: { conn: number }) => void): Promise<PluginListenerHandle>;
}

export const LocalRoom = registerPlugin<LocalRoomPlugin>('LocalRoom');

/** Sala entre celulares: só no app Android completo (servidor embutido + plugin nativo). */
export const ROOMS_AVAILABLE = isNative && TARGET === 'app';

/** Porta padrão da sala (RoomServer.DEFAULT_PORT); outra quando esta estiver ocupada. */
export const DEFAULT_ROOM_PORT = 5811;

const JOIN_FAILURES = new Set<string>([
  'code',
  'blocked',
  'busy',
  'version',
  'unreachable',
  'timeout',
  'not-local',
]);

export function joinFailure(err: unknown): JoinFailure {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && JOIN_FAILURES.has(code) ? (code as JoinFailure) : 'unreachable';
}

export const JOIN_FAILURE_TEXT: Record<JoinFailure, string> = {
  code: 'Código errado. Confira as seis letras na tela de quem criou a sala.',
  blocked: 'Tentativas demais com código errado. Peça para criarem uma sala nova.',
  busy: 'Esta sala já tem dois jogadores.',
  version: 'O outro aparelho tem uma versão diferente do Dama. Atualizem os dois.',
  unreachable: 'Não deu para alcançar o outro aparelho. Os dois estão na mesma Wi-Fi?',
  timeout: 'O outro aparelho não respondeu a tempo. Tente de novo.',
  'not-local': 'Esse endereço não é da sua rede local.',
};

/**
 * Chamada ao nativo cujo resultado ninguém espera (enviar, fechar, soltar ouvinte). Falhar aqui só
 * acontece com a ponte já desmontada (app fechando): registra e segue, sem rejeição solta.
 */
export function quiet(promise: Promise<unknown>, what: string): void {
  promise.catch((err: unknown) => console.warn(`sala: ${what} falhou`, err));
}
