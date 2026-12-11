# Componenti locali per integrare shadcn/UI e Kibo

## Status

Superseded in part by [ADR-0002: CSS semantico modulare e dipendenze UI minimali](0002-semantic-css-and-minimal-ui-dependencies.md) (2026-12-11).

- **Confermato**: il confine adapter in `frontend/src/ui/kit/` e `frontend/src/ui/kit/vendor/`, che isola le schermate applicative dalle API delle primitive UI di terze parti.
- **Superato**: l'uso dello stack Tailwind CSS / Kibo (`tailwindcss`, `@tailwindcss/vite`, `class-variance-authority`, `clsx`, `tailwind-merge`, `react-dropzone`), sostituito da CSS semantico modulare, primitive headless `radix-ui` e drag-and-drop nativo.

## Decisione storica (preservata)

Per la migrazione grafica della [issue #18](https://github.com/ethos-adamas/tacitus/issues/18),
tutte le schermate di Tacitus useranno componenti locali che racchiudono le
primitive shadcn/UI e i componenti Kibo, confinando gli import delle librerie
negli adapter e mantenendo struttura delle pagine e logica applicativa in
Tacitus. Accettiamo il costo di mantenere questo confine per evitare che le
schermate dipendano direttamente dalle API dei fornitori e per concentrare
negli adapter gli adattamenti e le future sostituzioni.
