# Hydrophone

[English](README.md) | Polski

[![CI](https://github.com/OpenWave-AppWave/Hydrophone/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenWave-AppWave/Hydrophone/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/OpenWave-AppWave/Hydrophone)](LICENSE)

Hydrophone to otwartoźródłowy CRM sterowany głosem dla małego zespołu sprzedaży, uruchamiany na własnym serwerze.
Instaluje się na telefonie jako aplikacja webowa (PWA). Po rozmowie albo spotkaniu mówisz, co się wydarzyło:
Hydrophone to przepisuje, proponuje zmiany w osobach, firmach, szansach i zadaniach, a zapisuje je dopiero po Twoim
potwierdzeniu. Asystent głosowy odpowiada na głos na pytania o CRM, otwiera właściwą stronę i wprowadza zmiany, gdy
powiesz „tak”.

Należy do pakietu aplikacji Ocean i korzysta ze wspólnego systemu wyglądu Ocean (Sea Glass).

## Co robi

**CRM**
- Osoby, firmy, szanse i zadania, każde z osią czasu: notatki, notatki głosowe i zmiany.
- Lead bez firmy: utworzysz ją na miejscu, z wpisaną nazwą i stroną internetową. Trafia do osoby i jej otwartych szans,
  a firmę, którą już masz, aplikacja podpowiada najpierw.
- Przy firmie widać logo z jej strony internetowej. Hydrophone odczytuje je ze strony i zapisuje u siebie; możesz wgrać
  inne albo je usunąć.
- Lejki szans na tablicy albo na liście, kilka lejków i własne etapy. Etapy wygranej i przegranej zamykają szansę.
  Usunięcie etapu albo archiwizacja lejka przenosi jego szanse i zachowuje ich historię.
- Własne pola osób, firm, szans i zadań: tekst, liczba, kwota, data, wybór jednej i wielu opcji, adres strony,
  e-mail, telefon i pole wyboru. Pole można oznaczyć, żeby AI uzupełniało je z notatek głosowych.
- Zapisane widoki każdej listy: filtry, kolumny i sortowanie, prywatne albo wspólne dla zespołu, oraz widok domyślny.
- Pulpit z planem na dziś i na ten tydzień. Zadania mają termin i godzinę, osobę odpowiedzialną i powiązany rekord.

**Przypomnienia**
- Przypomnienia o zadaniach jako powiadomienia push na telefonie i komputerze, o czasie albo wcześniej, z ciszą
  nocną od 21:00 do 7:00. Tytuły zadań nie pojawiają się na zablokowanym ekranie, dopóki tego nie włączysz.
- Poranne podsumowanie o 7:00 e-mailem albo pushem w dni z zadaniami na dziś lub zaległymi.

**Notatki głosowe**
- Nagrywasz z każdej strony. Nagranie zrobione bez połączenia czeka na urządzeniu i wysyła się, gdy połączenie
  wróci.
- Z transkrypcji powstają proponowane zmiany: nowe osoby i firmy, kwoty i etapy szans, zadania, notatki i wartości
  własnych pól. Każdą sprawdzasz, poprawiasz i potwierdzasz. Wcześniej nic nie jest zapisywane, a potwierdzoną
  zmianę można cofnąć.
- Tryb na żywo: transkrypcja i propozycje pojawiają się, kiedy jeszcze mówisz.
- Nagrania są domyślnie usuwane po 30 dniach. Transkrypcje zostają.
- Dzienne limity na osobę pilnują rachunku: 10 godzin transkrypcji, po 500 MB notatek głosowych i nagranych rozmów oraz
  100 ponownych odczytów AI, badań firm i testów modeli. Wracają o północy.

**Analiza rozmów sprzedażowych**
- Nagrywasz rozmowę albo wgrywasz nagranie. Przed pierwszym nagraniem aplikacja przypomina, co powiedzieć drugiej
  stronie. Rozmówcy są rozpoznawani.
- Analiza każdej szansy i osoby z jej notatek i rozmów: podsumowanie, kwalifikacja (budżet, decydent, potrzeba,
  termin, proces decyzyjny i więcej) oraz następne kroki, które zamienisz w zadania. Każdy punkt wskazuje źródło, a
  nagranie odtworzysz od tego miejsca.

**Research firmy**
- Wpisujesz NIP: Hydrophone uzupełnia nazwę, adres, status VAT, REGON i przeważającą działalność (PKD) z publicznych
  rejestrów (biała lista VAT, KRS i opcjonalnie GUS REGON).
- Gdy podasz stronę internetową, AI opisuje, czym zajmuje się firma. To wyszukiwanie w sieci jest domyślnie
  wyłączone, a jego wynik czeka na Twoje potwierdzenie.

**Asystent głosowy**
- Tapnij **Asystent** i mów. Odpowiada na głos i słucha dalej, aż podziękujesz, tapniesz albo przez 20 sekund nic
  nie powiesz. Przerywasz mu tapnięciem.
- Odpowiada na pytania („co mam dziś”, „ile szans jest w negocjacjach”, „opowiedz o Acme”), otwiera strony i
  przefiltrowane listy, czyta poranny brief i briefing przed spotkaniem.
- Zmiany odczytuje na głos i pokazuje na karcie. Zapisuje je dopiero po „tak” albo tapnięciu Potwierdź, w historii
  oznacza jako zrobione przez asystenta, a przez 30 sekund można je cofnąć. Niczego nie usuwa.
- `⌘K` / `Ctrl+K` otwiera tego samego asystenta do pisania.
- Dwa tryby w Integracjach: **Standardowy** (mowa na tekst, model językowy z narzędziami CRM, potem mowa zdanie po
  zdaniu; pierwsze słowa po ok. 2–4 s) i **Szybki** (jeden model mowa na mowę, odpowiada po ok. sekundzie, z limitem
  kosztu na rozmowę). Przy każdej awarii tryb szybki przechodzi na standardowy.
- Transkrypcje rozmów z asystentem nie są zapisywane. Zostają tylko liczniki użycia i historia zmian.

**Inne aplikacje Ocean**
- Połączenie z MailOcean i ADTsunami Twojego zespołu: jednorazowy kod z jednej aplikacji wklejasz w drugiej. Każda strona
  może połączenie sprawdzić i zakończyć.
- Wysłany stamtąd lead od razu staje się osobą, szansą i wpisem na osi czasu, z e-mailem albo odpowiedziami z formularza.
  Osoby dopasowujemy po e-mailu; tego, co już o nich wiecie, nic nie nadpisze.
- Nagrania rozmów z leadem, wysłane z ADTsunami z transkrypcją i podsumowaniem, odtworzysz na osi czasu osoby i szansy.
  Pliki do 1 GB pobierają się w tle, a na dysku zawsze zostaje co najmniej 1 GB wolnego. Analiza AI czyta taką rozmowę
  dopiero wtedy, gdy ktoś z zespołu na to pozwoli.
- Aplikacja, z której przyszedł lead, sama dowiaduje się, co z jego szansą: etap, wygrana lub przegrana, kwota.
- Gdy ktoś usunie osobę albo nagranie w jednej aplikacji, druga się o tym dowie. Usunięte tam czeka w **Do potwierdzenia**, gdzie
  członek zespołu decyduje, czy usunąć to też tutaj.

**API i asystenci AI**
- REST API dla innych waszych narzędzi: osoby, firmy, szanse, zadania, notatki i osie czasu. Każdy klucz ma nazwę, datę
  końca i tylko taki dostęp, jaki mu dasz. Historia pokazuje, który klucz zrobił zmianę. Niczego nie da się tak usunąć.
- Serwer MCP dla Claude i innych asystentów AI: czytają CRM, a zamiast nazwisk i danych kontaktowych dostają tokeny,
  które każdy z zespołu odkoduje w aplikacji. Mogą proponować zmiany; nic się nie zapisze, dopóki ktoś nie zatwierdzi
  propozycji w **Do potwierdzenia**.

**Zespół i aplikacja**
- Logowanie e-mailem i hasłem, zaproszenia, reset hasła e-mailem, hasła tymczasowe, dezaktywacja i dziennik zdarzeń.
  Interfejs po polsku i angielsku, w jasnym i ciemnym motywie.
- Instaluje się na Androidzie, iOS i komputerze. Aplikacja nigdy nie trzyma danych CRM w pamięci podręcznej
  przeglądarki.

## Jak to działa

```mermaid
flowchart LR
    browser["Przeglądarka / PWA"] --> web["web<br/>Next.js"]
    browser -- "WebSocket /live" --> relay["relay<br/>głos na żywo"]
    web --> db[("PostgreSQL")]
    worker["worker<br/>zadania pg-boss"] --> db
    relay -- "podpisane wywołania" --> web
    web --> apis["OpenRouter<br/>ElevenLabs<br/>biała lista VAT, KRS, GUS"]
    worker --> apis
    relay --> apis
    worker --> notify["E-mail (SMTP)<br/>Web Push"]
```

- Jeden obraz Dockera uruchamia trzy usługi: `web` (aplikacja i jej API), `worker` (transkrypcja, propozycje AI,
  analizy, research, przypomnienia, sprzątanie nagrań) i `relay` (głos na żywo i szybki tryb asystenta przez
  WebSockety na `/live`).
- PostgreSQL to jedyna baza danych. Pliki audio leżą na wolumenie `recordings`, wspólnym dla web i workera. Kontener
  web stosuje migracje bazy przy starcie.
- Mowa i AI idą przez OpenRouter i ElevenLabs, z Twoimi kluczami i modelami ustawionymi w Integracjach. Zapytania do
  OpenRouter trafiają do usług bez przechowywania danych (zero data retention). Wszystko, co by z nich wychodziło
  (wyszukiwanie w sieci, model na żywo spoza tej listy), jest wyłączone, dopóki tego nie włączysz, a aplikacja mówi o
  tym tam, gdzie to dotyczy.
- AI nigdy samo nie zapisuje niczego w CRM. Każda proponowana zmiana czeka na potwierdzenie członka zespołu.
- Klucze API i hasło SMTP są przechowywane w postaci zaszyfrowanej kluczami `ENCRYPTION_KEYS`. Nie trafiają ani do
  przeglądarki, ani do logów.

Stos: TypeScript, Next.js 16 (App Router), React 19, PostgreSQL 18 z Drizzle ORM, pg-boss, better-auth, next-intl,
Tailwind CSS 4 z shadcn/ui, własny service worker. Testy: Vitest i Playwright z axe.

## Wymagania

- Docker z Docker Compose v2. To wystarczy, żeby uruchomić Hydrophone.
- Do pracy na hoście: Node.js 24 lub nowszy (obraz używa Node 26) i pnpm 12 (`corepack enable`).
- Do głosu i AI: klucz [OpenRouter](https://openrouter.ai), klucz [ElevenLabs](https://elevenlabs.io) albo oba.
- Opcjonalnie: klucz API GUS REGON, żeby dostać pełniejsze dane firm.
- Mikrofon i powiadomienia push wymagają https, więc testuj je na wdrożeniu (albo na `localhost`).

## Uruchomienie lokalne

Lokalny stack uruchamia Hydrophone razem z Postgresem, testowym serwerem poczty (GreenMail) i atrapą serwera AI,
która zastępuje OpenRouter, ElevenLabs i rejestry firm. Na tym stacku działają testy. Całą aplikację przeklikasz bez
żadnego prawdziwego konta.

1. Sklonuj repozytorium i utwórz plik env:

   ```sh
   git clone https://github.com/OpenWave-AppWave/Hydrophone.git
   cd Hydrophone
   cp .env.example .env
   ```

2. Uzupełnij `.env`:

   ```sh
   openssl rand -hex 24                # POSTGRES_PASSWORD, potem wstaw je w DATABASE_URL zamiast <POSTGRES_PASSWORD>
   openssl rand -base64 32             # BETTER_AUTH_SECRET
   echo "k1:$(openssl rand -base64 32)"   # ENCRYPTION_KEYS
   ```

   Potem odkomentuj `COMPOSE_FILE=compose.yaml:compose.dev.yaml`.

3. Uruchom stack i utwórz pierwszego członka zespołu:

   ```sh
   docker compose up --build -d --wait
   docker compose exec web node cli.mjs create-member --email ty@example.org --name "Imię Nazwisko"
   ```

   Hasło podajesz dwa razy w terminalu. Nigdy nie jest przekazywane jako argument.

4. Otwórz http://localhost:3003 i zaloguj się.

| Usługa | Adres |
|---|---|
| Hydrophone | http://localhost:3003 |
| PostgreSQL | `localhost:5435` |
| GreenMail (IMAPS) | `localhost:3995` |
| Atrapa AI i rejestrów | http://localhost:3006 |
| Przekaźnik głosu na żywo | `ws://localhost:3008/live` |

Nie ma publicznej rejestracji. Kolejne osoby zapraszasz w zakładce **Zespół**. Żeby zaproszenia i linki do resetu
hasła szły e-mailem, ustaw **Integracje → Poczta systemowa (SMTP)**.

Przez ten serwer idą wszystkie linki do zmiany hasła. Dlatego przy zapisie podajesz swoje hasło do Hydrophone, a zespół
dostaje wiadomość o każdej zmianie przez poprzedni serwer. Gdy osoba, która zapisała lub potwierdziła serwer, straci
dostęp albo zmieni hasło, poczta systemowa stoi, dopóki ktoś aktywny nie potwierdzi serwera w Integracjach. Jeśli nikt
nie może się zalogować, utwórz osobę poleceniem `create-member` (niżej), zaloguj się na nią i potwierdź lub zmień serwer.

> [!IMPORTANT]
> Z `compose.dev.yaml` każde zapytanie do OpenRouter, ElevenLabs i rejestrów trafia do atrapy. Prawdziwe klucze w tym
> stacku nie działają. Nigdy nie używaj `compose.dev.yaml` na serwerze.

### Praca z prawdziwymi kluczami

Uruchom bazę w Dockerze, a aplikację na swoim komputerze, z tym samym `.env`. Wtedy aplikacja rozmawia z prawdziwymi
dostawcami:

```sh
docker compose up -d db
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev                 # http://localhost:3003
pnpm dev:worker          # w drugim terminalu: transkrypcja, AI, przypomnienia
pnpm cli create-member --email ty@example.org --name "Imię Nazwisko"
```

## Konfiguracja głosu i AI

1. W **Integracje → Mowa i AI** zapisz klucz OpenRouter, klucz ElevenLabs albo oba. Każdy klucz jest sprawdzany
   zapytaniem tylko do odczytu, zanim zostanie zapisany. Przestrzeń robocza ElevenLabs w UE może używać adresu z
   danymi w UE.
2. W sekcji **Kto co robi** wybierz dostawcę i model dla każdego zadania: rozumienie (model językowy), transkrypcję i
   głos. **Testuj** wysyła jedno małe, prawdziwe zapytanie z zapisanym kluczem.
3. Ustaw dzienny limit asystenta na osobę i jego tryb (Standardowy albo Szybki). Szybki wymaga klucza OpenRouter i
   ok. 2 USD salda na każdą rozmowę prowadzoną w tym samym czasie.
4. Opcjonalnie zapisz klucz GUS REGON i włącz wyszukiwanie w sieci dla opisów firm.
5. Każdy członek zespołu włącza powiadomienia na swoich urządzeniach na stronie **Konto**.

## API

Klucz tworzysz w **Integracje → API i MCP**; widać go tylko raz. Każde zapytanie go zawiera:

```sh
curl -H "Authorization: Bearer ocn_hydrophone_…" "https://crm.example.com/api/v1/deals?state=open"
```

- `GET /api/v1/openapi.json` opisuje wszystkie ścieżki (bez klucza).
- Klucz bez dostępu do danych osobowych dostaje odpowiedzi bez nazwisk, tytułów szans, danych kontaktowych, pól własnych i treści
  notatek. Nazwy firm i tytuły zadań są wysyłane zawsze.
- Kwoty to liczby całkowite w najmniejszej jednostce waluty (`amountMinor`), daty są w ISO i w UTC, a listy kontynuuje
  `nextCursor`.
- Długi tekst na osi czasu jest skracany (`textTruncated`): zapytaj z `limit=1`, żeby dostać go w całości.
- `POST` wymaga nagłówka `Idempotency-Key`: to samo zapytanie wysłane drugi raz zadziała raz, a gdy to, co
  utworzyło, usunięto, odpowie `409` `erased_here`. `PATCH` wymaga odczytanej wcześniej `version`; `409` oznacza, że
  rekord zmienił się w międzyczasie.
- Żeby śledzić zmiany, pytaj listę z `updatedSince` ustawionym na minutę przed początkiem poprzedniej rundy i pomijaj
  `id` z `version`, które już masz. Usuniętych rekordów na listach nie ma, a powiązanie z
  takim rekordem znika bez nowej `version`.
- Klucz może wysłać 120 zapytań na minutę. Dezaktywacja członka, reset jego hasła e-mailem i nadanie hasła tymczasowego
  odwołują jego klucze.

## Asystenci AI (MCP)

Podaj asystentowi adres `https://<twój adres>/api/mcp`. Claude, Claude Code i ChatGPT otworzą Hydrophone, gdzie się
logujesz i wyrażasz zgodę. W Claude Code:

```sh
claude mcp add --transport http hydrophone https://crm.example.com/api/mcp
```

Potem wpisz w Claude Code `/mcp` i wybierz logowanie. Twój adres musi być publiczny i używać https.

- Pytanie pojawia się przy każdym łączeniu. Proponowanie zmian jest wyłączone, dopóki go nie zaznaczysz.
- **Integracje → Połączeni asystenci** pokazuje wszystkich. Każdy członek zespołu może odłączyć dowolnego, od razu. Reset
  hasła albo dezaktywacja członka odłącza jego asystentów.
- Inni asystenci używają klucza: utwórz klucz **dla asystenta AI** w **Integracje → API i MCP** i wysyłaj go jako
  `Authorization: Bearer ocn_hydrophone_…`.
- Asystent, któremu na to pozwolisz, może też zaproponować osobę, firmę, szansę, zadanie, notatkę albo zmianę rekordu.
  Propozycja czeka w **Do potwierdzenia**, gdzie ktoś z zespołu ją poprawia, zatwierdza albo odrzuca. Historia pokazuje
  oboje. Po 14 dniach bez odpowiedzi albo po odłączeniu asystenta lub odwołaniu klucza propozycja wygasa.
- Asystent czyta osoby, firmy, szanse, zadania, osie czasu, zapisane analizy i skrót przed spotkaniem. Nie dostaje pól
  własnych, odpowiedzi z formularzy ani nagrań audio, a transkrypcję przysłaną z innej aplikacji dopiero wtedy, gdy ktoś z
  zespołu pozwoli AI ją czytać.
- Imiona i nazwiska, e-maile, telefony, adresy i numery firm przychodzą jako tokeny, np. `[OSOBA_7F3K2Q]`. Ta sama
  wartość ma zawsze ten sam token. Odkodujesz je w **Odkoduj tokeny** na tej samej stronie; usunięcie osoby usuwa jej
  tokeny.
- W wolnym tekście ukrywanie nie jest pełne: nazwisko kogoś, z kim tekst nie jest powiązany, albo osoby
  usuniętej może się przedostać.
- Ani logowanie, ani ten klucz nie otwiera REST API, a klucz API nie otwiera MCP. Nie dawaj asystentowi klucza API: zobaczy prawdziwe dane.

## Polecenia

| Cel | Polecenie |
|---|---|
| Instalacja zależności | `pnpm install --frozen-lockfile` |
| Serwer deweloperski / worker | `pnpm dev`, `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` |
| Lint / typy | `pnpm lint`, `pnpm typecheck` |
| Testy jednostkowe | `pnpm test` |
| Testy bazy (przy działającym lokalnym stacku) | `pnpm test:db` |
| Testy smoke / end-to-end (przy działającym lokalnym stacku) | `pnpm test:smoke`, `pnpm test:e2e` |
| Nowa migracja po zmianie `src/db/schema.ts` | `pnpm db:generate` |
| Utworzenie członka zespołu | `docker compose exec web node cli.mjs create-member --email <email> --name <imię>` |
| Wysłanie należnych przypomnień e-mail teraz | `docker compose exec web node cli.mjs send-task-reminders` |
| Wysłanie należnych przypomnień push teraz | `docker compose exec web node cli.mjs send-push-reminders` |

Testy end-to-end działają na lokalnym stacku. Żeby przetestować inny adres, ustaw `BASE_URL`. Konwencje i układ kodu
dla osób rozwijających projekt są w [AGENTS.md](AGENTS.md).

## Wdrożenie

Na serwerze sam `compose.yaml` jest stackiem produkcyjnym: `web`, `worker` i `relay` z jednego obrazu, z
healthcheckami i wolumenem `recordings`. Potrzebuje istniejącej bazy PostgreSQL 18 i zmiennych środowiskowych
opisanych niżej.

1. Utwórz bazę PostgreSQL i włącz regularne kopie zapasowe. Jeśli przechowujesz nagrania, rób też kopię wolumenu
   `recordings`.
2. Ustaw `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` i `ENCRYPTION_KEYS`.
3. Wdróż `compose.yaml`. Postaw przed nim reverse proxy z https:
   - Twoja domena do `web` (port 3000 w kontenerze),
   - `https://<twoja-domena>/live` do `relay` (port 3008), bez obcinania prefiksu `/live`.
4. Utwórz pierwszego członka zespołu w kontenerze web: `node cli.mjs create-member --email <email> --name <imię>`.
5. Sprawdź `https://<twoja-domena>/api/health`. Zwraca `{"ok":true,"db":"up"}`.

**Przywracanie kopii:** uruchom `worker` dopiero po przywróceniu bazy. Zanim go uruchomisz, sprawdź w **Integracje →
Nagrania**, jak długo przechowujecie nagrania: starsza kopia może mieć krótszy termin, a worker usunie nagrania, które go
przekroczyły.

Worker co noc szuka plików nagrań bez notatki. Jeśli zapisze w logu `recordings-cleanup: N recordings without a note: none
deleted, check the database`, było ich za dużo jak na pozostałości i niczego nie usunął: zwykle baza jest wtedy starsza
niż wolumen `recordings`. Najpierw upewnij się, że baza jest aktualna, bo te pliki nie mają innej kopii. Dopiero potem
usuń ręcznie pliki bez notatki: nazwa pliku bez rozszerzenia to identyfikator notatki.

Wdrożenie referencyjne działa na [Coolify](https://coolify.io):
- build pack Docker Compose z `/compose.yaml`,
- Postgres zarządzany przez Coolify z codziennymi kopiami,
- usługa `web` na `https://<domena>`, a usługa `relay` na `https://<domena>/live` z wyłączonym Strip Prefixes,
- zmienne ustawione w środowisku aplikacji, a pierwszy członek zespołu utworzony z Terminala kontenera web.

## Zmienne środowiskowe

| Nazwa | Znaczenie |
|---|---|
| `DATABASE_URL` | Connection string PostgreSQL dla web, workera i relay. |
| `BETTER_AUTH_SECRET` | Sekret do podpisywania sesji, co najmniej 32 losowe znaki (tylko web). |
| `BETTER_AUTH_URL` | Publiczny adres aplikacji. Wynikają z niego linki w zaproszeniach i resetach, bezpieczeństwo ciasteczek, sprawdzanie Origin w relay i jego domyślny adres. |
| `ENCRYPTION_KEYS` | Klucze do przechowywanych sekretów, w formacie `<id>:<base64 z 32 bajtów>`, rozdzielone przecinkami, najnowszy pierwszy. Przy rotacji dodaj nowy klucz na początek, zostaw stare i zrestartuj web i relay. |
| `LIVE_RELAY_URL` | Opcjonalnie: adres relay, z którym łączą się przeglądarki. Domyślnie `wss://<host z BETTER_AUTH_URL>/live`. |
| `ASSISTANT_INTERNAL_URL` | Opcjonalnie, tylko relay: adres web w sieci wewnętrznej. Domyślnie `http://web:3000`. Nigdy adres publiczny. |
| `POSTGRES_PASSWORD` | Tylko lokalny stack: hasło dołączonego Postgresa (hex albo litery i cyfry; jest wstawiane w `DATABASE_URL`). |
| `COMPOSE_FILE` | Tylko lokalny stack: `compose.yaml:compose.dev.yaml`. Na serwerze go nie ustawiaj. |

`compose.dev.yaml` ustawia też zmienne tylko do testów (`AI_TEST_HOST`, `ELEVENLABS_REALTIME_URL`, `VAT_API_URL`,
`KRS_API_URL`, `GUS_API_URL`, `INSECURE_MAIL_TEST_HOSTS` i inne). Kierują aplikację do atrapy i nigdy nie są
ustawiane na produkcji.

## Odpowiedzialne użycie

Nagrywanie rozmowy wymaga, żeby druga strona o nim wiedziała, a według RODO notatki głosowe i transkrypcje dotyczące
ludzi to dane osobowe. Hydrophone przed nagraniem rozmowy przypomina, co powiedzieć drugiej stronie, domyślnie usuwa
nagrania po 30 dniach i usuwa notatki i nagrania osoby razem z nią. Za poinformowanie nagrywanych osób i podstawę
prawną tego, co przechowujesz, odpowiadasz Ty.

## Stan projektu

Hydrophone jest aktywnie rozwijany przez zespół OpenWave-AppWave. Wersje są numerowane według Semantic Versioning; przed
wersją 1.0.0 wersja minor może zmieniać działanie. Wydania są opisane na stronie [Releases](https://github.com/OpenWave-AppWave/Hydrophone/releases), a od
pierwszego wydania także w `CHANGELOG.md`.

Wydania przygotowuje [release-please](https://github.com/googleapis/release-please) na podstawie tytułów
scalonych pull requestów, pisanych według Conventional Commits. Zmiany od ostatniej wersji trafiają do jednego pull
requesta z wydaniem. Po jego scaleniu powstaje tag nowej wersji i wpis w `CHANGELOG.md`.

## Współtworzenie

Hydrophone to projekt open source, ale nie open contribution: możesz go używać, zmieniać i forkować na licencji MIT, ale
rozwija go wyłącznie zespół OpenWave-AppWave, a pull requesty spoza zespołu zamykamy bez przeglądu. Błędy zgłaszaj
i funkcje proponuj przez [formularze zgłoszeń](https://github.com/OpenWave-AppWave/Hydrophone/issues/new/choose), a pytania zadawaj w
[Discussions](https://github.com/OpenWave-AppWave/Hydrophone/discussions). Szczegóły (po angielsku): [CONTRIBUTING.md](CONTRIBUTING.md).

## Bezpieczeństwo

Podatności zgłaszaj prywatnie przez [prywatne zgłaszanie podatności](https://github.com/OpenWave-AppWave/Hydrophone/security/advisories/new), nigdy
w publicznym zgłoszeniu ani dyskusji. Potwierdzamy otrzymanie zgłoszenia w ciągu 5 dni roboczych. Szczegóły (po
angielsku): [SECURITY.md](.github/SECURITY.md).

## Licencja

[MIT](LICENSE)
