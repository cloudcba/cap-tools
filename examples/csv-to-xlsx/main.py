"""Write a small OOXML worksheet whose cells are always literal inline text."""
import csv
import io
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

MAX_BYTES = 512_000
MAX_ROWS = 1000
MAX_COLUMNS = 32
MAX_CELL_UNITS = 4096
BASENAME_LIMIT = 120
OUTPUT = "result.xlsx"
NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"


def managed_csv(root, filename):
    if (not isinstance(filename, str) or len(filename) > BASENAME_LIMIT
            or not filename or filename in (".", "..")
            or any(x in filename for x in '/\\:\x00')
            or any(ord(x) < 32 for x in filename)):
        raise ValueError("只接受流程交接的托管文件名，不接受外部路径。")
    src = root / filename
    if src.is_symlink() or not src.is_file():
        raise ValueError("找不到本次流程交接的 CSV 文件。")
    with src.open("rb") as stream:
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("CSV 超过 512 KB。")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise ValueError("CSV 必须使用 UTF-8 编码。") from error


def xml_text(text):
    if len(text.encode("utf-16-le")) // 2 > MAX_CELL_UNITS:
        raise ValueError("单元格超过 4096 字符单元。")
    for char in text:
        cp = ord(char)
        if not (cp in (9, 10, 13) or 0x20 <= cp <= 0xD7FF
                or 0xE000 <= cp <= 0xFFFD or 0x10000 <= cp <= 0x10FFFF):
            raise ValueError("单元格包含 XLSX 无法保存的控制字符。")
    return text


def column_name(number):
    letters = ""
    while number:
        number, offset = divmod(number - 1, 26)
        letters = chr(ord("A") + offset) + letters
    return letters


def worksheet(text):
    sheet = ET.Element("worksheet", {"xmlns": NS})
    data = ET.SubElement(sheet, "sheetData")
    csv.field_size_limit(MAX_CELL_UNITS)
    width = 0
    rows = 0
    try:
        for rows, fields in enumerate(csv.reader(io.StringIO(text, newline=""), strict=True), 1):
            if rows > MAX_ROWS + 1:
                raise ValueError("明细至多 1000 行。")
            if rows == 1:
                width = len(fields)
                if not (0 < width <= MAX_COLUMNS and all(f.strip() for f in fields)
                        and len(set(fields)) == width):
                    raise ValueError("CSV 的第一行须包含 1–32 个不重复列名。")
            if len(fields) != width:
                raise ValueError(f"CSV 第 {rows} 行的列数与表头不一致。")
            row = ET.SubElement(data, "row", {"r": str(rows)})
            for index, field in enumerate(fields, 1):
                cell = ET.SubElement(row, "c", {"r": f"{column_name(index)}{rows}", "t": "inlineStr"})
                node = ET.SubElement(ET.SubElement(cell, "is"), "t",
                                     {"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
                node.text = xml_text(field)
    except csv.Error as error:
        raise ValueError("CSV 引号格式无效或字段过大。") from error
    if rows == 0:
        raise ValueError("CSV 缺少表头。")
    # XML normalizes literal carriage returns on parse; encode them as references.
    encoded = ET.tostring(sheet, encoding="utf-8", xml_declaration=True).replace(b"\r", b"&#13;")
    return encoded, rows - 1, width


def write_xlsx(path, sheet):
    parts = {
        "[Content_Types].xml": (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '</Types>'
        ),
        "_rels/.rels": (f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1"'
                       f' Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
        "xl/workbook.xml": (f'<workbook xmlns="{NS}" xmlns:r="{REL}"><sheets>'
                            '<sheet name="CSV 数据" sheetId="1" r:id="rId1"/></sheets></workbook>'),
        "xl/_rels/workbook.xml.rels": (f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1"'
                                      f' Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
        "xl/worksheets/sheet1.xml": sheet,
    }
    with ZipFile(path, mode="x", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)


def run(input, ctx):
    text = managed_csv(ctx.work_dir, input.get("csvFile"))
    sheet, rows, columns = worksheet(text)
    write_xlsx(ctx.work_dir / OUTPUT, sheet)
    return {"xlsxFile": OUTPUT, "rows": rows, "columns": columns}
