# Palestra

Registro allenamenti in palestra (v2: schede, riscaldamento, PR, progressi): web app installabile su iPhone (PWA), funziona anche offline.
I dati restano solo sul telefono (IndexedDB); usare Backup/Ripristino per salvarli su iCloud Drive.

## Installazione su iPhone
1. Apri l'indirizzo dell'app in **Safari**.
2. Condividi → **Aggiungi a Home**.
3. Usa sempre l'icona sulla Home (non Safari): i dati sono legati a quell'icona.

## File
- `index.html`, `styles.css`, `app.js` – l'app (nessuna dipendenza esterna)
- `sw.js` – service worker per l'uso offline (cambiare `VERSION` a ogni rilascio)
- `manifest.webmanifest`, `icons/` – installazione su Home
