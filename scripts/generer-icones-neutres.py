"""Génère les icônes PWA NEUTRES de Tri Courrier (aucune dépendance).

Pictogramme original : enveloppe noire sur fond jaune #FFD500. Utilisable sans
autorisation. Pour le logo officiel, voir scripts/generer-icones.sh.

Usage : python3 scripts/generer-icones-neutres.py public
"""
import math
import struct
import sys
import zlib

JAUNE = (0xFF, 0xD5, 0x00)
NOIR = (0x00, 0x00, 0x00)


def dist_segment(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def dist_rect_arrondi(px, py, x, y, w, h, r):
    """Distance au CONTOUR d'un rectangle arrondi."""
    cx, cy = x + w / 2, y + h / 2
    qx = abs(px - cx) - (w / 2 - r)
    qy = abs(py - cy) - (h / 2 - r)
    exterieur = math.hypot(max(qx, 0), max(qy, 0))
    interieur = min(max(qx, qy), 0)
    return abs(exterieur + interieur - r)


def couverture(u, v, echelle):
    """1 si le point (repère 64×64 du pictogramme) est sur un trait."""
    demi = 4.5 / 2
    if dist_rect_arrondi(u, v, 10, 17, 44, 30, 5) <= demi:
        return True
    if dist_segment(u, v, 12, 20, 32, 35) <= demi or dist_segment(u, v, 32, 35, 52, 20) <= demi:
        return True
    return False


def icone(taille, part_pictogramme):
    """Fond jaune plein ; pictogramme centré occupant `part_pictogramme` de la largeur."""
    cote = taille * part_pictogramme
    origine = (taille - cote) / 2
    echelle = cote / 64
    ss = 4
    lignes = []
    for y in range(taille):
        ligne = bytearray([0])
        for x in range(taille):
            n = 0
            for sy in range(ss):
                for sx in range(ss):
                    u = (x + (sx + 0.5) / ss - origine) / echelle
                    v = (y + (sy + 0.5) / ss - origine) / echelle
                    if 0 <= u <= 64 and 0 <= v <= 64 and couverture(u, v, echelle):
                        n += 1
            a = n / (ss * ss)
            ligne += bytes(round(JAUNE[i] * (1 - a) + NOIR[i] * a) for i in range(3))
        lignes.append(bytes(ligne))
    return png(taille, taille, b''.join(lignes))


def png(w, h, brut):
    def bloc(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b'\x89PNG\r\n\x1a\n' + bloc(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + bloc(b'IDAT', zlib.compress(brut, 9)) + bloc(b'IEND', b''))


FAVICON = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#FFD500"/>
  <rect x="10" y="17" width="44" height="30" rx="5" fill="none" stroke="#000" stroke-width="4.5" stroke-linejoin="round"/>
  <path d="M12 20l20 15 20-15" fill="none" stroke="#000" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
'''

if __name__ == '__main__':
    dossier = sys.argv[1]
    # Icônes « any » : pictogramme à 62 % ; maskable : 48 % (zone sûre de 80 %).
    for nom, taille, part in [('apple-touch-icon.png', 180, 0.62), ('icon-192.png', 192, 0.62),
                              ('icon-512.png', 512, 0.62), ('icon-512-maskable.png', 512, 0.48)]:
        with open(f'{dossier}/{nom}', 'wb') as f:
            f.write(icone(taille, part))
        print('écrit', nom)
    with open(f'{dossier}/favicon.svg', 'w') as f:
        f.write(FAVICON)
    print('écrit favicon.svg')
