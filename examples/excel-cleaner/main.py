from decimal import Decimal, InvalidOperation
from pathlib import Path
from datetime import datetime, timezone
import os
from zipfile import ZipFile
from xml.etree.ElementTree import iterparse

from openpyxl import load_workbook

def text(val):
    return "" if val is None else str(val)[:500]

def empty(x):
    return x is None or isinstance(x, str) and not x.strip()

def dependency_flags(archive):
    """Read package metadata/sparse cells without expanding unused sheet ranges."""
    ns="{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    formula, complex_layout = False, False
    risky = {"mergeCell", "autoFilter", "conditionalFormatting", "dataValidation", "hyperlink", "drawing", "pivotTable"}
    for name in archive.namelist():
        if name.startswith(("xl/tables/", "xl/pivotTables/", "xl/drawings/", "xl/externalLinks/")):
            complex_layout = True
        if name=="xl/workbook.xml" or (name.startswith("xl/worksheets/") and name.endswith(".xml") and "/_rels/" not in name):
            with archive.open(name) as stream:
                stack=[]
                for event, elem in iterparse(stream,events=("start","end")):
                    if event=="start":
                        stack.append(elem)
                        continue
                    if elem.tag==ns+"f": formula = True
                    if elem.tag.startswith(ns) and elem.tag[len(ns):] in risky|{"definedName"}:
                        complex_layout = True
                    stack.pop()
                    if stack: stack[-1].remove(elem)
        if formula and complex_layout: break
    return formula, complex_layout

def run(data, ctx):
    source = Path(data["inputFile"])
    if source.suffix.lower() != ".xlsx" or source.stat().st_size > 50 * 1024**2:
        raise ValueError("仅支持 50 MiB 以内的 .xlsx 文件")
    with ZipFile(source) as z:
        if len(z.infolist()) > 2500 or sum(x.file_size for x in z.infolist()) > 128 * 1024**2:
            raise ValueError("工作簿解压后超出处理限制")
        has_formulas, complex_layout = dependency_flags(z)
    book = load_workbook(source)
    try:
        name = data["sheetName"].strip()
        if name and name not in book.sheetnames: raise ValueError("工作表不存在："+name)
        ws = book[name] if name else book[book.sheetnames[0]]
        if ws.max_row*ws.max_column > 500000: raise ValueError("工作表范围超过 50 万单元格")
        wanted = list(dict.fromkeys(x.strip() for x in data["columns"].replace("，",",").split(",") if x.strip()))
        headers = [text(cell.value) for cell in ws[1]]
        dup = [x for x in wanted if headers.count(x)!=1]
        if dup: raise ValueError("这些列不存在或表头不唯一："+", ".join(dup))
        positions = [headers.index(x)+1 for x in wanted]
        removed, converted, invalid = [], 0, 0
        input_rows = max(0, ws.max_row-1)
        ctx.progress(.15)
        for n, row in enumerate(ws.iter_rows(min_row=2), 2):
            if data["dropEmpty"] and all(empty(x.value) for x in row):
                removed.append(n)
                continue
            for index in positions:
                cell = row[index-1]
                if empty(cell.value) or cell.data_type == "f": continue
                try:
                    if isinstance(cell.value, bool): raise InvalidOperation
                    number = Decimal(str(cell.value).strip())
                    if not number.is_finite() or abs(number)>=10**15: raise InvalidOperation
                    value = int(number)
                except (InvalidOperation, ValueError):
                    invalid += 1
                    continue
                if not isinstance(cell.value,int) or cell.value != value:
                    cell.value = value
                    converted += 1
        if removed and (has_formulas or complex_layout):
            raise ValueError("工作簿含公式或结构化引用。为保留引用位置，请关闭「删除全空行」后重试。")
        if has_formulas:
            ctx.log("输出保留公式，但未重新计算。请用 Excel 重算并保存后，再交给只读数据值的程序。")
        # Remove consecutive row blocks from bottom to top, so indices stay stable.
        while removed:
            end=start=removed.pop()
            while removed and removed[-1]==start-1: start=removed.pop()
            ws.delete_rows(start,end-start+1)
        output_rows=max(0,ws.max_row-1)
        ctx.progress(.8)
        out=ctx.work_dir/"cleaned.xlsx"
        temporary=ctx.work_dir/"cleaned.part.xlsx"
        book.save(temporary)
        os.replace(temporary,out)
        ctx.db.execute("CREATE TABLE IF NOT EXISTS cleaning_summary(at TEXT, input_rows INTEGER, output_rows INTEGER, converted INTEGER)")
        ctx.db.execute("INSERT INTO cleaning_summary VALUES(?,?,?,?)",(datetime.now(timezone.utc).isoformat(),input_rows,output_rows,converted))
        ctx.log(f"完成清洗：{input_rows} 行 → {output_rows} 行，{invalid} 个值保留原样。")
        return dict(inputRows=input_rows,outputRows=output_rows,removedRows=input_rows-output_rows,converted=converted,invalid=invalid,requiresRecalculation=has_formulas,outputFile=str(out),headers=headers[:25],rows=[[text(c.value) for c in row[:25]] for row in ws.iter_rows(min_row=2,max_row=min(ws.max_row,26))] if ws.max_row>1 else [])
    finally:
        book.close()
