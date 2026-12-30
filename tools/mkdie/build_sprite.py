"""Pack mkdie vector art into the single static sprite used by button.men.

Usage: python tools/mkdie/build_sprite.py [path/to/original/preview.html]
Without a preview, regenerate from the shared math (requires NumPy and SciPy).
"""
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", NS)

def tag(name):
    return f"{{{NS}}}{name}"

def source_images():
    if len(sys.argv) == 2:
        preview = Path(sys.argv[1]).read_text()
        images = re.findall(r'(<svg\b.*?</svg>)<figcaption>d(\d+)</figcaption>', preview, re.S)
        return {int(n): svg for svg, n in images}
    from dice_svg import die_svg
    return {n: die_svg(n) for n in range(100)}

def build_sprite(images):
    if set(images) != set(range(100)):
        raise ValueError("Expected exactly d0 through d99")
    sprite = ET.Element(tag("svg"))
    for n, raw in sorted(images.items()):
        svg = ET.fromstring(raw)
        viewbox = svg.attrib["viewBox"]
        body = svg.find(f"./{tag('path')}[@class='die-body']")
        if body is None:
            raise ValueError(f"d{n} is missing its silhouette")
        symbol = ET.SubElement(sprite, tag("symbol"), id=f"mkdie-d{n}", viewBox=viewbox)
        for child in svg:
            symbol.append(child)
        # Separately highlight the silhouette without changing the facet shading.
        outline = ET.SubElement(sprite, tag("symbol"), id=f"mkdie-outline-d{n}", viewBox=viewbox)
        ET.SubElement(outline, tag("path"), d=body.attrib["d"], fill="none",
                      **{"stroke-linejoin": "round", "stroke-linecap": "round"})
    ids = [element.attrib["id"] for element in sprite.iter() if "id" in element.attrib]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate SVG IDs")
    return (ET.tostring(sprite, encoding="unicode")
            .replace("><symbol", ">\n<symbol")
            .replace("</symbol></svg>", "</symbol>\n</svg>") + "\n")

if __name__ == "__main__":
    destination = Path(__file__).resolve().parents[2] / "public/assets/mkdie.svg"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(build_sprite(source_images()))
