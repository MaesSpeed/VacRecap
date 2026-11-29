# Bildnachweise (Titelbilder)

Die Standard-Titelbilder stammen von [Wikimedia Commons](https://commons.wikimedia.org/) und sind lokal als JPEG in `assets/covers/` eingebunden.

| Preset | Titel | Urheber | Lizenz | Datei auf Commons |
|--------|--------|---------|--------|-------------------|
| Stadt | Eiffel Tower and Pont Alexandre III at night | Getfunky Paris | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) | Eiffel Tower and Pont Alexandre III at night.jpg |
| Strand | Havelock Island, Sandy lagoon, Andaman Islands | Vyacheslav Argenberg | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Havelock Island, Sandy lagoon, Andaman Islands.jpg |
| Berge | Panixersee (Lag da Pigniu) boven Andiast | Dominicus Johannes Bergsma | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | Panixersee (Lag da Pigniu) boven Andiast. 26-09-2025. (d.j.b.) 14.jpg |
| Wald | Dülmen, Wildpark | Dietmar Rabich | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | Dülmen, Wildpark -- 2015 -- 8871-7.jpg |
| Roadtrip | Amboy (California), Historic Route 66 | Dietmar Rabich | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | Amboy (California, USA), Hist. Route 66 -- 2012 -- 5705.jpg |
| Winter | Snow Scene at Shipka Pass | Psy guy | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) | Snow Scene at Shipka Pass 1.JPG |

Neu herunterladen (Entwicklung): `bash scripts/fetch-cover-photos.sh`

## Bibliotheken

| Bibliothek | Verwendung | Lizenz |
|------------|------------|--------|
| [fflate](https://github.com/101arrowz/fflate) 0.8.2 | ZIP des Recap-Rezepts im Browser lesen. Vendored unter `vendor/fflate/fflate.mjs` (Browser-Build). Keine Runtime-Abhängigkeit aus npm. | MIT, Copyright (c) 2023 Arjun Barrett |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.5 | MP4 lesen und schreiben (Clips dekodieren, H.264/AAC muxen). Vendored unter `vendor/mediabunny/mediabunny.mjs`. Keine Runtime-Abhängigkeit aus npm. | MPL-2.0, Copyright (c) 2026-present, Vanilagy and contributors |
