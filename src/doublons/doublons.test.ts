import { describe, expect, it } from 'vitest';
import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import type { PlanColonne } from '../plan/modele';
import { detecterDoublons, lienPotentiel } from './detection';
import { apercuFusion, DECISIONS_VIDES, LIBRE, type ContexteFusion, type Decisions } from './fusion';

// Données EXCLUSIVEMENT fictives.
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002';
let n = 0;
const id = () => `dddddddd-0000-4000-8000-${String(++n).padStart(12, '0')}`;
function p(nom: string, prenom: string | null, extra: Partial<Person> = {}): Person {
  return {
    id: id(),
    tourneeId: T1,
    nom,
    prenom,
    adresse: '8 Rue des Essais',
    numeroRue: 8,
    rueId: null,
    colonne: null,
    panneau: null,
    logement: null,
    reexpedition: false,
    reexpeditionDebut: null,
    reexpeditionFin: null,
    remarque: null,
    ...extra,
  };
}
const ctx = (extra: Partial<ContexteFusion> = {}): ContexteFusion => ({ boites: [], plans: [], occupants: [], today: '2026-12-15', ...extra });
const dec = (d: Partial<Decisions> = {}): Decisions => ({ ...DECISIONS_VIDES, ...d });

describe('Détection', () => {
  it('exacts : casse, accents, espaces ; groupes de 3 et plus ; jamais entre tournées ni adresses', () => {
    const a = p('DUPONT', 'Hélène');
    const b = p('Dupont', 'helene ');
    const c = p('  dupont', 'HÉLÈNE');
    const autreTournee = p('DUPONT', 'Hélène', { tourneeId: T2 });
    const autreAdresse = p('DUPONT', 'Hélène', { adresse: '9 Rue des Essais' });
    const g = detecterDoublons([a, b, c, autreTournee, autreAdresse]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ type: 'exact', raisons: ['identique'] });
    expect(g[0].fiches.map((x) => x.id).sort()).toEqual([a.id, b.id, c.id].sort());
  });

  it('potentiels : ponctuation, prénom manquant, inversion, faute de frappe', () => {
    expect(lienPotentiel(p('MARTIN-LEFEBVRE', 'Camille'), p('MARTIN LEFEBVRE', 'Camille'))).toBe('ponctuation');
    expect(lienPotentiel(p('DUPONT JEAN', null), p('DUPONT', 'Jean'))).toBe('ponctuation');
    expect(lienPotentiel(p('DUPONT', null), p('DUPONT', 'Jean'))).toBe('prenom-manquant');
    expect(lienPotentiel(p('JEAN', 'Dupont'), p('DUPONT', 'Jean'))).toBe('inversion');
    expect(lienPotentiel(p('DUPOMT', 'Jean'), p('DUPONT', 'Jean'))).toBe('orthographe');
    expect(lienPotentiel(p('DUPONT', 'Jaen'), p('DUPONT', 'Jean'))).toBe('orthographe');
  });

  it('jamais sur le seul nom de famille, ni parce que deux personnes partagent une boîte', () => {
    expect(lienPotentiel(p('DUPONT', 'Jean'), p('DUPONT', 'Marie'))).toBeNull();
    expect(lienPotentiel(p('LI', 'Wei'), p('LU', 'Wei'))).toBeNull(); // noms courts : pas de rapprochement
    const boite = 'cccccccc-0000-4000-8000-000000000001';
    expect(detecterDoublons([p('MARTIN', 'Paul', { boiteId: boite }), p('BERNARD', 'Lise', { boiteId: boite })])).toEqual([]);
  });

  it('un groupe mêlant exacts et potentiels est POTENTIEL (validation individuelle)', () => {
    const g = detecterDoublons([p('DUPONT', 'Jean'), p('DUPONT', 'Jean'), p('DUPONT', null)]);
    expect(g).toHaveLength(1);
    expect(g[0].type).toBe('potentiel');
    expect(g[0].fiches).toHaveLength(3);
  });

  it('performances : 6 000 destinataires, sans plafond de groupes', () => {
    const persons: Person[] = [];
    let graine = 42;
    const lettre = () => String.fromCharCode(65 + ((graine = (graine * 1103515245 + 12345) % 2147483648) % 26));
    const nomAleatoire = () => Array.from({ length: 9 }, lettre).join('');
    for (let i = 0; i < 1500; i++) {
      const adresse = `${(i % 300) + 1} Rue des Essais`;
      const nom = nomAleatoire();
      persons.push(p(nom, 'Alex', { adresse }), p(nom, 'Alex', { adresse }), p(nomAleatoire(), 'Sam', { adresse }), p(nomAleatoire(), null, { adresse }));
    }
    const t0 = performance.now();
    const g = detecterDoublons(persons);
    const ms = performance.now() - t0;
    expect(g.filter((x) => x.type === 'exact')).toHaveLength(1500);
    expect(ms).toBeLessThan(4000);
  });
});

describe('Fusion : règles de la fiche finale', () => {
  const groupe = (fiches: Person[]) => detecterDoublons(fiches)[0];

  it('une valeur vide n’écrase jamais ; valeur unique conservée ; résultat indépendant de l’ordre', () => {
    const a = p('DUPONT', 'Jean', { colonne: 3 });
    const b = p('DUPONT', 'Jean', { logement: '12', panneau: 'G1' });
    const r1 = apercuFusion(groupe([a, b]), dec(), ctx());
    const r2 = apercuFusion(groupe([b, a]), dec(), ctx());
    expect(r1.finale).toMatchObject({ colonne: 3, logement: '12', panneau: 'G1' });
    expect(r1.finale).toEqual(r2.finale);
    expect(r1.automatique).toBe(true);
    expect(r1.retires).toHaveLength(1);
    expect([a.id, b.id]).toContain(r1.conserve);
  });

  it('valeurs contradictoires : conflit à trancher, jamais la plus récente ; puis choix ou correction', () => {
    const a = p('DUPONT', 'Jean', { colonne: 3 });
    const b = p('DUPONT', 'Jean', { colonne: 5 });
    const r = apercuFusion(groupe([a, b]), dec(), ctx());
    expect(r.finale).toBeNull();
    expect(r.aTrancher).toEqual(['colonne']);
    expect(r.automatique).toBe(false);
    expect(apercuFusion(groupe([a, b]), dec({ choix: { colonne: '5' } }), ctx()).finale?.colonne).toBe(5);
    expect(apercuFusion(groupe([a, b]), dec({ choix: { colonne: LIBRE }, libre: { colonne: '7' } }), ctx()).finale?.colonne).toBe(7);
    expect(apercuFusion(groupe([a, b]), dec({ choix: { colonne: LIBRE }, libre: { colonne: '42' } }), ctx()).erreurs[0]).toMatch(/Colonne/);
  });

  it('RFX activé sur une seule fiche : conservé (anciens marqueurs compris), emplacement gardé', () => {
    const a = p('DUPONT', 'Jean', { colonne: 4, panneau: 2 });
    const b = p('DUPONT', 'Jean', { rfx: true });
    const r = apercuFusion(groupe([a, b]), dec(), ctx());
    expect(r.finale).toMatchObject({ rfx: true, colonne: 4, panneau: 2 });
    const ancien = p('DUPONT', 'Jean', { logement: 'RFX' });
    const r2 = apercuFusion(groupe([p('DUPONT', 'Jean', { logement: '7' }), ancien]), dec(), ctx());
    expect(r2.finale).toMatchObject({ rfx: true, logement: '7' });
  });

  it('réexpédition sur une seule fiche : conservée avec ses dates ; FSD converti', () => {
    const r = apercuFusion(groupe([p('DUPONT', 'Jean'), p('DUPONT', 'Jean', { reexpedition: true, reexpeditionDebut: '2026-12-01', reexpeditionFin: '2027-03-31' })]), dec(), ctx());
    expect(r.finale).toMatchObject({ reexpedition: true, reexpeditionDebut: '2026-12-01', reexpeditionFin: '2027-03-31' });
    const fsd = apercuFusion(groupe([p('DUPONT', 'Jean', { panneau: 'FSD' }), p('DUPONT', 'Jean', { panneau: 3 })]), dec(), ctx());
    expect(fsd.finale).toMatchObject({ reexpedition: true, reexpeditionDebut: null, panneau: 3 });
  });

  it('réexpédition expirée : jamais réactivée ; sans date + datée : confirmation ; périodes contradictoires : choix, jamais inventées', () => {
    const expiree = p('DUPONT', 'Jean', { reexpedition: true, reexpeditionDebut: '2025-01-01', reexpeditionFin: '2025-06-30' });
    const r = apercuFusion(groupe([p('DUPONT', 'Jean'), expiree]), dec(), ctx());
    expect(r.finale).toMatchObject({ reexpedition: true, reexpeditionFin: '2025-06-30' });
    const sansDate = p('DUPONT', 'Jean', { reexpedition: true });
    const r2 = apercuFusion(groupe([sansDate, expiree]), dec(), ctx());
    expect(r2.aTrancher).toEqual(['reexpedition']);
    expect(r2.champs.find((c) => c.champ === 'reexpedition')?.message).toMatch(/durée d’application/);
    const autre = p('DUPONT', 'Jean', { reexpedition: true, reexpeditionDebut: '2026-11-01', reexpeditionFin: '2027-01-31' });
    const r3 = apercuFusion(groupe([autre, expiree]), dec(), ctx());
    expect(r3.finale).toBeNull();
    const choisi = apercuFusion(groupe([autre, expiree]), dec({ choix: { reexpedition: LIBRE }, libre: { debut: '01/12/2026', fin: '28/02/2027' } }), ctx());
    expect(choisi.finale).toMatchObject({ reexpeditionDebut: '2026-12-01', reexpeditionFin: '2027-02-28' });
  });

  it('remarques : toutes les distinctes conservées, identiques réunies, modifiables, jamais tronquées', () => {
    const r = apercuFusion(groupe([p('DUPONT', 'Jean', { remarque: 'Interphone HS' }), p('DUPONT', 'Jean', { remarque: 'Boîte abîmée' }), p('DUPONT', 'Jean', { remarque: 'Interphone HS' })]), dec(), ctx());
    expect(r.finale?.remarque?.split('\n').sort()).toEqual(['Boîte abîmée', 'Interphone HS']);
    expect(apercuFusion(groupe([p('DUPONT', 'Jean', { remarque: 'A' }), p('DUPONT', 'Jean')]), dec({ remarque: 'Corrigée' }), ctx()).finale?.remarque).toBe('Corrigée');
    const longue = apercuFusion(groupe([p('DUPONT', 'Jean', { remarque: 'x'.repeat(1500) }), p('DUPONT', 'Jean', { remarque: 'y'.repeat(1500) })]), dec(), ctx());
    expect(longue.finale).toBeNull();
    expect(longue.automatique).toBe(false);
    expect(longue.erreurs[0]).toMatch(/trop longue/);
  });

  it('boîtes : une seule associée conservée ; même boîte conservée ; boîtes différentes = choix, fiche conservée = celle de la boîte', () => {
    const B1 = 'cccccccc-0000-4000-8000-000000000001';
    const B2 = 'cccccccc-0000-4000-8000-000000000002';
    const boite = (bid: string): Boite => ({ id: bid, tourneeId: T1, adresse: '8 Rue des Essais', numeroRue: 8, rueId: null, panneau: 1, colonne: 2, logement: null, etat: 'confirme', verifieLe: null, signature: null, controleCompletLe: null, nbAjoutes: 0, nbModifies: 0, nbRetires: 0 });
    const c = ctx({ boites: [boite(B1), boite(B2)] });
    const seule = p('DUPONT', 'Jean', { boiteId: B1 });
    const r = apercuFusion(groupe([p('DUPONT', 'Jean'), seule]), dec(), c);
    expect(r.finale?.boiteId).toBe(B1);
    expect(r.conserve).toBe(seule.id);
    expect(apercuFusion(groupe([p('DUPONT', 'Jean', { boiteId: B1 }), p('DUPONT', 'Jean', { boiteId: B1 })]), dec(), c).finale?.boiteId).toBe(B1);
    const x = p('DUPONT', 'Jean', { boiteId: B1 });
    const y = p('DUPONT', 'Jean', { boiteId: B2 });
    const r2 = apercuFusion(groupe([x, y]), dec(), c);
    expect(r2.aTrancher).toEqual(['boite']);
    const r3 = apercuFusion(groupe([x, y]), dec({ choix: { boite: `boite:${B2}` } }), c);
    expect(r3).toMatchObject({ conserve: y.id, retires: [x.id] });
    expect(r3.finale?.boiteId).toBe(B2);
  });

  it('position dans le plan : la fiche placée est conservée (son emplacement reste valable, plan inchangé)', () => {
    const placee = p('DUPONT', 'Jean');
    const autre = p('DUPONT', 'Jean', { remarque: 'Interphone HS' });
    const plan: PlanColonne = { id: 'eeeeeeee-0000-4000-8000-000000000001', tourneeId: T1, adresse: '8 Rue des Essais', panneau: '1', colonne: 2, designation: 'Hall A', emplacements: [null, `implicite:${placee.id}`] };
    const r = apercuFusion(groupe([autre, placee]), dec(), ctx({ plans: [plan] }));
    expect(r.conserve).toBe(placee.id);
    expect(r.finale).toMatchObject({ remarque: 'Interphone HS', boiteId: null });
    expect(r.champs.find((c) => c.champ === 'boite')?.options[0].libelle).toContain('colonne 2, boîte 2');
  });

  it('groupe potentiel : prénom manquant complété, fiche écartée possible, jamais automatique', () => {
    const a = p('DUPONT', null, { colonne: 3 });
    const b = p('DUPONT', 'Jean');
    const c = p('DUPONT', 'Marie');
    const g = detecterDoublons([a, b, c])[0];
    expect(g.type).toBe('potentiel');
    const r = apercuFusion(g, dec(), ctx());
    expect(r.aTrancher).toContain('identite');
    const r2 = apercuFusion(g, dec({ exclues: [c.id] }), ctx());
    expect(r2.finale).toMatchObject({ nom: 'DUPONT', prenom: 'Jean', colonne: 3 });
    expect(r2.automatique).toBe(false);
  });
});
