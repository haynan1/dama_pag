import { useState } from 'react';
import { Link } from 'wouter';
import { GameSocketContext } from '../lib/useGame.ts';
import { RoomGuestContext } from '../room/context.ts';
import { currentSession, type RemoteSession } from '../room/guest.ts';
import { useLeaveOnUnmount } from '../room/useLeaveOnUnmount.ts';
import { GamePage } from './GamePage.tsx';
import p from './pages.module.css';

/**
 * Partida numa sala hospedada no celular de outra pessoa: a mesma tela de sempre, alimentada pela
 * conexão com aquele aparelho. Sair da tela desliga a conexão; voltar pela busca de salas, com o
 * mesmo código, devolve o mesmo lugar na partida.
 */
export function RemoteGame({ id }: { id: string }) {
  const [session] = useState<RemoteSession | null>(() => {
    const s = currentSession();
    return s && s.gameId === id ? s : null;
  });

  useLeaveOnUnmount();

  if (!session) {
    return (
      <div className={p.page} style={{ placeItems: 'center', minHeight: '60dvh', textAlign: 'center' }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <h1 className={p.title}>Conexão encerrada</h1>
          <p className="muted">Para voltar à partida, entre de novo na sala com o mesmo código.</p>
          <Link href="/salas">Procurar salas</Link>
        </div>
      </div>
    );
  }

  return (
    <RoomGuestContext.Provider value="app">
      <GameSocketContext.Provider value={session.socket}>
        <GamePage id={id} />
      </GameSocketContext.Provider>
    </RoomGuestContext.Provider>
  );
}
