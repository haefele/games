# Shithead

Netzwerkfähiges Multiplayer-Kartenspiel für Browser und Handy (2–8 Spieler, ab 6 Spielern mit zwei Decks).

```sh
npm install
npm start      # http://localhost:3000 (Port über $PORT)
npm test
```

Einer erstellt einen Raum und teilt den Link oder den 4-stelligen Code, die anderen treten bei. Jeder bekommt einen zufälligen Standardnamen, und der Host kann Bots hinzufügen, die auf dem Server mitspielen. Das erste Spiel startet der Host, danach kann jeder am Tisch die nächste Runde starten. Jeder Browser bekommt beim ersten Besuch eine eigene Spieler-ID (ein geheimer Schlüssel im `localStorage`, der Server leitet die ID daraus ab). Damit kommt man über den Raum-Link, nach dem Neuladen oder nach einem Verbindungsabbruch automatisch auf seinen Platz zurück.

## Regeln

- Jeder bekommt 3 verdeckte, 3 offene und 3 Handkarten. Vor dem Start darf man Hand- und offene Karten tauschen.
- Die Sitzordnung wird jede Runde neu gemischt. In der ersten Runde beginnt, wer die niedrigste normale Karte auf der Hand hat, danach der Shithead der letzten Runde.
- Man legt eine oder mehrere Karten gleichen Werts, die gleich hoch oder höher sind als die oberste Karte (Ass ist hoch), und zieht auf 3 Handkarten nach.
- **2, 7, 9 und 10 gehen immer:**
  - **2:** Danach ist alles erlaubt.
  - **7:** Durchsichtig, es gilt die Karte darunter.
  - **9:** Die nächste Karte muss niedriger sein.
  - **10:** Sprengt den Stapel 💥, danach ist der Nächste dran.
- Vier gleiche Karten oben auf dem Stapel sprengen ihn ebenfalls (7er dazwischen sind durchsichtig: 4, 4, 7, 4, 4 zählt), dann ist man nochmal dran und zieht erst am Ende des Zugs nach.
- Wer nicht legen kann, nimmt den Stapel auf. Freiwillig aufnehmen geht auch, dafür muss man den Knopf gedrückt halten.
- Sind Hand und Talon leer, spielt man die offenen und danach blind die verdeckten Karten. Passt keine offene Karte, legt man trotzdem eine (oder mehrere gleiche) und nimmt sie mit dem Stapel auf. Passt eine aufgedeckte verdeckte Karte nicht, nimmt man sie ebenso mit dem Stapel auf.
- Wer zuletzt noch Karten hat, ist der Shithead 💩.
- Etwa jede 40. Karte ist shiny ✨, mindestens eine pro Spiel. Auch das ist nur Optik. Jede Shiny-Karte, die man auf die Hand bekommt, offen vor sich liegen hat oder spielt, landet im eigenen Shinydex (52 Stück zu sammeln).
- Extreme-Modus 🎡 (Host schaltet ihn in der Lobby oder im Menü ein, gilt ab der nächsten Runde): Alle 2–4 Züge dreht sich das Chaos-Rad und landet auf einem von zehn Effekten: Richtungswechsel, Handtausch (alle geben ihre Hand an den Nächsten weiter), Verkehrte Welt (eine Runde lang gleich oder niedriger legen), Robin Hood (wer die meisten Handkarten hat, gibt 2 dem mit den wenigsten), Röntgenblick (eine Runde lang sind alle Handkarten offen), Geheimkarte (jemand bekommt eine zusätzliche verdeckte Karte, aus dem Talon oder von den verbrannten), Fluch (der Stapel geht an ein zufälliges Opfer), Seelentausch (zwei tauschen alle Karten), Tornado (alle Handkarten neu gemischt) oder Aussetzen.
- Ein Ass startet die Slotmaschine 🎰, die den Tisch an einen anderen Ort bringt (Vegas, Hinterzimmer, TV-Studio, Saloon, Stammtisch, Yacht), nie an denselben. Alles rund um den Tisch kann man antippen, und alle sehen es. Das ist reine Optik und hat keinen Einfluss aufs Spiel.
- Tippt man einen Mitspieler an, wird er angestupst. Hält man ihn gedrückt, kann man Tomate, Ei, 💩, Rose, Bier oder einen Oktopus 🐙 nach ihm werfen oder wieder den Finger 👉 wählen. Was man dort zuletzt gewählt hat, kommt ab dann auch beim einfachen Antippen; eine Karte, die man gegen seinen Platz schleudert, prallt von ihm ab. Wie hart man eine Karte auf den Stapel wirft, spüren alle am Tisch.
- Eine verdeckte Karte, die nicht sicher passt, wird auf allen Bildschirmen mit Trommelwirbel und Gewinnchance hochgehalten und erst dann umgedreht.
- Am Ende jeder Runde gibt es Auszeichnungen (🧹 größter aufgenommener Stapel, 🧨 meiste Sprengungen, 😈 meiste 9er, die jemanden zum Aufnehmen zwangen, 🍀 blinde Treffer, 👉 Nervensäge). Die Statistik zeigt dazu Rekorde und „Erzfeinde“. Mit dem Finger auf dem freien Tisch kritzelt man, alle sehen es, und es verblasst nach ein paar Sekunden.
- „Statistik & Historie“ zeigt in einer Lobby alle Spiele, die genau die Leute darin (ohne Bots) schon zusammen gespielt haben, auch aus früheren Räumen. Auf der Startseite zeigt sie alle eigenen Spiele. Dazu kommen Durchschnittsplatz, Siege und Shitheads je Spieler. Historie und Shinydex speichert der Server in einer SQLite-Datenbank `data/shithead.db` (anderer Ort über `$DB_FILE`, braucht Node ≥ 22.13 für `node:sqlite`). Räume und laufende Runden liegen nur im Speicher.
- Wer fertig ist, sieht die Karten aller anderen offen.

## Eigene Sounds

Liegen `public/sounds/boom.mp3` (oder `.ogg`) für die 10 und `public/sounds/nuke.mp3` für vier Gleiche vor, spielt das Spiel diese statt des synthetischen Knalls. Fehlt `nuke`, läuft `boom` tiefer und langsamer. Nur Dateien verwenden, die ihr nutzen dürft. Für iPhones ist MP3 sicherer als OGG.

Die Regeln stehen in `game.js`. Der Server (`server.js`) entscheidet über jeden Zug, die Clients zeigen nur an.
