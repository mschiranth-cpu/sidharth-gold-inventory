"""Export the reference workbooks and legacy calculations for the Ativa one-time import.

Works on temporary copies of the three workbooks and original, user-owned
dashboard builder. Writes a private JSON input for import-gold-ledger.ts.
"""
from argparse import ArgumentParser
from datetime import date, datetime, time, timedelta
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import NAMESPACE_URL, uuid5

from openpyxl import load_workbook


WORKBOOKS = ('Kishan.xlsx', 'polish.xlsx', 'DETAILS 2.xlsx')


def identity(*parts):
    return str(uuid5(NAMESPACE_URL, 'ativa-gold-ledger-v1/' + json.dumps(parts, ensure_ascii=False)))


def cell_value(value):
    if isinstance(value, (date, datetime, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if hasattr(value, 'text'):
        return value.text
    raise ValueError(f'Unsupported spreadsheet cell type: {type(value).__name__}')


def archive(source):
    rows = []
    catalog = []
    for workbook in WORKBOOKS:
        file = source / workbook
        sheets = []
        formulas = load_workbook(file, data_only=False)
        values = load_workbook(file, data_only=True)
        try:
            for sheet in formulas:
                count = 0
                for row in sheet.iter_rows():
                    cells = []
                    for cell in row:
                        if cell.value is None:
                            continue
                        entry = dict(column=cell.column_letter, type=cell.data_type, value=cell_value(cell.value))
                        if cell.data_type == 'f':
                            cached = values[sheet.title][cell.coordinate]
                            entry.update(cached=cell_value(cached.value), cachedType=cached.data_type)
                        cells.append(entry)
                    if not cells:
                        continue
                    row_number = row[0].row
                    rows.append(dict(id=identity(workbook, sheet.title, row_number), workbook=workbook,
                                     sheet=sheet.title, rowNumber=row_number, cells=cells))
                    count += 1
                sheets.append(dict(name=sheet.title, rows=count))
        finally:
            formulas.close()
            values.close()
        catalog.append(dict(name=workbook, sha256=sha256(file.read_bytes()).hexdigest(), sheets=sheets))
    return rows, catalog


def operations(output, rows):
    source_ids = {row['id'] for row in rows}
    entries = []

    def append(section, book, sheet, number, purity, stage, data):
        source = identity(book, sheet, number)
        if source not in source_ids:
            raise ValueError(f'Extracted row has no original: {book}/{sheet}/{number}')
        supplied_date = data.get('date')
        try:
            normalized_date = date.fromisoformat(supplied_date).isoformat() if supplied_date else None
        except ValueError:
            normalized_date = None
        if normalized_date and int(normalized_date[:4]) < 1900:
            normalized_date = None
        entries.append(dict(id=identity(book, sheet, number, stage), section=section, sourceRowId=source,
                            entryDate=normalized_date, purity=purity, stage=stage,
                            description=str(data.get('details') or ''), sortOrder=len(entries)+1, values=data))

    for sheet in output['kishan']:
        for row in sheet['rows']:
            append('filling', WORKBOOKS[0], sheet['name'], row['r'], sheet['name'].split()[0], 'Filling', row)
    for row in output['polish']:
        append('polish', WORKBOOKS[1], 'Sheet1', row['r'], 'Unspecified', 'Polish register', row)
    for event in output['factoryEvents']:
        append('factory', WORKBOOKS[2], event['source_sheet'], event['row'], event['purity'], event['stage'], event)
    return entries


def run(source, output):
    with TemporaryDirectory(prefix='ativa-gold-ledger-') as temp:
        temp = Path(temp)
        (temp / 'site').mkdir()
        for filename in (*WORKBOOKS, 'build_site.py'):
            shutil.copy2(source / filename, temp / filename)
        for filename in ('index.html', 'app.js', 'style.css'):
            shutil.copy2(source / 'site' / filename, temp / 'site' / filename)
        # A polish sheet row can contain multiple process stages. Preserve
        # both stage identities before the legacy export flattens them to row numbers.
        builder = temp / 'build_site.py'
        code = builder.read_text(encoding='utf-8')
        marker = '"route": route, "purity": purity, "status": status, "weight": weight,'
        if code.count(marker) != 1:
            raise ValueError('The reference builder changed; review its flow output fields before importing.')
        builder.write_text(code.replace(marker, marker + '''
            "from_stage": source["stage"] if source else None,
            "to_stage": target["stage"] if target else None,'''), encoding='utf-8')
        subprocess.run([sys.executable, '-X', 'utf8', 'build_site.py'],
                       cwd=temp, capture_output=True, check=True)
        exported = (temp / 'site/data.js').read_text(encoding='utf-8').strip()
        if not exported.startswith('window.DATA = ') or not exported.endswith(';'):
            raise ValueError('Legacy export has an unexpected format')
        data = json.loads(exported[len('window.DATA = '):-1])
        rows, catalog = archive(temp)
        entries = operations(data, rows)

    manifest = dict(workbooks=catalog, counts=dict(sourceRows=len(rows), entries=len(entries),
                    filling=sum(e['section'] == 'filling' for e in entries),
                    polish=sum(e['section'] == 'polish' for e in entries),
                    factory=len(data['factoryEvents']), originalChecks=len(data['factoryFlows']),
                    originalFlags=len(data['flags'])),
                    legacy=dict(fillingPeriods=[dict(sheet=s['name'], blocks=s['blocks']) for s in data['kishan']],
                                polishMonthly=data['polishMonthly'], polishVolMonthly=data['polishVolMonthly'],
                                flags=data['flags'], factoryFlows=data['factoryFlows']))
    # The caller supplies an ignored, access-controlled destination. Do not overwrite it.
    with output.open('x', encoding='utf-8') as handle:
        json.dump(dict(version=1, manifest=manifest, rows=rows, entries=entries), handle,
                  ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    print(json.dumps(manifest['counts']))


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    output = args.output.resolve()
    if source in output.parents:
        raise SystemExit('Choose a separate private output path.')
    run(source, output)
