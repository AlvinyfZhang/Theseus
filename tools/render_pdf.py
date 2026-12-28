"""Extract a page of a full presentation rendered by an office engine."""

import json
import sys
from pathlib import Path

import pymupdf

doc = pymupdf.open(sys.argv[1])
page = doc[int(sys.argv[2]) - 1]
scale = 1440 / page.rect.width
pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
pix.save(str(Path(sys.argv[1]).with_suffix(".png")))
print(
    json.dumps(
        {
            "text": page.get_text()[:100000],
            "pages": len(doc),
            "width": pix.width,
            "height": pix.height,
        }
    )
)
