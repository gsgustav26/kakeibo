# Kakeibo

App para el celular que sirve para anotar gastos, ingresos, pagos de deudas y movimientos entre cuentas. Se instala desde el navegador y funciona sin internet.

Este repositorio tiene **solo código**. Los datos viven en un Google Sheet privado del dueño, y la app se conecta a él con un enlace y una clave que se guardan únicamente en el celular.

- `index.html`, `estilo.css`, `app.js`: la app, con las pantallas Inicio, Mes, Deudas y Ahorros, y la hoja «Anotar».
- `sw.js`, `manifest.webmanifest`, `iconos/`: lo necesario para instalarla y abrirla sin internet.
- `apps-script/Codigo.gs`: el puente con el Sheet (Apps Script implementado como aplicación web). En el repositorio la clave es un marcador.
- `herramientas/hacer_iconos.py`: saca los PNG del ícono.

Para verla con datos inventados, ábrela y toca «Probar con datos inventados».

Fuentes: Inter y Plus Jakarta Sans (OFL). Íconos: Lucide (ISC).
