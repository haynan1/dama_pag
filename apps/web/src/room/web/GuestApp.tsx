import { profileNameError, ROOM_CODE_PATTERN } from '@dama/protocol';
import { ArrowRight, LockKey } from '@phosphor-icons/react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Route, Switch, useLocation } from 'wouter';
import { Button, Card, ui } from '../../components/ui.tsx';
import { GameSocketContext } from '../../lib/useGame.ts';
import { GamePage } from '../../pages/GamePage.tsx';
import p from '../../pages/pages.module.css';
import { RoomGuestContext } from '../context.ts';
import { currentSession, joinRoomInBrowser, type RemoteSession } from '../guest.ts';
import { JOIN_FAILURE_TEXT, type JoinFailure } from '../native.ts';
import { useLeaveOnUnmount } from '../useLeaveOnUnmount.ts';
import s from './GuestApp.module.css';

const NAME_KEY = 'dama:guest-name';
/** Para recarregar a página no meio da partida sem perder o lugar (só nesta aba). */
const VISIT_KEY = 'dama:sala-visita';

interface SavedVisit {
  readonly code: string;
  readonly name: string;
}

function readVisit(): SavedVisit | null {
  try {
    const raw = sessionStorage.getItem(VISIT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SavedVisit>;
    return typeof v.code === 'string' && ROOM_CODE_PATTERN.test(v.code) && typeof v.name === 'string'
      ? { code: v.code, name: v.name }
      : null;
  } catch {
    return null;
  }
}

function saveVisit(visit: SavedVisit | null): void {
  try {
    if (visit) sessionStorage.setItem(VISIT_KEY, JSON.stringify(visit));
    else sessionStorage.removeItem(VISIT_KEY);
  } catch {
    // sem armazenamento: recarregar volta para a tela de entrar
  }
}

function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Código vindo do QR da tela de quem hospeda (`#K7QX2M`): lido uma vez e tirado do endereço. */
function codeFromAddress(): string {
  const raw = location.hash.slice(1).toUpperCase();
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  return ROOM_CODE_PATTERN.test(raw) ? raw : '';
}

function failureText(failure: unknown): string {
  return JOIN_FAILURE_TEXT[failure as JoinFailure] ?? JOIN_FAILURE_TEXT.unreachable;
}

/**
 * Quem entra numa sala de celular pelo navegador — computador, notebook, tablet, outro celular sem
 * o app. A página veio da própria sala; a partida é a mesma tela do app.
 */
export function GuestApp() {
  return (
    <Switch>
      <Route path="/partida/:id">{(params) => <GuestGame id={params.id} />}</Route>
      <Route>
        <GuestJoin />
      </Route>
    </Switch>
  );
}

function GuestJoin() {
  const [, navigate] = useLocation();
  const [name, setName] = useState(savedName);
  const [code, setCode] = useState(codeFromAddress);
  const [error, setError] = useState<{ field: 'name' | 'code' | 'form'; text: string } | null>(null);
  const [joining, setJoining] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const codeId = useId();
  const errorId = useId();

  // biome-ignore lint/correctness/useExhaustiveDependencies: só na chegada — o foco vai para o primeiro campo que falta.
  useEffect(() => {
    saveVisit(null);
    (name ? codeRef : nameRef).current?.focus();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const who = name.trim();
    const nameProblem = profileNameError(who);
    if (nameProblem) {
      setError({ field: 'name', text: nameProblem });
      nameRef.current?.focus();
      return;
    }
    if (!ROOM_CODE_PATTERN.test(code)) {
      setError({ field: 'code', text: 'O código tem 6 letras e números, como K7QX2M.' });
      codeRef.current?.focus();
      return;
    }
    setError(null);
    setJoining(true);
    try {
      localStorage.setItem(NAME_KEY, who);
    } catch {
      // segue sem lembrar o nome
    }
    try {
      const session = await joinRoomInBrowser(code, who);
      saveVisit({ code, name: who });
      navigate(`/partida/${session.gameId}`);
    } catch (failure) {
      setError({ field: failure === 'code' ? 'code' : 'form', text: failureText(failure) });
      setJoining(false);
    }
  };

  return (
    <main className={s.stage}>
      <div className={s.join}>
        <p className={s.brand}>
          Dama<span aria-hidden="true">.</span>
        </p>
        <header>
          <h1 className={p.title}>
            Entrar na <em>sala</em>
          </h1>
          <p className={p.lede}>
            Você está na mesma Wi-Fi do celular que criou a partida. Digite o código que aparece na tela dele.
          </p>
        </header>

        <Card>
          <form className={`${p.cardBody} ${s.form}`} onSubmit={submit} noValidate>
            <div className={ui.field}>
              <label htmlFor={nameId} className={ui.label}>
                Seu nome
              </label>
              <input
                id={nameId}
                ref={nameRef}
                className={ui.input}
                value={name}
                onChange={(e) => setName(e.target.value.slice(0, 24))}
                autoComplete="nickname"
                enterKeyHint="next"
                aria-invalid={error?.field === 'name' || undefined}
                aria-describedby={error?.field === 'name' ? errorId : undefined}
              />
            </div>
            <div className={ui.field}>
              <label htmlFor={codeId} className={ui.label}>
                Código da sala
              </label>
              <input
                id={codeId}
                ref={codeRef}
                className={`${ui.input} ${ui.codeInput} mono`}
                value={code}
                onChange={(e) =>
                  setCode(
                    e.target.value
                      .toUpperCase()
                      .replace(/[^A-Z0-9]/g, '')
                      .slice(0, 6),
                  )
                }
                placeholder="K7QX2M"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                enterKeyHint="go"
                spellCheck={false}
                aria-invalid={error?.field === 'code' || undefined}
                aria-describedby={error?.field === 'code' ? errorId : undefined}
              />
            </div>
            {error && (
              <p id={errorId} className={ui.error} role="alert">
                {error.text}
              </p>
            )}
            <Button type="submit" variant="primary" size="large" loading={joining} block>
              Entrar na sala <ArrowRight weight="bold" aria-hidden="true" />
            </Button>
            <p className={`${ui.help} ${s.note}`}>
              <LockKey aria-hidden="true" /> O código não trafega pela rede: a sala só confere que você o
              conhece.
            </p>
          </form>
        </Card>
      </div>
    </main>
  );
}

function GuestGame({ id }: { id: string }) {
  const [, navigate] = useLocation();
  const [session, setSession] = useState<RemoteSession | null>(() => {
    const current = currentSession();
    return current && current.gameId === id ? current : null;
  });
  const [problem, setProblem] = useState<string | null>(null);

  useLeaveOnUnmount();

  // Página recarregada no meio da partida: entra de novo com o que esta aba guardou.
  useEffect(() => {
    if (session) return;
    const visit = readVisit();
    if (!visit) {
      navigate('/', { replace: true });
      return;
    }
    let alive = true;
    joinRoomInBrowser(visit.code, visit.name).then(
      (s) => {
        if (!alive) return;
        if (s.gameId === id) setSession(s);
        else navigate(`/partida/${s.gameId}`, { replace: true });
      },
      (failure: unknown) => {
        if (!alive) return;
        saveVisit(null);
        setProblem(failureText(failure));
      },
    );
    return () => {
      alive = false;
    };
  }, [session, id, navigate]);

  if (!session) {
    return (
      <main className={s.stage}>
        <div className={s.join} role="status">
          {problem ? (
            <>
              <h1 className={p.title}>Sala indisponível</h1>
              <p className="muted">{problem}</p>
              <Button onClick={() => navigate('/', { replace: true })}>Voltar</Button>
            </>
          ) : (
            <p className="muted">Voltando para a sala…</p>
          )}
        </div>
      </main>
    );
  }

  return (
    <RoomGuestContext.Provider value="browser">
      <GameSocketContext.Provider value={session.socket}>
        <main className={s.game}>
          <GamePage id={id} />
        </main>
      </GameSocketContext.Provider>
    </RoomGuestContext.Provider>
  );
}
