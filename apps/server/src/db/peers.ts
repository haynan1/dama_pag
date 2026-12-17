import { nowIso } from './ids.ts';
import type { ProfileRepo, ProfileRow } from './profiles.ts';
import type { SqlDatabase } from './sql.ts';

/**
 * Aparelhos que entraram numa sala hospedada neste celular. Cada aparelho tem um perfil próprio
 * aqui — é ele que ocupa o lugar na partida —, para que quem cai da Wi-Fi e volta reencontre a
 * mesma cadeira, e nunca a do anfitrião.
 */
export class PeerRepo {
  private readonly db: SqlDatabase;
  private readonly profiles: ProfileRepo;

  constructor(db: SqlDatabase, profiles: ProfileRepo) {
    this.db = db;
    this.profiles = profiles;
  }

  /** Perfil do aparelho visitante, criado na primeira visita; o nome acompanha o que ele envia. */
  profileFor(deviceId: string, name: string): ProfileRow {
    const row = this.db.get<{ profile_id: string }>(
      'SELECT profile_id FROM remote_peers WHERE device_id = :deviceId',
      { deviceId },
    );
    const existing = row ? this.profiles.byId(row.profile_id) : undefined;
    if (existing) {
      if (existing.name !== name) this.profiles.rename(existing.id, name);
      return { ...existing, name };
    }
    return this.db.transaction(() => {
      // O token do perfil visitante não sai daqui: ninguém o usa, o aparelho é reconhecido pelo id.
      const { profile } = this.profiles.create(name);
      this.db.run(
        `INSERT INTO remote_peers (device_id, profile_id, created_at) VALUES (:deviceId, :profileId, :now)
         ON CONFLICT (device_id) DO UPDATE SET profile_id = excluded.profile_id`,
        { deviceId, profileId: profile.id, now: nowIso() },
      );
      return profile;
    });
  }

  isPeer(profileId: string): boolean {
    return (
      this.db.get<{ one: number }>('SELECT 1 AS one FROM remote_peers WHERE profile_id = :profileId', {
        profileId,
      }) !== undefined
    );
  }
}
