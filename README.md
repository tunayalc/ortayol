# Ortayol

**Ortayol**, şehir içi grup buluşmaları için **zaman ve mekânı birlikte optimize eden**, belediyelerin açık GTFS sefer tarifeleri üzerinde çalışan yerel rRAPTOR toplu taşıma yönlendirme motoruna sahip, yol süresi adaletini (Jain indeksi + en uzun yol kısaltma) hedefleyen, kişi/grup karbon salımını ölçen, basamaksız erişilebilirliği doğrulayabilen, yoğunluk farkındalığı ve anonim belediye şehir paneli sunan tam yığın (Web + iOS/Android + FastAPI) akıllı şehir buluşma platformudur.

## Temel Özellikler

- **Zaman + Yer Birleşik Optimizasyon (Yerel rRAPTOR GTFS):** Grup bir tarih ve zaman aralığı verir (ör. Cumartesi `14:00–19:00`). Şehrin açık GTFS verisi varsa ve grupta toplu taşıma kullanan varsa her aday mekân aralıktaki her saat diliminde puanlanır; en adil `(saat, mekân)` çifti birlikte seçilir. Açık GTFS verisi yayımlayan büyükşehirlerde (**İzmir** [ESHOT otobüs + Metro + Tramvay], **Konya**, **Gaziantep**, **Kocaeli**) kapıdan kapıya toplu taşıma süreleri sunucuda saf Python rRAPTOR motoruyla (`backend/app/services/transit_gtfs.py`) **Google Routes API çağrısı yapmadan** hesaplanır. Diğer şehirlerde saat önerilmez; yol süreleri Google Routes'tan alınır (OSRM yalnızca Google anahtarı olmayan geliştirme ortamında, araç rotaları için).
- **Gerçekten gidilebilir öneriler:** Seçilen saatte kapalı olan ya da bir saat içinde kapanacak mekânlar elenir, bugün artık yetişilemeyecek saatler atlanır ve saat önerildiğinde herkese **en geç çıkış saati** yazılır. Arama merkezi, haritanın orta noktası yerine herkesin toplu taşımayla daha çabuk ulaştığı bölge olabilir. Kesin rota istenmeden önce mekânlar ücretsiz tahminlerle elenir.
- **Aramadan sonra değiştirme:** Saat aralığı ve öncelikler, sonuçlar geldikten sonra yeni bir Google mekân araması olmadan değiştirilebilir. Web'de kararlaştırılan buluşma takvime eklenebilir.
- **Grup odaları:** Üyeler kendi yerini girer, birlikte oylar; oda sahibi oylamayı iptal edebilir ve kararı açıklar. Üyeler yeri, saati ve yalnızca kendi yolunu görür.
- **Kişi ve Grup Tercihlerine Göre Mekân Seçimi:** 44 gruplu mekân/etkinlik türü (aramada en fazla 5, dengeli dağılım), puan/fiyat/yakınlık kriter ağırlıkları, kişi bazlı öncelik katsayıları, kişi bazlı ulaşım biçimi (`driving`, `transit`, `walking`, `bicycling`).
- **Yol Süresi Adaleti ve Açık Adalet Skoru:** Her öneride **Jain adalet endeksi**, en kısa–en uzun yol süresi farkı ($t_{\max} - t_{\min}$), baştan açık olan, kapatılabilen **"Herkese adil yol süresi"** hedefi ve karşılaştırmalı deney/benchmark motoru (Wilcoxon & Cohen $d_z$).
- **Karbon Hesabı ($\text{CO}_2$):** Ulaşım biçimi ve rota mesafesine göre kişi ve grup bazında $\text{CO}_2$ tahmini ve isteğe bağlı **"Düşük karbon"** seçeneği.
- **Erişilebilirlik (Basamaksız Giriş + Düşük Yürüyüşlü Aktarma):** **"Basamaksız erişim gerekli"** seçildiğinde yalnızca Google Places API (New) üzerinde tekerlekli sandalye girişi (`wheelchairAccessibleEntrance`) doğrulanmış mekânlar ve toplu taşımada kısa erişim yürüyüşlü adaylar sunulur.
- **Yoğunluk Farkındalığı:** İsteğe bağlı **"Kalabalık saatlerden kaçın"** seçeneği ile pik saatlerdeki yoğunluk dikkate alınır; genel saat profili kullanılır; canlı veri olmadığı ekranda belirtilir.
- **Anonim Belediye / Şehir Paneli (`/#sehir`):** Leaflet + OpenStreetMap haritası üzerinde ~1 km'lik anonim H3 altıgenlerinde günlük buluşma talebi, ortalama grup büyüklüğü, en uzun yol süresi ortalaması ve toplu taşıma payını gösterir. Sefer verisi olan şehirlerde bölgelerin günlük toplu taşıma sefer sayısı da görülür. Gizlilik için yalnızca **en az 3 ayrı günde toplam en az 10 buluşma (`k ≥ 10`)** içeren hücreler yayımlanır; bireysel konum, ad, oturum veya senaryo kimliği asla saklanmaz.
- **Yazılan İstekler ve Yerel Yapay Zekâ (İnsan Onaylı):** "Cumartesi 14-18 arası, kimsenin yolu uzun olmasın" gibi cümlelerdeki gün, saat, adil yol, düşük karbon, kalabalık ve basamaksız erişim istekleri model olmadan kurallarla okunur (`wishes.py`); emin olunmayan saat ayarlanmaz, formdan seçilmesi istenir. Diğer tercihler ve buluşma planı önerisi için Ollama (`llama3:8b`) kullanılır. Konum/koordinat modele gönderilmez, kişi adları anonimleştirilir ve kullanıcı onaylamadan arama/sıralama değişmez.
- **Gizlilik Tasarımı (KVKK Odaklı):** Gerçek kişi başlangıç konumları yalnızca sunucu belleğinde (RAM, en fazla 2 saat TTL) tutulur; kalıcı SQLite veritabanına bireysel konum yazılmaz.

## Mimari ve Teknoloji Yığını

- **Backend (`backend/`):** Python 3.12, FastAPI, Pydantic v2, SQLite, saf Python rRAPTOR GTFS motoru (`transit_gtfs.py` + `transit_service.py`), yerel Ollama (`llama3:8b`) adaptörü, Google Places (New) / Routes / Geocoding + OSRM desteği
- **Web (`frontend/`):** React + Vite 8, Leaflet / OpenStreetMap Şehir Paneli (`CityPanel.jsx`), grup odaları, buluşma planlayıcı, WCAG AA açık/koyu tema
- **Mobil (`mobile/`):** Expo 58 / React Native 0.88 / TypeScript yerel iOS ve Android istemcisi (WebView değil)
- **Dağıtım (`deploy/`):** Docker Compose, Caddy HTTPS ters vekil, systemd sağlık ve yedekleme birimleri

Ayrıntılı sistem mimarisi için [docs/architecture.md](docs/architecture.md) dosyasına bakın.

## Hızlı Başlangıç

### Backend
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install --require-hashes -r requirements.lock
cp ../.env.example .env
uvicorn app.main:app --reload --port 8000
```
API dokümantasyonu: `http://127.0.0.1:8000/docs`

### Frontend (Web)
```bash
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 5174
```
Web arayüzü: `http://127.0.0.1:5174` · Şehir Paneli: `http://127.0.0.1:5174/#sehir`

### Mobil (Expo / React Native)
```bash
cd mobile
npm ci
npm run typecheck
npm test
```

## Doğrulama ve Testler

- **Backend:** `cd backend && pytest -q` (rRAPTOR GTFS, zaman penceresi, adalet, karbon, erişilebilirlik, şehir paneli, oturum gizliliği, doğal dil yorumlama ve bütçe/kota korumaları dâhil)
- **Web:** `cd frontend && npx playwright install chromium && npm run test:gateway && ORTAYOL_TEST_PYTHON=../backend/.venv/bin/python npm run test:e2e`
- **Mobil:** `cd mobile && npm run typecheck && npm test`
- **GTFS Performans Ölçümü (Gerçek İzmir, Konya, Gaziantep, Kocaeli verileri):** Yükleme `0,4–1,3 sn`, bellek `66–104 MB`, kişi başına `4 saat × 3 mekân` sorgusu ortanca `0,1–0,3 sn`, en çok yaklaşık `0,5 sn` (Google Routes çağrısı: `0`).

## Lisans

Uygulama kodu MIT lisansı ile paylaşılır ([LICENSE](LICENSE)). Üçüncü taraf model ağırlıkları ve belediye/harita veri kaynakları kendi lisanslarına tabidir ([NOTICE.md](NOTICE.md)).
