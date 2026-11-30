/**
 * Mot de passe ADMIN en MODE LOCAL (aucun serveur configuré).
 *
 * C'est une protection d'AFFICHAGE uniquement (pas une sécurité serveur) :
 * elle évite qu'un facteur ouvre la page ADMIN par mégarde ou par curiosité.
 * Le mot de passe n'est jamais stocké : seul un hachage salé et itéré
 * (SHA-256, implémentation locale, utilisable même hors contexte sécurisé)
 * est conservé sur le téléphone. Aucune donnée n'est jamais bloquée : en cas
 * d'oubli, la procédure de réinitialisation est documentée
 * (docs/SYNCHRONISATION.md) et ne touche à aucune donnée.
 */

const CLE_HACHAGE = 'tri-courrier.admin-local.v1';
const CLE_SESSION = 'tri-courrier.admin-local.session';
export const DUREE_SESSION_MS = 12 * 60 * 60 * 1000;
export const LONGUEUR_MIN_LOCAL = 1;
const ITERATIONS = 20000;

// ---------- SHA-256 (FIPS 180-4) ----------

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

export function sha256(donnees: Uint8Array): Uint8Array {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const longueurBits = donnees.length * 8;
  const total = Math.ceil((donnees.length + 9) / 64) * 64;
  const m = new Uint8Array(total);
  m.set(donnees);
  m[donnees.length] = 0x80;
  const vue = new DataView(m.buffer);
  vue.setUint32(total - 8, Math.floor(longueurBits / 0x100000000));
  vue.setUint32(total - 4, longueurBits >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < total; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = vue.getUint32(i + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const vo = new DataView(out.buffer);
  h.forEach((x, i) => vo.setUint32(i * 4, x));
  return out;
}

const hex = (o: Uint8Array) => [...o].map((b) => b.toString(16).padStart(2, '0')).join('');
const octets = (t: string) => new TextEncoder().encode(t);

/** Hachage salé et itéré du mot de passe local. */
export function hacherMotDePasse(motDePasse: string, sel: string, iterations = ITERATIONS): string {
  let h = sha256(octets(`${sel}:${motDePasse}`));
  const s = octets(sel);
  for (let i = 0; i < iterations; i++) {
    const m = new Uint8Array(h.length + s.length);
    m.set(h);
    m.set(s, h.length);
    h = sha256(m);
  }
  return hex(h);
}

interface Stocke {
  sel: string;
  hachage: string;
  iterations: number;
}

function lire(cle: string): string | null {
  try {
    return localStorage.getItem(cle);
  } catch {
    return null;
  }
}

function ecrire(cle: string, valeur: string | null): void {
  try {
    if (valeur === null) localStorage.removeItem(cle);
    else localStorage.setItem(cle, valeur);
  } catch {
    // stockage indisponible
  }
}

export function motDePasseLocalDefini(): boolean {
  return lire(CLE_HACHAGE) !== null;
}

function nouveauSel(): string {
  const o = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(o);
  else for (let i = 0; i < 16; i++) o[i] = Math.floor(Math.random() * 256);
  return hex(o);
}

/** Initialisation (une seule fois) : n'efface et ne bloque aucune donnée. */
export function definirMotDePasseLocal(motDePasse: string, maintenant = Date.now()): string {
  if (motDePasseLocalDefini()) throw new Error('Le mot de passe administrateur est déjà défini.');
  if (motDePasse.trim().length < LONGUEUR_MIN_LOCAL) {
    throw new Error('Le mot de passe ne peut pas être vide.');
  }
  const sel = nouveauSel();
  const stocke: Stocke = { sel, hachage: hacherMotDePasse(motDePasse, sel), iterations: ITERATIONS };
  ecrire(CLE_HACHAGE, JSON.stringify(stocke));
  return ouvrirSession(maintenant);
}

function ouvrirSession(maintenant: number): string {
  const jusqua = new Date(maintenant + DUREE_SESSION_MS).toISOString();
  ecrire(CLE_SESSION, jusqua);
  return jusqua;
}

/**
 * Essais en développement uniquement : (re)définit le mot de passe local
 * fourni par `.env.local`, sans exigence de longueur et sans ouvrir de
 * session. Jamais appelé dans le build de production.
 */
export function definirMotDePasseLocalEssai(motDePasse: string): void {
  const sel = nouveauSel();
  const stocke: Stocke = { sel, hachage: hacherMotDePasse(motDePasse, sel), iterations: ITERATIONS };
  ecrire(CLE_HACHAGE, JSON.stringify(stocke));
}

/** Vérifie le mot de passe local ; renvoie la fin de session, ou `null`. */
export function verifierMotDePasseLocal(motDePasse: string, maintenant = Date.now()): string | null {
  const brut = lire(CLE_HACHAGE);
  if (!brut) return null;
  let s: Stocke;
  try {
    s = JSON.parse(brut) as Stocke;
  } catch {
    return null;
  }
  return hacherMotDePasse(motDePasse, s.sel, s.iterations) === s.hachage ? ouvrirSession(maintenant) : null;
}

export function sessionLocaleJusqua(maintenant = Date.now()): string | null {
  const j = lire(CLE_SESSION);
  return j && Date.parse(j) > maintenant ? j : null;
}

export function fermerSessionLocale(): void {
  ecrire(CLE_SESSION, null);
}
