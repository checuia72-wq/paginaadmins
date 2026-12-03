#!/usr/bin/env python3
"""Generar iconos PWA PNG desde el SVG exacto aportado por Checua."""
from pathlib import Path
from io import BytesIO
import cairosvg
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "public" / "checua-offline-icon.svg"
OUT = ROOT / "public"

def logo_cropped():
    svg_png = cairosvg.svg2png(url=str(SOURCE), output_width=1273, output_height=955)
    src = Image.open(BytesIO(svg_png)).convert("RGBA")
    alpha = src.getchannel("A")
    min_alpha, max_alpha = alpha.getextrema()
    if min_alpha < 255:
        # El SVG tiene píxeles casi invisibles fuera del logo. Ignorarlos
        # evita un ícono diminuto en pantallas de inicio.
        bbox = alpha.point(lambda value: 255 if value >= 245 else 0).getbbox()
    else:
        rgb = src.convert("RGB")
        white = Image.new("RGB", src.size, "white")
        diff = ImageChops.difference(rgb, white).convert("L").point(lambda v: 255 if v > 12 else 0)
        bbox = diff.getbbox()
    if not bbox:
        raise ValueError("El logo no contiene contenido visible.")
    margin = round(max(bbox[2]-bbox[0], bbox[3]-bbox[1])*0.025)
    left, top, right, bottom = bbox
    bbox = (max(0,left-margin),max(0,top-margin),min(src.width,right+margin),min(src.height,bottom+margin))
    return src.crop(bbox), min_alpha<255

logo, has_alpha = logo_cropped()
def save_icon(size, filename, scale=0.85):
    canvas = Image.new("RGBA",(size,size),(250,247,240,255) if has_alpha else (255,255,255,255))
    max_side = round(size*scale)
    render = logo.copy()
    render.thumbnail((max_side,max_side),Image.Resampling.LANCZOS)
    left=(size-render.width)//2
    top=(size-render.height)//2
    canvas.alpha_composite(render,(left,top))
    canvas.convert("RGB").save(OUT/filename,"PNG",optimize=True)
    print(f"{filename} -> {size}x{size} ({(OUT/filename).stat().st_size} bytes)")

save_icon(180,"checua-app-icon-180-v3.png")
save_icon(192,"checua-app-icon-192-v3.png")
save_icon(512,"checua-app-icon-512-v3.png")
save_icon(512,"checua-app-icon-maskable-v3.png",scale=0.65)
