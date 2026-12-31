"""One bounded subprocess per document. stdin is the only input, no filesystem extraction."""
import io
import json
from pathlib import Path
import resource
import sys
import zipfile


def _sheets(rows):
    result = []
    for sheet, data in rows:
        result.append("【" + sheet + "】")
        for i, row in enumerate(data):
            if i >= 3000 or len(row) > 80:
                raise ValueError()
            result.append(" | ".join("" if v is None else str(v) for v in row))
    return ["\n".join(result)]


def parse(data, ext):
    if ext == "pdf":
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            # Preserve only the original. Do not attempt to open protected pages.
            return ext, []
        if not 1 <= len(reader.pages) <= 300:
            raise ValueError()
        return ext, [p.extract_text() for p in reader.pages]
    if data.startswith(b"PK"):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            files = archive.infolist()
            if (len(files) > 1500 or sum(f.file_size for f in files) > 48 * 1024**2
                    or len(set(archive.namelist())) != len(files)
                    or any(f.flag_bits & 1 or f.filename.lower().endswith("vbaproject.bin")
                           for f in files)):
                raise ValueError()
            if ext in ("doc", "docx"):
                from defusedxml.ElementTree import fromstring
                doc = fromstring(archive.read("word/document.xml"))
                if not doc.tag.endswith("}document"):
                    raise ValueError()
                return "docx", ["\n".join("".join(n.text or "" for n in p.findall(".//{*}t"))
                                           for p in doc.findall(".//{*}p"))]
        from openpyxl import load_workbook
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
        return "xlsx", _sheets((s.title, s.values) for s in book.worksheets)
    if ext == "xls":
        import xlrd
        book = xlrd.open_workbook(file_contents=data, on_demand=True)
        return ext, _sheets((s.name, (s.row_values(i) for i in range(s.nrows))) for s in book.sheets())
    if ext == "doc" and len(data) >= 512 and "WordDocument".encode("utf-16le") in data:
        # Legacy binary Word. Never start Office or run embedded content.
        return ext, []
    raise ValueError()


def main():
    resource.setrlimit(resource.RLIMIT_AS, (320 * 1024**2,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (6, 6))
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from contract_text import extract
    ext, pages = parse(sys.stdin.buffer.read(), sys.argv[1])
    if sum(map(len, pages)) > 600000:
        raise ValueError()
    pages = [p.replace("\x00", "") for p in pages]
    text = "\n".join(pages)
    clauses = extract(pages) if ext in ("pdf", "docx") else []
    print(json.dumps({"media": ext, "sample": text[:2400], "clauses": clauses,
                      "characters": len("".join(text.split()))}, ensure_ascii=False))


if __name__ == "__main__":
    main()
