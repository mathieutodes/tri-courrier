// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  DUREE_SESSION_MS,
  definirMotDePasseLocal,
  fermerSessionLocale,
  hacherMotDePasse,
  motDePasseLocalDefini,
  sessionLocaleJusqua,
  sha256,
  verifierMotDePasseLocal,
} from './adminLocal';

/** Mot de passe ADMIN du mode local (protection d'affichage). Valeurs fictives. */

const hex = (o: Uint8Array) => [...o].map((b) => b.toString(16).padStart(2, '0')).join('');
const octets = (t: string) => new TextEncoder().encode(t);

afterEach(() => localStorage.clear());

describe('SHA-256 (implémentation locale)', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ])('vecteur officiel « %s »', (entree, attendu) => {
    expect(hex(sha256(octets(entree)))).toBe(attendu);
  });

  it('message long (plusieurs blocs)', () => {
    expect(hex(sha256(octets('a'.repeat(1000))))).toBe(
      '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
    );
  });
});

describe('Mot de passe local', () => {
  it('hachage salé : même mot de passe, sels différents -> empreintes différentes', () => {
    expect(hacherMotDePasse('mot-de-passe-fictif', 'sel1', 10)).not.toBe(hacherMotDePasse('mot-de-passe-fictif', 'sel2', 10));
    expect(hacherMotDePasse('mot-de-passe-fictif', 'sel1', 10)).toBe(hacherMotDePasse('mot-de-passe-fictif', 'sel1', 10));
  });

  it('initialisation unique, 12 caractères minimum ; le mot de passe n’est jamais stocké en clair', () => {
    expect(() => definirMotDePasseLocal('trop-court')).toThrow(/12 caractères/);
    expect(motDePasseLocalDefini()).toBe(false);
    const debut = Date.now();
    const jusqua = definirMotDePasseLocal('mot-de-passe-local-fictif', debut);
    expect(Date.parse(jusqua) - debut).toBe(DUREE_SESSION_MS);
    expect(motDePasseLocalDefini()).toBe(true);
    for (let i = 0; i < localStorage.length; i++) {
      expect(localStorage.getItem(localStorage.key(i)!)).not.toContain('mot-de-passe-local-fictif');
    }
    expect(() => definirMotDePasseLocal('autre-mot-de-passe-fictif')).toThrow(/déjà défini/);
  });

  it('vérification, session de 12 h, déconnexion', () => {
    const t0 = Date.parse('2027-03-05T08:00:00.000Z');
    definirMotDePasseLocal('mot-de-passe-local-fictif', t0);
    fermerSessionLocale();
    expect(sessionLocaleJusqua(t0)).toBeNull();
    expect(verifierMotDePasseLocal('mauvais-mot-de-passe', t0)).toBeNull();
    expect(sessionLocaleJusqua(t0)).toBeNull();
    expect(verifierMotDePasseLocal('mot-de-passe-local-fictif', t0)).toBe('2027-03-05T20:00:00.000Z');
    expect(sessionLocaleJusqua(t0 + DUREE_SESSION_MS - 1)).not.toBeNull();
    expect(sessionLocaleJusqua(t0 + DUREE_SESSION_MS)).toBeNull(); // expirée
  });
});
