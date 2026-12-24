import { aiLevel, type Classification } from '@dama/engine';
import type { DuelSpeed, ReviewView } from '@dama/protocol';
import type { AiMoveResult } from '../ai/tasks.ts';

/** Tempo mínimo de cada posição na tela, contado do lance. A IA pensa enquanto isso. */
export const DUEL_PACE: Readonly<Record<DuelSpeed, number>> = { slow: 4500, normal: 2200, fast: 700 };

/** Parte do ritmo garantida depois que o comentário do lance aparece, para dar tempo de ler. */
const READ_SHARE = 0.6;

/** Captura em série anda casa a casa: cada peça além da primeira pede mais esta parte do ritmo. */
const HOP_SHARE = 0.25;

/** Capturas além da primeira na chave do lance (`22x4:18.9` → 1). */
function extraHops(key: string): number {
  const captures = key.split(':')[1];
  return captures ? captures.split('.').length - 1 : 0;
}

/** Meios-lances da abertura em que a IA sorteia entre lances quase iguais. */
const OPENING_PLIES = 8;
/** Um terço de pedra: muda a abertura sem entregar a partida. */
const OPENING_VARIETY = 30;

/** Margem de sorteio do lance `ply` (ver `chooseMove`): é o que faz dois duelos iguais divergirem. */
export function duelVariety(ply: number): number {
  return ply < OPENING_PLIES ? OPENING_VARIETY : 0;
}

/** Falhas seguidas da IA antes de o duelo pausar e esperar alguém retomar. */
const MAX_FAILURES = 3;

export interface DuelHost {
  /** Partida em andamento com alguém assistindo. Sem plateia, o duelo não gasta processador. */
  live(): boolean;
  /** Lance da IA que tem a vez, na posição atual. */
  think(): Promise<AiMoveResult | null>;
  /** Executa o lance no tabuleiro; volta a chamar `pump` quando a partida segue. */
  play(decision: AiMoveResult): void;
  /** O que a tela mostra mudou (pausa, ritmo). */
  changed(): void;
  failed(err: unknown, attempt: number): void;
}

/**
 * Condutor de um duelo entre IAs. Um único lugar decide quando pensar e quando jogar (`pump`), e
 * todo acontecimento (plateia, pausa, ritmo, lance pronto, comentário pronto) só o chama de novo.
 *
 * O próximo lance espera o comentário do anterior. Isso garante a leitura e, de quebra, limita a
 * fila da IA: há no máximo um lance e uma revisão por duelo.
 */
export class DuelDriver {
  speed: DuelSpeed = 'normal';
  paused = false;
  private readonly host: DuelHost;
  private readonly pace: Readonly<Record<DuelSpeed, number>>;
  private ready: AiMoveResult | null = null;
  private thinking = false;
  private commenting = false;
  private stepping = false;
  private stopped = false;
  private failures = 0;
  private movedAt = 0;
  private hops = 0;
  private commentedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: DuelHost, pace: Readonly<Record<DuelSpeed, number>> = DUEL_PACE) {
    this.host = host;
    this.pace = pace;
  }

  /** Há um lance a caminho: é o "pensando" que a tela mostra. */
  get busy(): boolean {
    return !this.stopped && this.host.live() && this.running;
  }

  private get running(): boolean {
    return !this.paused || this.stepping;
  }

  /** Alguém chegou para assistir: a posição fica na tela pelo ritmo antes do próximo lance. */
  watch(): void {
    this.movedAt = Date.now();
    this.pump();
  }

  setPaused(paused: boolean): void {
    if (this.stopped || paused === this.paused) return;
    this.paused = paused;
    this.stepping = false;
    this.failures = 0;
    this.pump();
    this.host.changed();
  }

  setSpeed(speed: DuelSpeed): void {
    if (this.stopped || speed === this.speed) return;
    this.speed = speed;
    this.pump();
    this.host.changed();
  }

  /** Um lance só, com o duelo pausado. Tocar de novo antes de ele sair não acumula. */
  step(): void {
    if (this.stopped || !this.paused || this.stepping) return;
    this.stepping = true;
    this.pump();
    this.host.changed();
  }

  /** O comentário do lance que acabou de sair. `review` nunca rejeita (a sessão trata a falha). */
  comment(review: Promise<unknown>): void {
    this.commenting = true;
    void review.then(() => {
      this.commenting = false;
      this.commentedAt = Date.now();
      this.pump();
    });
  }

  stop(): void {
    this.stopped = true;
    this.ready = null;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  pump(): void {
    this.clearTimer();
    if (this.stopped || !this.running || !this.host.live()) return;
    if (!this.ready) {
      if (!this.thinking) this.think();
      return;
    }
    if (this.commenting) return;
    if (!this.stepping) {
      const pace = this.pace[this.speed];
      const due = Math.max(
        this.movedAt + pace * (1 + this.hops * HOP_SHARE),
        this.commentedAt + pace * READ_SHARE,
      );
      const wait = due - Date.now();
      if (wait > 0) {
        this.timer = setTimeout(() => this.pump(), wait);
        return;
      }
    }
    const decision = this.ready;
    this.ready = null;
    this.stepping = false;
    this.movedAt = Date.now();
    this.hops = extraHops(decision.key);
    try {
      this.host.play(decision);
    } catch (err) {
      // Roda num temporizador: sem isto, uma falha ao gravar o lance derrubaria o processo.
      this.host.failed(err, MAX_FAILURES);
      this.paused = true;
      this.host.changed();
    }
  }

  private think(): void {
    this.thinking = true;
    this.host.think().then(
      (decision) => {
        this.thinking = false;
        if (this.stopped || !decision) return;
        this.failures = 0;
        this.ready = decision;
        this.pump();
      },
      (err: unknown) => {
        this.thinking = false;
        if (this.stopped) return;
        this.failures++;
        this.host.failed(err, this.failures);
        if (this.failures < MAX_FAILURES) {
          this.timer = setTimeout(() => this.pump(), 500 * this.failures);
          return;
        }
        // Desiste sem travar: o duelo fica pausado e retomar tenta de novo.
        this.setPaused(true);
      },
    );
  }
}

const AGREES: ReadonlySet<Classification> = new Set(['best', 'brilliant', 'forced']);
const CRITICAL: ReadonlySet<Classification> = new Set(['inaccuracy', 'mistake', 'blunder']);

/**
 * A revisão busca menos fundo que os níveis mais altos. Quando ela discorda de um lance que a
 * própria IA escolheu vendo mais longe, quem viu mais longe tem razão: sem isto, um lance certo do
 * Implacável apareceria como erro. Níveis que sorteiam (ruído) erram de propósito e são julgados.
 */
export function trustDeeperSearch(
  review: ReviewView,
  own: { readonly level: number; readonly variety: number; readonly score: number; readonly depth: number },
  reviewDepth: number,
  playedPv: readonly string[],
): ReviewView {
  const alwaysBest = aiLevel(own.level).noise === 0 && own.variety === 0;
  if (!alwaysBest || own.depth <= reviewDepth) return review;
  const evalWhite = review.side === 'white' ? own.score : -own.score;
  if (review.classification === null || AGREES.has(review.classification)) return { ...review, evalWhite };
  const contradicted = CRITICAL.has(review.classification);
  return {
    ...review,
    evalWhite,
    classification: 'best',
    accuracy: 100,
    bestNotation: review.notation,
    bestPv: playedPv,
    // A explicação vem da busca rasa: se ela via um erro, não serve para explicar o acerto.
    headline: contradicted ? null : review.headline,
    details: [],
  };
}
