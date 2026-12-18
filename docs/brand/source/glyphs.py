from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
import json,sys
f=TTFont(sys.argv[1]); gs=f.getGlyphSet(); cmap=f.getBestCmap(); upm=f['head'].unitsPerEm
text="SOBA"; track=float(sys.argv[2])  # extra tracking in units
x=0; out=[]
for ch in text:
    g=cmap[ord(ch)]; glyph=gs[g]
    pen=SVGPathPen(gs); tp=TransformPen(pen,(1,0,0,-1,x,0)); glyph.draw(tp)
    bp=BoundsPen(gs); glyph.draw(TransformPen(bp,(1,0,0,-1,x,0)))
    out.append(dict(ch=ch,d=pen.getCommands(),bounds=bp.bounds))
    x+=glyph.width+track
print(json.dumps(dict(upm=upm,glyphs=out)))
