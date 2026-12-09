#!/usr/bin/env python3
"""Box-side preprocessing for supplier catalogs that only come as PDF (e.g. the Goodman/Daikin "Pricebook Plus" catalog).
   Reads the equipment tables ("Model Number ... Price") with `pdftotext -layout` and writes a CSV the Price book > Supplier catalog import accepts.
   Prices in these catalogs are DEALER COST: internal only. Do not commit the PDF or the CSV to a public repo.
   Usage: python3 tools/catalog-pdf-to-csv.py catalog.pdf out.csv [--vendor "Goodman"]"""
import csv, re, subprocess, sys

def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    vendor = 'Goodman'
    if '--vendor' in sys.argv: vendor = sys.argv[sys.argv.index('--vendor') + 1]; args = [a for a in args if a != vendor]
    src, out = args[0], args[1]
    text = subprocess.run(['pdftotext', '-layout', src, '-'], capture_output=True, text=True, check=True).stdout
    rows, skipped = [], []
    section = ''
    for pno, page in enumerate(text.split('\f'), 1):
        lines = page.split('\n')
        for ln in lines[:8]:
            m = re.match(r'^\s*Equipment\s{3,}(\S.*?)\s*$', ln)
            if m: section = m.group(1).strip()
        i = 0
        while i < len(lines):
            ln = lines[i]
            if re.match(r'^\s*Model Number\s', ln):
                # family title = the block above the "Warranties" line
                j = i - 1
                while j >= 0 and not lines[j].strip().startswith('Warranties'): j -= 1
                t, k = [], j - 1
                while k >= 0 and lines[k].strip(): t.insert(0, lines[k].strip()); k -= 1
                family = re.sub(r'\s+', ' ', ' '.join(t)).strip()
                fam_code = family.split(' ')[0] if family else ''
                heads = [(m.start(), m.group(0).strip()) for m in re.finditer(r'\S+(?: \S+)*?(?=\s{2,}|$)', ln.strip('\n'))]
                i += 1
                while i < len(lines) and lines[i].strip():
                    row = lines[i]
                    cells = [(m.start(), m.group(0).strip()) for m in re.finditer(r'\S+(?: \S+)*?(?=\s{2,}|$)', row)]
                    if cells and re.match(r'^[A-Z0-9][A-Za-z0-9\-\.]{3,}\*?$', cells[0][1]):
                        section_here = 'Thermostats' if fam_code == 'GTST' else section
                        model_raw = cells[0][1]; model = model_raw.rstrip('*')
                        price_cell = cells[-1][1] if len(cells) > 1 else ''
                        cost = None
                        pm = re.match(r'^\$([\d,]+(?:\.\d\d)?)$', price_cell)
                        if pm: cost = float(pm.group(1).replace(',', ''))
                        rec = {'model': model, 'model_raw': model_raw, 'dealer_cost': cost if cost is not None else '', 'price_text': price_cell if cost is None else '', 'category': section_here, 'family': family, 'vendor': vendor, 'page': pno}
                        for pos, txt in cells[1:(-1 if len(cells) > 1 else None)]:
                            col = None
                            for hp, hn in heads:
                                if hp <= pos + 6: col = hn
                            if col: rec[col.lower()] = txt
                        tons = rec.get('tons', '')
                        seer = re.search(r'(\d+(?:\.\d+)?)\s*SEER2', family, re.I); afue = re.search(r'(\d+)%\s*AFUE', family, re.I); hspf = re.search(r'(\d+(?:\.\d+)?)\s*HSPF2', family, re.I)
                        kind = re.sub(r's$', '', section_here) if section_here else 'Equipment'
                        bits = [vendor, fam_code, kind]
                        if tons: bits.append(f'{tons} ton')
                        if rec.get('btu'): bits.append(f"{int(rec['btu']):,} BTU")
                        if seer: bits.append(f'{seer.group(1)} SEER2')
                        if afue: bits.append(f'{afue.group(1)}% AFUE')
                        rows.append({'model': model, 'description': (f"{vendor} {rec['description']}" if rec.get('description') else ' '.join(bits) + f' ({model})'), 'tons': tons, 'seer2': seer.group(1) if seer else '', 'afue': afue.group(1) if afue else '',
                                     'hspf2': hspf.group(1) if hspf else '', 'btu': rec.get('btu', ''), 'refrigerant': rec.get('refrigerant', ''), 'dimensions': rec.get('dimensions: hxwxd', ''), 'mocp': rec.get('mocp', ''),
                                     'dealer_cost': rec['dealer_cost'], 'price_text': rec['price_text'], 'category': section_here, 'vendor': vendor, 'family': family, 'page': pno})
                    else: skipped.append((pno, row.strip()[:80]))
                    i += 1
                continue
            i += 1
    cols = ['model', 'description', 'tons', 'seer2', 'afue', 'hspf2', 'btu', 'refrigerant', 'dimensions', 'mocp', 'dealer_cost', 'price_text', 'category', 'vendor', 'family', 'page']
    with open(out, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)
    priced = sum(1 for r in rows if r['dealer_cost'] != '')
    print(f'{len(rows)} items parsed, {priced} with a dealer cost, {len(rows) - priced} without (call for price), {len(skipped)} unparsed table lines', file=sys.stderr)

main()
