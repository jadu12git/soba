"""Builds the SOBA app icon SVGs (static + animated). See ../README.md."""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)  # docs/brand/
BG="#0f1115"; OR="#ff7a1a"; WH="#ffffff"
d=json.load(open(os.path.join(HERE, 'g.json')))
gl=d['glyphs']
x0=min(g['bounds'][0] for g in gl); x1=max(g['bounds'][2] for g in gl)
y0=min(g['bounds'][1] for g in gl); y1=max(g['bounds'][3] for g in gl)
S=1024; W=0.66*S; s=W/(x1-x0)
tx=(S-(x1-x0)*s)/2 - x0*s
capH=(y1-y0)*s
ty=S/2 + capH/2 - y1*s   # center vertically
R=230  # corner radius (~22.5%)
SW=float(sys.argv[1]) if len(sys.argv)>1 else 10
def letters(anim):
    out=[]
    for i,g in enumerate(gl):
        cx=((g['bounds'][0]+g['bounds'][2])/2)
        stroke=f'<path class="st" d="{g["d"]}" fill="none" stroke="{WH}" stroke-width="{SW/s:.2f}" stroke-linejoin="round" pathLength="1"/>' if SW>0 else ''
        out.append(f'<g class="l l{i}" style="--i:{i}">{stroke}<path class="fi" d="{g["d"]}" fill="{OR}"/></g>')
    return '\n      '.join(out)
def svg(anim=False, title="SOBA"):
    css=''
    sheen=''
    if anim:
        css='''<style>
    .tile{transform-box:fill-box;transform-origin:center;animation:tile .6s cubic-bezier(.16,1,.3,1) both}
    .l{transform-box:fill-box;transform-origin:50% 100%;animation:rise .62s cubic-bezier(.22,1.3,.36,1) both;animation-delay:calc(.38s + var(--i)*.09s)}
    .st{stroke-dasharray:1 1;stroke-dashoffset:1;animation:draw .8s cubic-bezier(.65,0,.35,1) forwards;animation-delay:calc(1.05s + var(--i)*.07s)}
    .sheen{animation:sheen .9s cubic-bezier(.45,0,.25,1) both;animation-delay:1.95s}
    @keyframes tile{from{transform:scale(.55);opacity:0}to{transform:scale(1);opacity:1}}
    @keyframes rise{0%{transform:translateY(140px) scaleY(.6);opacity:0}60%{opacity:1}100%{transform:none;opacity:1}}
    @keyframes draw{to{stroke-dashoffset:0}}
    @keyframes sheen{from{transform:translateX(-900px)}to{transform:translateX(900px)}}
  </style>'''
        sheen=f'''<g clip-path="url(#word)"><rect class="sheen" x="380" y="-200" width="200" height="1424" fill="url(#sh)" transform-origin="480 512"/></g>'''
    clip=''.join(f'<path transform="translate({tx:.2f} {ty:.2f}) scale({s:.6f})" d="{g["d"]}"/>' for g in gl)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}" role="img" aria-label="{title}">
  <title>{title}</title>
  <defs>
    <clipPath id="word">{clip}</clipPath>
    <linearGradient id="sh" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
  </defs>
  {css}
  <rect class="tile" width="{S}" height="{S}" rx="{R}" fill="{BG}"/>
  <g transform="translate({tx:.2f} {ty:.2f}) scale({s:.6f})">
      {letters(anim)}
  </g>
  {sheen if anim else ''}
</svg>
'''
tag=sys.argv[2] if len(sys.argv)>2 else ''
open(f'{OUT}/soba-icon{tag}.svg','w').write(svg())
open(f'{OUT}/soba-icon{tag}-animated.svg','w').write(svg(True))
