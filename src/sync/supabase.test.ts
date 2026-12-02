import { describe, expect, it, vi } from 'vitest';
import { ErreurServeur } from './contrats';
import { ClientSupabase, type SessionStockee, type StockageSession } from './supabase';
import { lireConfiguration } from './configuration';

/** Client Supabase réel, contre un `fetch` simulé (aucun serveur). */

const URL_TEST = 'https://exemple-fictif.supabase.co';
const CLE = 'cle-anon-fictive';

function stockageMemoire(initial: SessionStockee | null = null): StockageSession & { valeur: SessionStockee | null } {
  return {
    valeur: initial,
    lire() {
      return this.valeur;
    },
    ecrire(s) {
      this.valeur = s;
    },
  };
}

function reponse(status: number, corps: unknown): Response {
  return new Response(JSON.stringify(corps), { status, headers: { 'Content-Type': 'application/json' } });
}

const MAINTENANT = 1_800_000_000_000;
const sessionValide = (): SessionStockee => ({ access_token: 'jeton-a', refresh_token: 'rafraichir-a', expires_at: MAINTENANT / 1000 + 3600 });

describe('Session anonyme', () => {
  it('créée automatiquement (aucun e-mail, aucun nom), mémorisée, jamais recréée inutilement', async () => {
    const fetchMock = vi.fn(async () => reponse(200, { access_token: 'j1', refresh_token: 'r1', expires_in: 3600 }));
    const st = stockageMemoire();
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, st, fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await c.ouvrirSession();
    await c.ouvrirSession();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${URL_TEST}/auth/v1/signup`);
    expect(JSON.parse(String(init.body))).toEqual({ data: {} });
    expect((init.headers as Record<string, string>).apikey).toBe(CLE);
    expect(st.valeur).toMatchObject({ access_token: 'j1', refresh_token: 'r1' });
  });

  it('clé « publishable » (non JWT) : uniquement dans `apikey`, jamais dans `Authorization`', async () => {
    const CLE_PUBLIQUE = 'sb_publishable_cle-fictive-de-test';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, { access_token: 'j1', refresh_token: 'r1', expires_in: 3600 }))
      .mockResolvedValueOnce(reponse(200, { ok: true }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE_PUBLIQUE }, stockageMemoire(), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await c.inscrireAppareil('jeton-fictif', 't1');
    const avantSession = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(avantSession.apikey).toBe(CLE_PUBLIQUE);
    expect(avantSession.Authorization).toBeUndefined();
    const avecSession = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(avecSession).toMatchObject({ apikey: CLE_PUBLIQUE, Authorization: 'Bearer j1' });
  });

  it('jeton bientôt expiré : rafraîchi AVANT l’appel', async () => {
    const st = stockageMemoire({ ...sessionValide(), expires_at: MAINTENANT / 1000 + 10 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, { access_token: 'j2', refresh_token: 'r2', expires_in: 3600 }))
      .mockResolvedValueOnce(reponse(200, { changements: [], curseur: 0, termine: true }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, st, fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await c.changementsDepuis(0, 10, 'tout');
    expect(fetchMock.mock.calls[0][0]).toBe(`${URL_TEST}/auth/v1/token?grant_type=refresh_token`);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer j2' });
  });

  it('401 : rafraîchissement puis un seul nouvel essai', async () => {
    const st = stockageMemoire(sessionValide());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reponse(401, { message: 'JWT expired' }))
      .mockResolvedValueOnce(reponse(200, { access_token: 'j3', refresh_token: 'r3', expires_in: 3600 }))
      .mockResolvedValueOnce(reponse(200, []));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, st, fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await expect(c.conflitsDepuis(0)).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('session refusée au rafraîchissement : oubliée, erreur « session requise »', async () => {
    const st = stockageMemoire({ ...sessionValide(), expires_at: 0 });
    const fetchMock = vi.fn(async () => reponse(400, { error: 'invalid_grant' }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, st, fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await expect(c.changementsDepuis(0, 10, 'tout')).rejects.toMatchObject({ code: 'session-requise' });
    expect(st.valeur).toBeNull();
  });
});

describe('Appels serveur', () => {
  it('données dans le CORPS de la requête POST, jamais dans l’adresse', async () => {
    const fetchMock = vi.fn(async () => reponse(200, { resultats: [] }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, stockageMemoire(sessionValide()), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    const lot = {
      operations: [{ op_id: 'o', type: 'creer' as const, table: 'destinataires' as const, id: 'i', valeurs: { id: 'i', nom: 'DUPONT-FICTIF', adresse: '3 Rue Imaginaire' } }],
      jetons_suppression: [],
    };
    await c.appliquerOperations(lot);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${URL_TEST}/rest/v1/rpc/appliquer_operations`);
    expect(url).not.toMatch(/DUPONT|Imaginaire/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ p_lot: lot });
  });

  it.each([
    [403, { message: 'acces-refuse' }, 'acces-refuse'],
    [400, { message: 'suppression-massive', details: '{"tournee_id":"t","nombre":25,"cumul":0}' }, 'suppression-massive'],
    [503, { message: 'Service Unavailable' }, 'reseau'],
    [400, { message: 'erreur inattendue contenant DUPONT-FICTIF' }, 'autre'],
  ])('réponse %s -> erreur « %s »', async (status, corps, code) => {
    const fetchMock = vi.fn(async () => reponse(status, corps));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, stockageMemoire(sessionValide()), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    const err = (await c.changementsDepuis(0, 10, 'tout').catch((e: unknown) => e)) as ErreurServeur;
    expect(err).toBeInstanceOf(ErreurServeur);
    expect(err.code).toBe(code);
    expect(err.message).not.toMatch(/DUPONT/); // jamais de donnée reprise dans les messages
    if (code === 'suppression-massive') expect(err.detail).toEqual({ tournee_id: 't', nombre: 25, cumul: 0 });
  });

  it('fonction sans valeur de retour (204, corps vide) : succès, jamais une erreur', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, stockageMemoire(sessionValide()), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await expect(c.revoquerAppareil('u')).resolves.toBeUndefined();
    await expect(c.revoquerTous()).resolves.toBeUndefined();
    await expect(c.affecterTournee('u', 't')).resolves.toBeUndefined();
    await expect(c.fermerSessionAdmin()).resolves.toBeUndefined();
  });

  it('réseau coupé : erreur « réseau » (jamais un verrouillage)', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, stockageMemoire(sessionValide()), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await expect(c.changementsDepuis(0, 10, 'tout')).rejects.toMatchObject({ code: 'reseau' });
  });

  it('inscrireAppareil : ouvre la session si besoin, jeton envoyé dans le CORPS (jamais dans l’adresse)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, { access_token: 'j1', refresh_token: 'r1', expires_in: 3600 }))
      .mockResolvedValueOnce(reponse(200, { ok: true }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, stockageMemoire(), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await expect(c.inscrireAppareil('jeton-fictif', 't1')).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`${URL_TEST}/rest/v1/rpc/inscrire_appareil_tournee`);
    expect(url).not.toContain('jeton-fictif');
    expect(JSON.parse(String(init.body))).toEqual({ p_jeton: 'jeton-fictif', p_tournee: 't1' });
  });

  it('ouvrirSessionAdmin : mot de passe dans le corps ; admin-requis reconnu', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, { ok: true, admin_jusqua: '2027-01-01T12:00:00Z' }))
      .mockResolvedValueOnce(reponse(403, { message: 'admin-requis' }));
    const c = new ClientSupabase({ url: URL_TEST, cleAnon: CLE }, stockageMemoire(sessionValide()), fetchMock as unknown as typeof fetch, () => MAINTENANT);
    await expect(c.ouvrirSessionAdmin('mot-de-passe-fictif-2027')).resolves.toMatchObject({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain('mot-de-passe');
    expect(JSON.parse(String(init.body))).toEqual({ p_mot_de_passe: 'mot-de-passe-fictif-2027' });
    await expect(c.listerAppareils()).rejects.toMatchObject({ code: 'admin-requis' });
  });
});

describe('Configuration', () => {
  it('sans configuration : mode local', () => {
    expect(lireConfiguration({})).toEqual({ mode: 'local' });
    expect(lireConfiguration({ VITE_SUPABASE_URL: URL_TEST })).toEqual({ mode: 'local' });
    expect(lireConfiguration({ VITE_SUPABASE_URL: 'http://non-securise.test', VITE_SUPABASE_ANON_KEY: CLE })).toEqual({ mode: 'local' });
  });

  it('URL https + clé anon : mode supabase ; mode simulé seulement en développement', () => {
    expect(lireConfiguration({ VITE_SUPABASE_URL: URL_TEST, VITE_SUPABASE_ANON_KEY: CLE })).toEqual({
      mode: 'supabase',
      supabase: { url: URL_TEST, cleAnon: CLE },
    });
    expect(lireConfiguration({ DEV: true, VITE_SYNC_MODE: 'simule' })).toEqual({ mode: 'simule' });
    expect(lireConfiguration({ DEV: false, VITE_SYNC_MODE: 'simule' })).toEqual({ mode: 'local' });
  });
});
