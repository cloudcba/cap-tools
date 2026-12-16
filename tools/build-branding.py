#!/usr/bin/env python3
"""Generate Cap Tools launcher art from the SVG master (Inkscape and Pillow)."""
import os
import struct
import subprocess
import tempfile
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "renderer" / "assets"
SOURCE = ASSETS / "cap-tools.svg"
ICON_SIZES = (16, 24, 32, 48, 64, 128, 256)
SVG = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG)


def desktop_source(output: Path) -> None:
    element = ET.parse(SOURCE).getroot()
    marks = element.find(f"{{{SVG}}}g")
    # Flat faces remain distinct at 16 px. Use the same outlines as the sidebar.
    for path, fill in zip(marks, ("#007C66", "#00594B", "#34B774"), strict=True):
        path.set("fill", fill)
    element.remove(element.find(f"{{{SVG}}}defs"))
    tile = ET.Element(f"{{{SVG}}}rect", x="244", y="195", width="820", height="820",
                      rx="188", fill="#F4FBF7", stroke="#D7E8DE", attrib={"stroke-width": "4"})
    element.insert(1, tile)
    marks.set("transform", "translate(654 605) scale(.86) translate(-654 -605)")
    ET.ElementTree(element).write(output, encoding="utf-8")


def render(source: Path, size: int, output: Path) -> None:
    subprocess.run(
        ["inkscape", str(source), f"--export-width={size}", f"--export-filename={output}"],
        check=True,
        env={**os.environ, "INKSCAPE_PROFILE_DIR": str(output.parent), "XDG_CACHE_HOME": str(output.parent)},
    )


def write_windows_icon(master: Image.Image, destination: Path) -> None:
    # Pair 32-bit BGRA DIBs with aligned 1-bit transparency masks for NSIS/Win32.
    directory = bytearray(struct.pack("<HHH", 0, 1, len(ICON_SIZES)))
    payload = bytearray()
    for size in ICON_SIZES:
        frame = master.resize((size, size), Image.Resampling.LANCZOS)
        dib = BytesIO()
        frame.save(dib, "DIB")
        data = bytearray(dib.getvalue())
        struct.pack_into("<i", data, 8, size * 2)
        alpha = frame.getchannel("A").tobytes()
        stride = (size + 31) // 32 * 4
        mask = bytearray(stride * size)
        for y in range(size):
            for x in range(size):
                if alpha[y * size + x] < 16:
                    mask[(size - y - 1) * stride + x // 8] |= 128 >> (x % 8)
        data.extend(mask)
        directory.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32,
                                     len(data), 6 + 16 * len(ICON_SIZES) + len(payload)))
        payload.extend(data)
    destination.write_bytes(directory + payload)


def main() -> None:
    with tempfile.TemporaryDirectory() as directory:
        full = Path(directory) / "icon.png"
        desktop = Path(directory) / "desktop.svg"
        desktop_source(desktop)
        render(desktop, 1024, full)
        with Image.open(full) as src:
            master = src.convert("RGBA")
        master.save(ROOT / "build" / "icon.icns")
        master.resize((256, 256), Image.Resampling.LANCZOS).save(
            ASSETS / "cap-tools.png", optimize=True
        )
        write_windows_icon(master, ROOT / "build" / "icon.ico")


if __name__ == "__main__":
    main()
