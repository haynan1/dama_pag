import type { VariantId } from '@dama/engine';
import { type CreateGameInput, profileNameError } from '@dama/protocol';
import {
  ArrowRight,
  BookOpenText,
  Brain,
  ClockCounterClockwise,
  Copy,
  Cpu,
  Desktop,
  Eye,
  Lightning,
  PlayCircle,
  Shuffle,
  SignIn,
  Users,
  UsersThree,
  WifiHigh,
} from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { LanSheet } from '../campaign/ui/Lan.tsx';
import { LevelField } from '../components/LevelField.tsx';
import { LevelMeter } from '../components/LevelMeter.tsx';
import { useToast } from '../components/Toasts.tsx';
import { Badge, Button, Card, Segmented, Switch, ui } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { copyText } from '../lib/clipboard.ts';
import { greeting, movesText, relativeText } from '../lib/format.ts';
import { keys, useMe, useMeta } from '../lib/queries.ts';
import { TARGET } from '../platform/runtime.ts';
import { ROOMS_AVAILABLE } from '../room/native.ts';
import s from './Home.module.css';
import p from './pages.module.css';

const TIME_OPTIONS = [
  { value: 'none', label: 'Livre', sub: 'sem relógio' },
  { value: '5+3', label: '5 + 3', sub: 'rápida' },
  { value: '10+5', label: '10 + 5', sub: 'clássica' },
  { value: '20+10', label: '20 + 10', sub: 'longa' },
] as const;
type TimeValue = (typeof TIME_OPTIONS)[number]['value'];

function timeControl(value: TimeValue): { initialSec: number; incrementSec: number } | null {
  if (value === 'none') return null;
  const [min, inc] = value.split('+').map(Number) as [number, number];
  return { initialSec: min * 60, incrementSec: inc };
}

/**
 * No app Android o servidor roda no próprio aparelho. Jogar com outra pessoa é: revezar o mesmo
 * aparelho, abrir uma sala neste celular para outro celular da Wi-Fi (plugin LocalRoom) ou
 * conectar o app a um servidor Dama num computador da rede (folha de rede local).
 */
const ON_DEVICE = TARGET === 'app';
type Opponent = 'ai' | 'local' | 'lan' | 'duel';

const anyLevel = () => 1 + Math.floor(Math.random() * 10);

const OPPONENTS: readonly { value: Opponent; label: string; sub?: string }[] = [
  { value: 'ai', label: 'Contra a IA' },
  { value: 'local', label: 'Dois jogadores', sub: 'mesmo aparelho' },
  // No app, a sala é aberta neste celular — só onde o plugin nativo existe.
  ...(ON_DEVICE
    ? ROOMS_AVAILABLE
      ? [{ value: 'lan' as const, label: 'Sala na Wi-Fi', sub: 'outro aparelho' }]
      : []
    : [{ value: 'lan' as const, label: 'Sala na Wi-Fi', sub: 'outro aparelho' }]),
  { value: 'duel', label: 'IA contra IA', sub: 'só assistir' },
];

export function Home({ lan = 'closed' }: { lan?: 'closed' | 'open' | 'lost' }) {
  const me = useMe();
  const [lanOpen, setLanOpen] = useState(lan !== 'closed');
  const meta = useMeta();
  const [, navigate] = useLocation();
  const toast = useToast();
  const qc = useQueryClient();
  const search = useSearch();

  const [variant, setVariant] = useState<VariantId>('brazilian');
  const [opponent, setOpponent] = useState<Opponent>(() =>
    new URLSearchParams(search).has('duelo') ? 'duel' : 'ai',
  );
  const [duel, setDuel] = useState({ white: 10, black: 9 });
  const [names, setNames] = useState<{ white: string; black: string } | null>(null);
  const [level, setLevel] = useState(4);
  const [color, setColor] = useState<'white' | 'black' | 'random'>('white');
  const [mentor, setMentor] = useState(true);
  const [time, setTime] = useState<TimeValue>('none');
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState('');
  const [joining, setJoining] = useState(false);

  const profile = me.data?.profile;
  const levels = meta.data?.aiLevels ?? [];
  // Nomes do modo dois jogadores: começam com o seu e "Convidado", e qualquer um pode trocar.
  const players = names ?? { white: profile?.name.split(' ')[0] ?? 'Brancas', black: 'Convidado' };
  const nameErrors = {
    white: profileNameError(players.white),
    black: profileNameError(players.black),
  };

  const start = async () => {
    if (opponent === 'local' && (nameErrors.white || nameErrors.black)) {
      toast(
        `Nome das ${nameErrors.white ? 'brancas' : 'pretas'}: ${nameErrors.white ?? nameErrors.black}`,
        'error',
      );
      return;
    }
    setCreating(true);
    try {
      const input: CreateGameInput =
        opponent === 'ai'
          ? { mode: 'ai', variant, level, color, mentor, timeControl: timeControl(time) }
          : opponent === 'local'
            ? {
                mode: 'local',
                variant,
                timeControl: timeControl(time),
                names: { white: players.white.trim(), black: players.black.trim() },
              }
            : opponent === 'duel'
              ? { mode: 'duel', variant, levels: duel }
              : { mode: 'lan', variant, color, timeControl: timeControl(time) };
      const { id } = await api.createGame(input);
      if (input.mode === 'duel') {
        navigate(`/duelo/${id}`);
        return;
      }
      void qc.invalidateQueries({ queryKey: keys.me });
      navigate(`/partida/${id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Não foi possível criar a partida', 'error');
      setCreating(false);
    }
  };

  const join = async (e: FormEvent) => {
    e.preventDefault();
    const clean = code.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(clean)) {
      toast('O código tem 6 letras e números, como K7QX2M.', 'error');
      return;
    }
    setJoining(true);
    try {
      const { id } = await api.joinRoom(clean);
      navigate(`/partida/${id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Não foi possível entrar na sala', 'error');
      setJoining(false);
    }
  };

  const active = me.data?.activeGames ?? [];
  const due = me.data?.studiesDue ?? 0;
  const lanUrl = meta.data?.lanUrls[0];

  return (
    <div className={p.page}>
      <header className={s.hero}>
        <div>
          <p className="eyebrow">{greeting()}</p>
          <h1 className={s.greeting}>
            {profile?.name.split(' ')[0]}
            <span className={s.dot}>.</span>
          </h1>
        </div>
        {profile && <LevelMeter profile={profile} />}
      </header>

      <div className={s.grid}>
        <Card className={s.newGame} aria-labelledby="nova-partida">
          <div className={p.cardBody}>
            <div className={s.cardHead}>
              <h2 id="nova-partida" className={s.cardTitle}>
                Nova partida
              </h2>
            </div>
            <Segmented label="Modo de jogo" value={opponent} onChange={setOpponent} options={OPPONENTS} />

            <div className={ui.field}>
              <span className={ui.label} id="variante">
                Variante
              </span>
              <Segmented
                label="Variante"
                value={variant}
                onChange={setVariant}
                options={(meta.data?.variants ?? []).map((v) => ({
                  value: v.id,
                  label: v.name,
                  sub: v.short,
                }))}
              />
            </div>

            {opponent === 'ai' && (
              <LevelField id="nivel" label="Força da IA" level={level} levels={levels} onChange={setLevel} />
            )}

            {opponent === 'duel' && (
              <>
                {(['white', 'black'] as const).map((side) => (
                  <LevelField
                    key={side}
                    id={`nivel-${side}`}
                    label={side === 'white' ? 'Brancas' : 'Pretas'}
                    side={side}
                    level={duel[side]}
                    levels={levels}
                    onChange={(value) => setDuel({ ...duel, [side]: value })}
                  />
                ))}
                <div className={p.row}>
                  <Button size="small" onClick={() => setDuel({ white: anyLevel(), black: anyLevel() })}>
                    <Shuffle aria-hidden="true" /> Sortear níveis
                  </Button>
                  <Link href="/duelos" className={`${ui.button} ${ui.small} ${ui.ghost}`}>
                    <ClockCounterClockwise aria-hidden="true" /> Ver duelos anteriores
                  </Link>
                </div>
              </>
            )}

            {opponent === 'local' && (
              <fieldset className={s.names}>
                <legend className={ui.label}>Quem joga</legend>
                {(['white', 'black'] as const).map((side) => (
                  <label key={side} className={s.nameField}>
                    <span
                      className={`${s.nameChip} ${side === 'white' ? s.chipWhite : s.chipBlack}`}
                      aria-hidden="true"
                    />
                    <span className="visually-hidden">{side === 'white' ? 'Brancas' : 'Pretas'}</span>
                    <input
                      className={ui.input}
                      value={players[side]}
                      onChange={(e) => setNames({ ...players, [side]: e.target.value.slice(0, 24) })}
                      aria-invalid={nameErrors[side] ? true : undefined}
                      aria-describedby={nameErrors[side] ? `erro-${side}` : undefined}
                      autoComplete="off"
                      maxLength={24}
                    />
                    {nameErrors[side] && (
                      <span id={`erro-${side}`} className={s.nameError}>
                        {nameErrors[side]}
                      </span>
                    )}
                  </label>
                ))}
              </fieldset>
            )}

            {opponent !== 'duel' && (
              <div className={s.twoCol}>
                {opponent !== 'local' && (
                  <div className={ui.field}>
                    <span className={ui.label}>Suas peças</span>
                    <Segmented
                      label="Suas peças"
                      value={color}
                      onChange={setColor}
                      options={[
                        { value: 'white', label: 'Brancas' },
                        { value: 'black', label: 'Pretas' },
                        { value: 'random', label: 'Sorteio' },
                      ]}
                    />
                  </div>
                )}
                <div className={ui.field}>
                  <span className={ui.label}>Ritmo</span>
                  <Segmented label="Ritmo" value={time} onChange={setTime} options={TIME_OPTIONS} />
                </div>
              </div>
            )}

            {opponent === 'ai' ? (
              <Switch
                checked={mentor}
                onChange={setMentor}
                label={
                  <span className={s.mentorLabel}>
                    <Brain weight="duotone" aria-hidden="true" /> Modo mentor
                  </span>
                }
                description="Dicas, árvore de 3 jogadas, pausa para estudo e avaliação de cada lance. Usar ajuda reduz o XP pela metade e não conta para o rating."
              />
            ) : opponent === 'local' ? (
              <p className={ui.help}>
                Revezem o aparelho a cada lance. Não conta para o rating de ninguém; a partida fica no
                histórico com a análise completa.
              </p>
            ) : opponent === 'duel' ? (
              <p className={ui.help}>
                As duas jogam sozinhas e cada lance vem comentado. Fica num registro à parte: não entra no seu
                histórico nem no rating. Nos níveis mais altos, cada lance leva alguns segundos.
              </p>
            ) : (
              <p className={ui.help}>
                {ON_DEVICE
                  ? 'Este celular abre a sala; o outro, na mesma Wi-Fi, entra pelo código. A análise completa aparece no fim.'
                  : 'O mentor fica desligado nas partidas entre pessoas. A análise completa aparece no fim.'}
              </p>
            )}

            <Button variant="primary" size="large" onClick={start} loading={creating} block>
              {opponent === 'ai' ? (
                <>
                  <Cpu weight="bold" aria-hidden="true" /> Jogar contra a IA
                </>
              ) : opponent === 'local' ? (
                <>
                  <UsersThree weight="bold" aria-hidden="true" /> Começar partida
                </>
              ) : opponent === 'duel' ? (
                <>
                  <Eye weight="bold" aria-hidden="true" /> Assistir ao duelo
                </>
              ) : (
                <>
                  <WifiHigh weight="bold" aria-hidden="true" />{' '}
                  {ON_DEVICE ? 'Criar sala neste celular' : 'Criar sala na rede'}
                </>
              )}
            </Button>
          </div>
        </Card>

        <div className={s.side}>
          {active.length > 0 && (
            <Card aria-labelledby="continuar">
              <h2 id="continuar" className={`${p.sectionTitle} ${s.sideTitle}`}>
                <PlayCircle weight="fill" aria-hidden="true" /> Continuar
              </h2>
              <ul className={p.list}>
                {active.slice(0, 4).map((g) => (
                  <li key={g.id}>
                    <Link href={`/partida/${g.id}`} className={p.listItem}>
                      <span className={p.listMain}>
                        <strong>
                          {g.status === 'waiting'
                            ? 'Sala aguardando adversário'
                            : g.mode === 'local'
                              ? g.opponent
                              : `Contra ${g.opponent}`}
                        </strong>
                        <span className={p.listMeta}>
                          {meta.data?.variants.find((v) => v.id === g.variant)?.name} · {movesText(g.plies)} ·{' '}
                          {relativeText(g.createdAt)}
                        </span>
                      </span>
                      <ArrowRight aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card aria-labelledby="estudo-dia">
            <div className={p.cardBody}>
              <h2 id="estudo-dia" className={p.sectionTitle} style={{ marginBottom: 0 }}>
                <BookOpenText weight="fill" aria-hidden="true" /> Estudo do dia
              </h2>
              {due > 0 ? (
                <>
                  <p className="muted">
                    <span className={s.bigNumber}>{due}</span>{' '}
                    {due === 1 ? 'posição espera' : 'posições esperam'} revisão. Cada acerto espaça a próxima
                    revisão; cada erro volta logo.
                  </p>
                  <Link href="/estudos/treino" className={`${ui.button} ${ui.primary}`}>
                    <Lightning weight="fill" aria-hidden="true" /> Treinar agora
                  </Link>
                </>
              ) : (
                <p className="muted">
                  Nada pendente. Seus erros nas partidas viram casos de estudo automaticamente — jogue e volte
                  aqui.
                </p>
              )}
            </div>
          </Card>

          {ON_DEVICE ? (
            <Card aria-labelledby="rede">
              <div className={p.cardBody}>
                <h2 id="rede" className={p.sectionTitle} style={{ marginBottom: 0 }}>
                  <Users weight="fill" aria-hidden="true" /> Jogar com outra pessoa
                </h2>
                <p className="muted">
                  {ROOMS_AVAILABLE
                    ? 'Na mesma Wi-Fi, a sala pode estar neste celular, em outro ou num computador. Quem entra usa o código — pelo app ou por qualquer navegador. Sem internet.'
                    : 'Partidas entre aparelhos usam um computador da mesma Wi-Fi com o servidor Dama aberto.'}
                </p>
                <div className={s.connectActions}>
                  {ROOMS_AVAILABLE && (
                    <Link href="/salas" className={`${ui.button} ${ui.primary} ${s.connectAction}`}>
                      <SignIn weight="bold" aria-hidden="true" /> Entrar numa sala
                    </Link>
                  )}
                  <Button onClick={() => setLanOpen(true)} className={s.connectAction}>
                    {ROOMS_AVAILABLE ? (
                      <Desktop weight="bold" aria-hidden="true" />
                    ) : (
                      <WifiHigh weight="bold" aria-hidden="true" />
                    )}{' '}
                    {ROOMS_AVAILABLE ? 'Abrir o Dama do computador' : 'Conectar na rede local'}
                  </Button>
                </div>
              </div>
            </Card>
          ) : (
            <Card aria-labelledby="rede">
              <div className={p.cardBody}>
                <h2 id="rede" className={p.sectionTitle} style={{ marginBottom: 0 }}>
                  <Users weight="fill" aria-hidden="true" /> Entrar em uma sala
                </h2>
                <form className={s.joinForm} onSubmit={join}>
                  <label htmlFor="codigo" className="visually-hidden">
                    Código da sala
                  </label>
                  <input
                    id="codigo"
                    className={`${ui.input} ${ui.codeInput} mono`}
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 6))}
                    placeholder="K7QX2M"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    inputMode="text"
                  />
                  <Button type="submit" loading={joining}>
                    Entrar
                  </Button>
                </form>
                <p className={ui.help}>
                  Sala criada num celular? Abra no navegador o endereço que aparece na tela dele, ou aponte a
                  câmera para o QR code.
                </p>
                {lanUrl && (
                  <div className={s.lan}>
                    <span className={ui.help}>Outros dispositivos da rede abrem:</span>
                    <button
                      type="button"
                      className={`${s.lanUrl} mono`}
                      onClick={() => {
                        void copyText(lanUrl).then((ok) =>
                          toast(
                            ok
                              ? 'Endereço copiado'
                              : 'Não foi possível copiar. Selecione e copie manualmente.',
                            ok ? 'success' : 'error',
                          ),
                        );
                      }}
                      aria-label={`Copiar endereço ${lanUrl}`}
                    >
                      {lanUrl}
                      <Copy aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            </Card>
          )}

          {profile && profile.stats.games > 0 && (
            <div className={s.quickStats}>
              <Badge tone="good">{profile.stats.wins} vitórias</Badge>
              <Badge>{profile.stats.draws} empates</Badge>
              <Badge tone="bad">{profile.stats.losses} derrotas</Badge>
              {profile.stats.currentStreak > 1 && (
                <Badge tone="brass">{profile.stats.currentStreak} seguidas</Badge>
              )}
            </div>
          )}
        </div>
      </div>
      {ON_DEVICE && (
        <LanSheet
          open={lanOpen}
          lost={lan === 'lost'}
          onClose={() => {
            setLanOpen(false);
            // Aberta pela rota /rede-local (volta de um servidor que caiu): fecha voltando ao início.
            if (lan !== 'closed') navigate('/', { replace: true });
          }}
        />
      )}
    </div>
  );
}
