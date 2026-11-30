"""Génère un classeur .xlsx FICTIF pour les tests d'import (aucune donnée réelle).

Usage : python3 scripts/generer-xlsx-fictif.py src/services/__fixtures__/destinataires-fictifs.xlsx
"""
import sys
import zipfile
from xml.sax.saxutils import escape

# Ligne 1 : en-têtes (mêmes noms de colonnes que le CSV, saisis « à la main »).
# Valeurs : str -> texte partagé ; int/float -> nombre ; bool -> booléen ;
# ('date', n) -> date Excel (numéro de série n, format date).
LIGNES = [
    ['Nom', 'Prénom', 'Adresse', 'Colonne', 'Panneau', 'Logement', 'Réexpédition',
     'Réexpédition début', 'Réexpédition fin', 'Remarque'],
    ['TESTEUR', 'Alice', '3 Rue des Essais', 4, None, None, True,
     ('date', 46388), ('date', 46568), 'Boîte fictive'],          # 2027-01-01 -> 2027-06-30
    ['EXEMPLE', None, '8 Allée Fictive', None, 2, 'B12', False, None, None, None],
    [None, None, None, None, None, None, None, None, None, None],  # ligne vide ignorée
    [None, 'SansNom', '1 Rue Test', 1, None, None, None, None, None, None],  # invalide : nom manquant
]

def colonne(i):
    s = ''
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s

chaines = []
def indice(t):
    if t not in chaines:
        chaines.append(t)
    return chaines.index(t)

lignes_xml = []
for n, ligne in enumerate(LIGNES, start=1):
    cellules = []
    for i, v in enumerate(ligne):
        ref = f'{colonne(i)}{n}'
        if v is None:
            continue
        if isinstance(v, bool):
            cellules.append(f'<c r="{ref}" t="b"><v>{int(v)}</v></c>')
        elif isinstance(v, tuple):
            cellules.append(f'<c r="{ref}" s="1"><v>{v[1]}</v></c>')
        elif isinstance(v, (int, float)):
            cellules.append(f'<c r="{ref}"><v>{v}</v></c>')
        else:
            cellules.append(f'<c r="{ref}" t="s"><v>{indice(v)}</v></c>')
    lignes_xml.append(f'<row r="{n}">{"".join(cellules)}</row>')

FEUILLE = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
           f'<sheetData>{"".join(lignes_xml)}</sheetData></worksheet>')
PARTAGEES = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{len(chaines)}" uniqueCount="{len(chaines)}">'
             + ''.join(f'<si><t>{escape(c)}</t></si>' for c in chaines) + '</sst>')
STYLES = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
          '<fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders>'
          '<cellStyleXfs count="1"><xf/></cellStyleXfs>'
          '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>'
          '</styleSheet>')
CLASSEUR = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="Destinataires" sheetId="1" r:id="rId1"/></sheets></workbook>')
RELS_CLASSEUR = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                 '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                 '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>'
                 '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                 '</Relationships>')
RELS = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>')
TYPES = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
         '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         '<Default Extension="xml" ContentType="application/xml"/>'
         '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
         '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
         '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
         '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
         '</Types>')

with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    for nom, contenu in [('[Content_Types].xml', TYPES), ('_rels/.rels', RELS),
                         ('xl/workbook.xml', CLASSEUR), ('xl/_rels/workbook.xml.rels', RELS_CLASSEUR),
                         ('xl/worksheets/sheet1.xml', FEUILLE), ('xl/sharedStrings.xml', PARTAGEES),
                         ('xl/styles.xml', STYLES)]:
        z.writestr(nom, contenu)
