import type { MetaView, Side } from '@dama/protocol';
import s from './LevelField.module.css';
import { ui } from './ui.tsx';

/** Controle de nível da IA: nome, rating aproximado e a régua de 1 a 10. */
export function LevelField({
  id,
  label,
  level,
  levels,
  onChange,
  side,
}: {
  id: string;
  label: string;
  level: number;
  levels: MetaView['aiLevels'];
  onChange: (level: number) => void;
  /** Com um lado, mostra a peça dele junto do rótulo (duelo entre IAs). */
  side?: Side;
}) {
  const current = levels.find((l) => l.level === level);
  return (
    <div className={ui.field}>
      <div className={s.head}>
        <label htmlFor={id} className={`${ui.label} ${s.label}`}>
          {side && (
            <span className={`${s.chip} ${side === 'white' ? s.white : s.black}`} aria-hidden="true" />
          )}
          {label}
        </label>
        <span className={s.name}>
          <strong>{current?.name ?? '—'}</strong>
          <span className="mono">
            {' '}
            · nível {level} · ≈{current?.rating}
          </span>
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={1}
        max={10}
        step={1}
        value={level}
        onChange={(e) => onChange(Number(e.target.value))}
        className={ui.range}
        style={{ ['--fill' as string]: `${((level - 1) / 9) * 100}%` }}
        aria-valuetext={`Nível ${level}, ${current?.name ?? ''}`}
      />
    </div>
  );
}
