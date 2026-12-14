# Saca los PNG del ícono (192, 512 y «máscara» para Android) desde iconos/icono.svg con Chrome sin ventana.
import pathlib, subprocess, tempfile

AQUI = pathlib.Path(__file__).resolve().parent.parent
CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
svg = (AQUI / 'iconos' / 'icono.svg').read_text(encoding='utf-8')
interior = svg.split('>', 1)[1].rsplit('</svg>', 1)[0]
# Para la máscara: fondo completo y el dibujo al 80 % (zona segura de Android), sin esquinas redondas.
mascara = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#14151C"/>'
           '<g transform="translate(10 10) scale(.8)">' + interior.replace('rx="24"', 'rx="0"') + '</g></svg>')

def png(svg_txt, lado, salida):
    with tempfile.TemporaryDirectory() as tmp:
        html = pathlib.Path(tmp) / 'i.html'
        html.write_text('<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:%dpx;height:%dpx}</style>%s'
                        % (lado, lado, svg_txt), encoding='utf-8')
        subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
                        f'--window-size={lado},{lado}', f'--screenshot={salida}', html.as_uri()], check=True, capture_output=True, timeout=60)

for lado in (192, 512):
    png(svg, lado, AQUI / 'iconos' / f'icono-{lado}.png')
png(mascara, 512, AQUI / 'iconos' / 'icono-mascara-512.png')
print('listo')
