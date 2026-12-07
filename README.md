# Notitiekluis

**Notities die alleen op jouw eigen apparaten staan.** Geen cloud, geen account, geen server die je notities bewaart.
Je apparaten synchroniseren rechtstreeks met elkaar. Raak je er één kwijt, dan staan je notities nog op de andere.

<p>
<img src="docs/screenshots/telefoon-lijst.png" alt="Notitielijst op een Android-telefoon, met bovenin het schildje 'Veilig op 2+ apparaten'" width="250">
<img src="docs/screenshots/telefoon-controleplaatjes.png" alt="Koppelen: vier controleplaatjes die op beide schermen gelijk moeten zijn" width="250">
</p>
<img src="docs/screenshots/laptop-apparaten.png" alt="Overzicht Apparaten en veiligheid op een laptop: ring met 100% veilig en twee gekoppelde apparaten" width="760">

## Wat maakt het bijzonder?

| | |
|---|---|
| 🔐 **Alleen op je eigen apparaten** | Notities staan in de app-opslag op je apparaten. Er is geen centrale opslag. |
| 🔗 **Rechtstreeks synchroniseren** | Apparaten maken via WebRTC een directe, versleutelde verbinding. Koppelen doe je met één QR-code heen en één terug. |
| 🛡️ **Veiligheidsmeter** | Bij elke notitie zie je **op hoeveel apparaten die staat**. Bovenin zie je meteen of alles op minstens twee apparaten staat. |
| 🐶🍎 **Controleplaatjes** | Bij het koppelen tonen beide schermen 4 plaatjes. Zijn ze gelijk, dan zit er niemand tussen (zoals bij Signal). |
| 🧩 **Nooit iets kwijt** | Wordt dezelfde notitie offline op twee apparaten bewerkt, dan blijven beide versies bewaard en kies je zelf. |
| 📵 **Apparaat kwijt?** | Verwijder het in de app. Je andere apparaten weigeren het daarna, want elk apparaat heeft een eigen digitale handtekening. |
| ⚡ **Live** | Zolang apparaten verbonden zijn, verschijnt een wijziging binnen een seconde op het andere scherm. |
| ♿ **Toegankelijk** | Te bedienen met toetsenbord en schermlezer, met hoog contrast, donker thema, tekst tot 200%, extra leesbare letters, grotere knoppen, voorlezen en minder beweging. |
| 📱 **Overal** | Android, iPhone/iPad, Windows, macOS, Linux en ChromeOS (als installeerbare web-app), plus een echte Android-app. Werkt offline. |

## Hoe het werkt

```
 Laptop                                        Telefoon
 ──────                                        ────────
 1. "Toon een code"  ──── QR-code (±120 tekens) ───▶  scant
                     ◀─── antwoord-QR ──────────────  2. toont antwoord
 3. scant
        ═════════ directe, versleutelde verbinding (WebRTC) ═════════
 4. Beide schermen: 🐶 🍎 🚲 🔑  → "Ja, ze zijn hetzelfde"
 5. Telefoon krijgt de kluissleutel → notities worden uitgewisseld
 6. Daarna: elke wijziging gaat direct over zolang beide open zijn
```

- **Opslag:** IndexedDB in de browser of app, op elk apparaat een volledige kopie.
- **Samenvoegen:** elke notitie heeft een *versievector* en een *hybrid logical clock*. Het samenvoegen is volgorde-onafhankelijk (commutatief, associatief en idempotent), dus alle apparaten komen altijd op hetzelfde uit. Dat is getest met honderden willekeurige scenario's met drie apparaten.
- **Conflicten:** de nieuwste versie wint; de andere wordt een *conflictkopie* die elk apparaat identiek aanmaakt. Een bewerking die gelijktijdig met een verwijdering gebeurt, blijft als kopie bewaard.
- **Beveiliging:** WebRTC (DTLS) en daarbinnen AES-256-GCM per bericht. Elk apparaat heeft een eigen ECDSA P-256-sleutel en moet bij elke verbinding de willekeurige uitdaging van de ander ondertekenen. Nieuwe apparaten worden "ondertekend" door het apparaat dat ze toevoegde. Ingetrokken apparaten worden geweigerd.
- **Veiligheidsmeter:** elk apparaat onthoudt welke versie van welke notitie elk ander apparaat bevestigd heeft. Zo weet de app precies welke notities "alleen hier" staan.
- **Geen bouwstap:** puur HTML, CSS en JavaScript-modules. Alleen voor QR-codes zitten er twee kleine bibliotheken in `app/vendor/` (qrcode-generator, MIT; jsQR, Apache-2.0).

### Automatisch synchroniseren (optioneel)

Zonder extra's synchroniseer je door een code te scannen; daar is geen enkele server voor nodig.
Wil je dat apparaten elkaar **vanzelf** vinden, start dan het meegeleverde *doorgeefluik*. Dat is een kleine server zonder afhankelijkheden die alleen versleutelde "hier ben ik"-berichtjes doorgeeft. **Notities gaan er nooit doorheen**, en het doorgeefluik kan de berichtjes niet lezen. Daarna loopt de verbinding weer rechtstreeks tussen de apparaten.

```bash
npm start                    # app + doorgeefluik op http://localhost:8080
docker build -t notitiekluis . && docker run -p 8080:8080 notitiekluis
```

Vul daarna in de app bij **Apparaten → Automatisch synchroniseren** het adres in (via internet: gebruik HTTPS).

## Starten en installeren

```bash
npm start          # open http://localhost:8080
```

- **Android / iPhone / desktop:** open de app in de browser en kies *App installeren* of *Zet op beginscherm*. De workflow *Website (GitHub Pages)* publiceert de app zodra Pages aanstaat (Settings → Pages → Source: *GitHub Actions*). Voor camera en installatie is HTTPS nodig.
- **Android-app (APK):** de workflow *Android-app (APK)* bouwt hem bij elke push naar `main`. Je vindt hem bij de workflow-run onder *Artifacts*. Bij een tag `v*` wordt hij aan de release gehangen. Zelf bouwen:

  ```bash
  npm ci
  npm run android:init      # maakt android/ en zet de camera-rechten
  npm run android:build     # vereist Android SDK + Java 21
  ```

### Android-app ondertekenen (eenmalig)

Android installeert een update alleen als die met **dezelfde sleutel** is ondertekend als de geïnstalleerde app. Zo stel je dat in:

1. Ga naar **Settings → Secrets and variables → Actions → New repository secret**.
2. Naam: `ANDROID_SIGNING_PASSWORD`. Waarde: een lang wachtwoord van minstens 16 tekens, bijvoorbeeld vijf losse woorden. Bewaar het ook in je wachtwoordmanager.
3. Start de workflow *Android-app (APK)* of push naar `main`. De eerste build doet het volgende:
   - hij maakt zelf een sleutel;
   - hij versleutelt die met jouw wachtwoord (AES-256, 600.000 PBKDF2-rondes);
   - hij zet hem in `signing/notitiekluis.p12.enc`.

   Elke volgende build gebruikt diezelfde sleutel en krijgt een hoger versienummer, dus bijwerken werkt gewoon.

Zonder dat wachtwoord is de versleutelde sleutel onbruikbaar. **Verander het wachtwoord daarna niet**: dan kan de sleutel niet meer worden geopend en moet de app opnieuw worden geïnstalleerd. Zonder geheim bouwt de workflow een debug-APK met een wisselende sleutel.

## Testen

```bash
npm test        # 21 unit-tests: samenvoegen, convergentie, crypto, koppelen, intrekken, back-up, codes
npm run e2e     # 2 gescheiden browsers (laptop + Pixel 7) koppelen via de echte interface
```

De end-to-end-test doet wat een gebruiker doet. Hij maakt op beide apparaten notities, koppelt ze met code en controleplaatjes, en controleert dan:

- dat er niets verloren gaat;
- dat een wijziging op de telefoon live op de laptop verschijnt;
- dat apparaten elkaar na opnieuw openen automatisch vinden via het doorgeefluik;
- dat bij gelijktijdig offline bewerken beide versies bewaard blijven;
- dat de toegankelijkheidsinstellingen werken.

## Projectstructuur

```
app/                 de app (statisch; dit wordt ook de Android-app)
  js/core/           opslag, samenvoegen, klok, crypto, synchronisatieprotocol (testbaar in Node)
  js/net/            WebRTC-verbinding, compacte QR-codes, doorgeefluik-client
  js/ui/             interface: koppelen, markdown, QR, instellingen
server/server.js     statische server + doorgeefluik (geen afhankelijkheden)
test/                unit-tests (node:test)
e2e/run.mjs          end-to-end-test met Playwright
```

## Bekende beperkingen

- Apparaten moeten **tegelijk online** zijn om te synchroniseren. Op hetzelfde wifi-netwerk werkt het het best. Via internet lukt het meestal, maar sommige bedrijfs- en mobiele netwerken blokkeren directe verbindingen. Er is bewust geen TURN-server, want die zou het verkeer doorsturen.
- Een **verloren apparaat** kun je niet op afstand wissen. Het kan alleen niet meer synchroniseren. Gebruik een schermvergrendeling.
- **iOS** wordt ondersteund als web-app (Safari → *Zet op beginscherm*). Er is geen aparte iOS-build.
- In de Android-app gaan back-ups en exports via het **klembord**, omdat downloads in de Android-WebView niet werken.
