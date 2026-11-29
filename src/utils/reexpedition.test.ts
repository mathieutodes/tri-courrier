import { afterAll, describe, expect, it } from 'vitest';
import {
  ERR_DATE_INVALIDE,
  ERR_DEBUT_MANQUANT,
  ERR_FIN_AVANT_DEBUT,
  ERR_FIN_MANQUANTE,
  formatCivilDateFr,
  formatReexpeditionPeriode,
  getReexpeditionStatus,
  isReexpeditionActive,
  isValidCivilDate,
  normalizeStoredCivilDate,
  parseCivilDate,
  todayCivilDate,
  validateReexpeditionPeriode,
} from './reexpedition';

const PERIODE = {
  reexpedition: true,
  reexpeditionDebut: '2027-01-01',
  reexpeditionFin: '2027-06-30',
};

describe('parseCivilDate / isValidCivilDate', () => {
  it('accepte JJ/MM/AAAA, J/M/AAAA, JJ.MM.AAAA, JJ-MM-AAAA et AAAA-MM-JJ', () => {
    expect(parseCivilDate('01/01/2027')).toBe('2027-01-01');
    expect(parseCivilDate('1/1/2027')).toBe('2027-01-01');
    expect(parseCivilDate('30.06.2027')).toBe('2027-06-30');
    expect(parseCivilDate('30-06-2027')).toBe('2027-06-30');
    expect(parseCivilDate('2027-06-30')).toBe('2027-06-30');
    expect(parseCivilDate('  2027-06-30  ')).toBe('2027-06-30');
  });

  it('vide / absent -> null', () => {
    expect(parseCivilDate('')).toBeNull();
    expect(parseCivilDate('   ')).toBeNull();
    expect(parseCivilDate(undefined)).toBeNull();
    expect(parseCivilDate(null)).toBeNull();
  });

  it('refuse les dates inexistantes', () => {
    expect(parseCivilDate('31/02/2027')).toBeNull();
    expect(parseCivilDate('31/04/2027')).toBeNull();
    expect(parseCivilDate('32/01/2027')).toBeNull();
    expect(parseCivilDate('00/01/2027')).toBeNull();
    expect(parseCivilDate('15/13/2027')).toBeNull();
    expect(parseCivilDate('2027-02-30')).toBeNull();
  });

  it('refuse les formats inconnus et les années aberrantes', () => {
    expect(parseCivilDate('2027/01/01')).toBeNull();
    expect(parseCivilDate('01/01/27')).toBeNull();
    expect(parseCivilDate('demain')).toBeNull();
    expect(parseCivilDate('01/01/0202')).toBeNull();
    expect(parseCivilDate('01/01/2101')).toBeNull();
  });

  it('années bissextiles : 29/02 accepté uniquement les années bissextiles', () => {
    expect(parseCivilDate('29/02/2028')).toBe('2028-02-29'); // divisible par 4
    expect(parseCivilDate('29/02/2000')).toBe('2000-02-29'); // divisible par 400
    expect(parseCivilDate('29/02/2027')).toBeNull();
    expect(parseCivilDate('29/02/2100')).toBeNull(); // divisible par 100, pas par 400
    expect(parseCivilDate('30/02/2028')).toBeNull();
  });

  it('isValidCivilDate / normalizeStoredCivilDate : uniquement des ISO existantes', () => {
    expect(isValidCivilDate('2028-02-29')).toBe(true);
    expect(isValidCivilDate('2027-02-29')).toBe(false);
    expect(isValidCivilDate('01/01/2027')).toBe(false);
    expect(isValidCivilDate('2027-1-1')).toBe(false);
    expect(isValidCivilDate(20270101)).toBe(false);
    expect(normalizeStoredCivilDate(undefined)).toBeNull();
    expect(normalizeStoredCivilDate(null)).toBeNull();
    expect(normalizeStoredCivilDate('n/a')).toBeNull();
    expect(normalizeStoredCivilDate('2027-06-30')).toBe('2027-06-30');
  });
});

describe('formatage français', () => {
  it('formatCivilDateFr : AAAA-MM-JJ -> JJ/MM/AAAA', () => {
    expect(formatCivilDateFr('2027-01-01')).toBe('01/01/2027');
    expect(formatCivilDateFr('2028-02-29')).toBe('29/02/2028');
    expect(formatCivilDateFr(null)).toBe('');
    expect(formatCivilDateFr('invalide')).toBe('');
  });

  it('formatReexpeditionPeriode', () => {
    expect(formatReexpeditionPeriode('2027-01-01', '2027-06-30')).toBe('Du 01/01/2027 au 30/06/2027');
    expect(formatReexpeditionPeriode('2027-03-15', '2027-03-15')).toBe('Le 15/03/2027');
    expect(formatReexpeditionPeriode(null, null)).toBeNull();
    expect(formatReexpeditionPeriode(undefined, undefined)).toBeNull();
  });
});

describe('todayCivilDate — date civile LOCALE, jamais UTC', () => {
  const originalTZ = process.env.TZ;
  afterAll(() => {
    process.env.TZ = originalTZ;
  });

  it('utilise les composantes locales (Date construite en heure locale)', () => {
    expect(todayCivilDate(new Date(2027, 0, 1, 0, 0, 0))).toBe('2027-01-01');
    expect(todayCivilDate(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31');
  });

  it('Paris, 00:30 le 01/01/2027 (encore le 31/12 en UTC) -> 2027-01-01', () => {
    process.env.TZ = 'Europe/Paris';
    const d = new Date('2026-12-31T23:30:00Z'); // 00:30 à Paris
    expect(d.toISOString().slice(0, 10)).toBe('2026-12-31'); // le piège UTC
    expect(todayCivilDate(d)).toBe('2027-01-01');
  });

  it('fuseau en retard sur UTC (Martinique) : 23:30 le 30/06 reste le 30/06', () => {
    process.env.TZ = 'America/Martinique';
    const d = new Date('2027-07-01T03:30:00Z'); // 23:30 le 30/06 en Martinique
    expect(todayCivilDate(d)).toBe('2027-06-30');
  });
});

describe('getReexpeditionStatus — exemple du 01/01/2027 au 30/06/2027', () => {
  it.each([
    ['2026-06-15', 'a_venir', false],
    ['2026-12-31', 'a_venir', false], // veille du début : aucune alerte
    ['2027-01-01', 'active', true], // début inclus
    ['2027-03-15', 'active', true],
    ['2027-06-30', 'active', true], // fin incluse
    ['2027-07-01', 'expiree', false], // lendemain de la fin : aucune alerte
    ['2028-01-01', 'expiree', false],
  ] as const)('%s -> %s', (today, status, active) => {
    expect(getReexpeditionStatus(PERIODE, today)).toBe(status);
    expect(isReexpeditionActive(PERIODE, today)).toBe(active);
  });

  it('réexpédition d’une seule journée : active ce jour-là uniquement', () => {
    const unJour = { reexpedition: true, reexpeditionDebut: '2027-03-15', reexpeditionFin: '2027-03-15' };
    expect(isReexpeditionActive(unJour, '2027-03-14')).toBe(false);
    expect(isReexpeditionActive(unJour, '2027-03-15')).toBe(true);
    expect(isReexpeditionActive(unJour, '2027-03-16')).toBe(false);
  });

  it('période traversant un 29 février', () => {
    const bissextile = { reexpedition: true, reexpeditionDebut: '2028-02-28', reexpeditionFin: '2028-03-01' };
    expect(isReexpeditionActive(bissextile, '2028-02-27')).toBe(false);
    expect(isReexpeditionActive(bissextile, '2028-02-29')).toBe(true);
    expect(isReexpeditionActive(bissextile, '2028-03-01')).toBe(true);
    expect(isReexpeditionActive(bissextile, '2028-03-02')).toBe(false);
  });

  it('période à cheval sur deux années', () => {
    const p = { reexpedition: true, reexpeditionDebut: '2026-12-15', reexpeditionFin: '2027-01-15' };
    expect(isReexpeditionActive(p, '2026-12-31')).toBe(true);
    expect(isReexpeditionActive(p, '2027-01-01')).toBe(true);
    expect(isReexpeditionActive(p, '2027-01-16')).toBe(false);
  });
});

describe('getReexpeditionStatus — anciennes fiches et cas particuliers', () => {
  it('ancienne fiche cochée SANS dates (champs absents) : alerte permanente, comme avant', () => {
    const legacy = { reexpedition: true };
    expect(getReexpeditionStatus(legacy, '2027-01-01')).toBe('permanente');
    expect(isReexpeditionActive(legacy, '1999-01-01')).toBe(true);
    expect(isReexpeditionActive(legacy, '2099-12-31')).toBe(true);
  });

  it('cochée avec dates à null : alerte permanente', () => {
    const f = { reexpedition: true, reexpeditionDebut: null, reexpeditionFin: null };
    expect(getReexpeditionStatus(f, '2027-01-01')).toBe('permanente');
  });

  it('décochée : aucune alerte, même avec une période en cours (dates conservées)', () => {
    const f = { ...PERIODE, reexpedition: false };
    expect(getReexpeditionStatus(f, '2027-03-15')).toBe('aucune');
    expect(isReexpeditionActive(f, '2027-03-15')).toBe(false);
    expect(isReexpeditionActive({ reexpedition: false }, '2027-03-15')).toBe(false);
  });

  it('dates stockées corrompues : ignorées (lecture défensive)', () => {
    const f = { reexpedition: true, reexpeditionDebut: 'abc', reexpeditionFin: '2027-02-30' };
    expect(getReexpeditionStatus(f, '2027-03-15')).toBe('permanente');
  });

  it('une seule borne (donnée externe) : borne ouverte de l’autre côté', () => {
    const debutSeul = { reexpedition: true, reexpeditionDebut: '2027-01-01', reexpeditionFin: null };
    expect(isReexpeditionActive(debutSeul, '2026-12-31')).toBe(false);
    expect(isReexpeditionActive(debutSeul, '2030-01-01')).toBe(true);
    const finSeule = { reexpedition: true, reexpeditionDebut: null, reexpeditionFin: '2027-06-30' };
    expect(isReexpeditionActive(finSeule, '2020-01-01')).toBe(true);
    expect(isReexpeditionActive(finSeule, '2027-07-01')).toBe(false);
  });
});

describe('validateReexpeditionPeriode', () => {
  it('deux dates vides : valide, aucune période', () => {
    expect(validateReexpeditionPeriode('', '')).toEqual({ ok: true, debut: null, fin: null, errors: {} });
    expect(validateReexpeditionPeriode(undefined, undefined).ok).toBe(true);
  });

  it('période valide (ISO ou française)', () => {
    expect(validateReexpeditionPeriode('2027-01-01', '2027-06-30')).toMatchObject({
      ok: true,
      debut: '2027-01-01',
      fin: '2027-06-30',
    });
    expect(validateReexpeditionPeriode('01/01/2027', '30/06/2027')).toMatchObject({
      ok: true,
      debut: '2027-01-01',
      fin: '2027-06-30',
    });
  });

  it('une seule journée (début = fin) : acceptée', () => {
    expect(validateReexpeditionPeriode('2027-03-15', '2027-03-15')).toMatchObject({
      ok: true,
      debut: '2027-03-15',
      fin: '2027-03-15',
    });
  });

  it('fin antérieure au début : refusée', () => {
    const r = validateReexpeditionPeriode('2027-06-30', '2027-06-29');
    expect(r.ok).toBe(false);
    expect(r.errors.fin).toBe(ERR_FIN_AVANT_DEBUT);
    expect(r.debut).toBeNull();
    expect(r.fin).toBeNull();
  });

  it('dates inexistantes : refusées', () => {
    expect(validateReexpeditionPeriode('31/02/2027', '30/06/2027').errors.debut).toBe(ERR_DATE_INVALIDE);
    expect(validateReexpeditionPeriode('01/01/2027', '29/02/2027').errors.fin).toBe(ERR_DATE_INVALIDE);
  });

  it('29/02 d’une année bissextile : accepté', () => {
    expect(validateReexpeditionPeriode('29/02/2028', '29/02/2028').ok).toBe(true);
  });

  it('une seule date renseignée : refusée', () => {
    expect(validateReexpeditionPeriode('2027-01-01', '').errors.fin).toBe(ERR_FIN_MANQUANTE);
    expect(validateReexpeditionPeriode('', '2027-06-30').errors.debut).toBe(ERR_DEBUT_MANQUANT);
  });
});
